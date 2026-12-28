package main

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

// Bitbucket has no list of the pull requests that wait for you, so Safa asks
// each repository that had activity lately.
const (
	activeFor    = 90 * 24 * time.Hour
	maxElsewhere = 200
)

var errWorkspaces = errors.New("To find reviews in repositories that you have not added, the Bitbucket token also needs the read:workspace:bitbucket scope. Create a new token with it.")

// repos lists the repositories of your workspaces that changed lately, the
// latest first.
func (b *bitbucket) repos(ctx context.Context, now time.Time) ([]string, error) {
	type page struct {
		Values []struct {
			Workspace struct {
				Slug string `json:"slug"`
			} `json:"workspace"`
			FullName  string    `json:"full_name"`
			UpdatedOn time.Time `json:"updated_on"`
		} `json:"values"`
		Next string `json:"next"`
	}
	workspaces := []string{}
	path, q := "/user/workspaces", url.Values{"pagelen": {"100"}}
	for n := 0; path != "" && n < 3; n++ {
		var r page
		if err := b.api.get(ctx, path, q, &r); err != nil {
			if isStatus(err, http.StatusUnauthorized) || isStatus(err, http.StatusForbidden) {
				return nil, errWorkspaces
			}
			return nil, err
		}
		for _, v := range r.Values {
			workspaces = append(workspaces, v.Workspace.Slug)
		}
		path, q = r.Next, nil
	}
	type repo struct {
		name string
		at   time.Time
	}
	found := []repo{}
	since := now.Add(-activeFor).UTC().Format(time.RFC3339)
	for _, w := range workspaces {
		path, q = "/repositories/"+url.PathEscape(w), url.Values{"role": {"member"}, "q": {`updated_on > ` + since}, "sort": {"-updated_on"}, "pagelen": {"100"}}
		for n := 0; path != "" && n < 3; n++ {
			var r page
			if err := b.api.get(ctx, path, q, &r); err != nil {
				return nil, err
			}
			for _, v := range r.Values {
				found = append(found, repo{v.FullName, v.UpdatedOn})
			}
			path, q = r.Next, nil
		}
	}
	slices.SortFunc(found, func(x, y repo) int { return y.at.Compare(x.at) })
	out := []string{}
	for _, r := range found[:min(len(found), maxElsewhere)] {
		out = append(out, r.name)
	}
	return out, nil
}

// waiting lists the open pull requests of a repository that name you as a reviewer.
func (b *bitbucket) waiting(ctx context.Context, repo string) ([]PullRequest, error) {
	var r struct {
		Values []bbPull `json:"values"`
	}
	q := url.Values{"state": {"OPEN"}, "q": {`state = "OPEN" AND reviewers.uuid = "` + b.me + `"`}, "pagelen": {"50"}, "fields": {"+values.participants"}}
	if err := b.api.get(ctx, "/repositories/"+repoPath(repo)+"/pullrequests", q, &r); err != nil {
		return nil, err
	}
	out := []PullRequest{}
	for _, p := range r.Values {
		out = append(out, b.convert(repo, p))
	}
	return out, nil
}

// repoList is one repository to read, with what was found if it was asked already.
type repoList struct {
	repo string
	prs  []PullRequest
	err  error
}

// elsewhere asks the repositories that are not added in Safa, a few at a time.
// Only those with a pull request for you, or an error, are returned.
func (b *bitbucket) elsewhere(ctx context.Context, added map[string]bool, now time.Time) ([]repoList, error) {
	names, err := b.repos(ctx, now)
	if err != nil {
		return nil, err
	}
	all := make([]repoList, len(names))
	var wg sync.WaitGroup
	free := make(chan struct{}, 6)
	for i, name := range names {
		if added[strings.ToLower(name)] {
			continue
		}
		wg.Add(1)
		free <- struct{}{}
		go func() {
			defer func() { <-free; wg.Done() }()
			prs, err := b.waiting(ctx, name)
			all[i] = repoList{name, prs, err}
		}()
	}
	wg.Wait()
	return slices.DeleteFunc(all, func(r repoList) bool { return len(r.prs) == 0 && r.err == nil }), nil
}
