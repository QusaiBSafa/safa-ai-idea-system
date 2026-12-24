package main

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"time"
)

type bitbucket struct {
	api *api
	me  string
}

type bbUser struct {
	UUID        string `json:"uuid"`
	DisplayName string `json:"display_name"`
}

type bbPull struct {
	ID          int       `json:"id"`
	Title       string    `json:"title"`
	State       string    `json:"state"`
	Author      bbUser    `json:"author"`
	UpdatedOn   time.Time `json:"updated_on"`
	Source      bbEnd     `json:"source"`
	Destination bbEnd     `json:"destination"`
	Links       struct {
		HTML struct {
			Href string `json:"href"`
		} `json:"html"`
	} `json:"links"`
	Participants []struct {
		User     bbUser `json:"user"`
		Role     string `json:"role"`
		Approved bool   `json:"approved"`
	} `json:"participants"`
}

type bbEnd struct {
	Branch struct {
		Name string `json:"name"`
	} `json:"branch"`
}

func newBitbucket(base, email, token string) (*bitbucket, error) {
	if email == "" {
		return nil, errors.New("Enter the email you sign in to Bitbucket with.")
	}
	a, err := newAPI(base, basic(email, token))
	if err != nil {
		return nil, err
	}
	return &bitbucket{api: a}, nil
}

func (b *bitbucket) whoami(ctx context.Context) (string, error) {
	var u bbUser
	if err := b.api.get(ctx, "/user", nil, &u); err != nil {
		return "", err
	}
	b.me = u.UUID
	return u.DisplayName, nil
}

func (b *bitbucket) pulls(ctx context.Context, repo string) ([]PullRequest, error) {
	out := []PullRequest{}
	for _, state := range []string{"OPEN", "MERGED"} {
		q := url.Values{"state": {state}, "sort": {"-updated_on"}, "pagelen": {"50"}, "fields": {"+values.participants"}}
		path := "/repositories/" + repoPath(repo) + "/pullrequests"
		for page := 0; path != "" && page < 4; page++ {
			var r struct {
				Values []bbPull `json:"values"`
				Next   string   `json:"next"`
			}
			if err := b.api.get(ctx, path, q, &r); err != nil {
				return nil, err
			}
			for _, p := range r.Values {
				out = append(out, b.convert(repo, p))
			}
			path, q = r.Next, nil
			if state == "MERGED" {
				break // the latest 50 are enough
			}
		}
	}
	return out, nil
}

func (b *bitbucket) convert(repo string, p bbPull) PullRequest {
	pr := PullRequest{
		Host: "bitbucket", Repo: repo, Number: p.ID, Title: p.Title, URL: p.Links.HTML.Href, Branch: p.Source.Branch.Name,
		Base: p.Destination.Branch.Name, Author: p.Author.DisplayName, Mine: p.Author.UUID == b.me, State: strings.ToLower(p.State),
		Build: "none", Conflicts: "unknown", WaitingFor: []string{}, Comments: []PRComment{}, Tickets: []string{}, Updated: p.UpdatedOn,
	}
	for _, x := range p.Participants {
		if x.Approved {
			pr.Approvals++
		}
		if x.Role != "REVIEWER" {
			continue
		}
		pr.Reviewers++
		if !x.Approved {
			pr.WaitingFor = append(pr.WaitingFor, x.User.DisplayName)
			pr.reviewWanted = pr.reviewWanted || (x.User.UUID == b.me && !pr.Mine)
		}
	}
	return pr
}

func (b *bitbucket) details(ctx context.Context, pr *PullRequest) error {
	path := "/repositories/" + repoPath(pr.Repo) + "/pullrequests/" + itoa(pr.Number)
	var st struct {
		Values []struct {
			State string `json:"state"`
		} `json:"values"`
	}
	if err := b.api.get(ctx, path+"/statuses", url.Values{"pagelen": {"100"}}, &st); err != nil {
		return err
	}
	states := []string{}
	for _, s := range st.Values {
		states = append(states, map[string]string{"SUCCESSFUL": "passed", "INPROGRESS": "running", "FAILED": "failed", "STOPPED": "failed"}[s.State])
	}
	pr.Build = worst(states)

	var cs struct {
		Values []struct {
			ID      int       `json:"id"`
			User    bbUser    `json:"user"`
			Created time.Time `json:"created_on"`
			Deleted bool      `json:"deleted"`
			Content struct {
				Raw string `json:"raw"`
			} `json:"content"`
			Inline *struct {
				Path string `json:"path"`
			} `json:"inline"`
			Parent *struct {
				ID int `json:"id"`
			} `json:"parent"`
			Resolution *struct{} `json:"resolution"`
		} `json:"values"`
		Next string `json:"next"`
	}
	pr.Comments = []PRComment{}
	parent, resolved := map[int]int{}, map[int]bool{}
	next, q := path+"/comments", url.Values{"pagelen": {"100"}}
	ids := []int{}
	for page := 0; next != "" && page < 3; page++ {
		cs.Values, cs.Next = nil, ""
		if err := b.api.get(ctx, next, q, &cs); err != nil {
			return err
		}
		for _, c := range cs.Values {
			if c.Parent != nil {
				parent[c.ID] = c.Parent.ID
			}
			resolved[c.ID] = c.Resolution != nil
			if c.Deleted {
				continue
			}
			out := PRComment{ID: itoa(c.ID), Message: Message{By: c.User.DisplayName, At: c.Created, Text: c.Content.Raw, Mine: c.User.UUID == b.me}}
			if c.Inline != nil {
				out.Path = c.Inline.Path
			}
			ids = append(ids, c.ID)
			pr.Comments = append(pr.Comments, out)
		}
		next, q = cs.Next, nil
	}
	open := []PRComment{}
	for i, c := range pr.Comments {
		root := ids[i]
		for hop := 0; parent[root] != 0 && hop < 50; hop++ {
			root = parent[root]
		}
		if !resolved[root] {
			c.thread = itoa(root)
			open = append(open, c)
		}
	}
	pr.Comments = open
	sortComments(pr.Comments)

	var diff struct {
		Values []struct {
			Status string `json:"status"`
		} `json:"values"`
	}
	if b.api.get(ctx, path+"/diffstat", url.Values{"pagelen": {"200"}}, &diff) == nil {
		pr.Conflicts = "no"
		for _, d := range diff.Values {
			if strings.Contains(d.Status, "conflict") {
				pr.Conflicts = "yes"
			}
		}
	}
	return nil
}

func (b *bitbucket) create(ctx context.Context, repo, title, description, branch, base string) (string, error) {
	end := func(name string) map[string]any { return map[string]any{"branch": map[string]string{"name": name}} }
	var p bbPull
	err := b.api.post(ctx, "/repositories/"+repoPath(repo)+"/pullrequests",
		map[string]any{"title": title, "description": description, "source": end(branch), "destination": end(base)}, &p)
	return p.Links.HTML.Href, err
}

// worst gives one result for many checks.
func worst(states []string) string {
	result := "none"
	for _, s := range states {
		switch {
		case s == "failed":
			return "failed"
		case s == "running":
			result = "running"
		case s == "passed" && result == "none":
			result = "passed"
		}
	}
	return result
}
