package main

import (
	"context"
	"errors"
	"net/http"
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
	Draft       bool      `json:"draft"`
	Links       struct {
		HTML struct {
			Href string `json:"href"`
		} `json:"html"`
	} `json:"links"`
	Participants []struct {
		User     bbUser `json:"user"`
		Role     string `json:"role"`
		Approved bool   `json:"approved"`
		State    string `json:"state"`
	} `json:"participants"`
}

type bbEnd struct {
	Branch struct {
		Name string `json:"name"`
	} `json:"branch"`
	Commit struct {
		Hash string `json:"hash"`
	} `json:"commit"`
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

// asked has nothing to add: Bitbucket lists each reviewer until they answer.
func (b *bitbucket) asked(context.Context, string, []PullRequest) error { return nil }

func (b *bitbucket) convert(repo string, p bbPull) PullRequest {
	pr := PullRequest{
		Host: "bitbucket", Repo: repo, Number: p.ID, Title: p.Title, URL: p.Links.HTML.Href, Branch: p.Source.Branch.Name,
		Base: p.Destination.Branch.Name, Author: p.Author.DisplayName, Mine: p.Author.UUID == b.me, State: strings.ToLower(p.State),
		Build: "none", Conflicts: "unknown", WaitingFor: []string{}, Comments: []PRComment{}, Tickets: []string{}, Updated: p.UpdatedOn,
		Draft: p.Draft, Head: p.Source.Commit.Hash,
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
			pr.ReviewWanted = pr.ReviewWanted || (x.User.UUID == b.me && !pr.Mine && x.State != "changes_requested")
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
			Status  string `json:"status"`
			Added   int    `json:"lines_added"`
			Removed int    `json:"lines_removed"`
		} `json:"values"`
	}
	if b.api.get(ctx, path+"/diffstat", url.Values{"pagelen": {"200"}}, &diff) == nil {
		pr.Conflicts = "no"
		pr.Added, pr.Removed, pr.Files = 0, 0, len(diff.Values)
		for _, d := range diff.Values {
			pr.Added, pr.Removed = pr.Added+d.Added, pr.Removed+d.Removed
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

func (b *bitbucket) pullPath(repo string, number int) string {
	return "/repositories/" + repoPath(repo) + "/pullrequests/" + itoa(number)
}

func (b *bitbucket) head(ctx context.Context, repo string, number int) (string, error) {
	var p bbPull
	err := b.api.get(ctx, b.pullPath(repo, number), nil, &p)
	if err == nil && p.Source.Commit.Hash == "" {
		err = errors.New("Bitbucket did not say which commit is the latest.")
	}
	return p.Source.Commit.Hash, err
}

func (b *bitbucket) diff(ctx context.Context, repo string, number int) (string, error) {
	var raw []byte
	err := b.api.send(ctx, http.MethodGet, b.pullPath(repo, number)+"/diff", nil, nil, map[string]string{"Accept": "text/plain"}, &raw)
	return string(raw), err
}

// comment posts one comment at a time, so a retry does not post any twice.
func (b *bitbucket) comment(ctx context.Context, repo string, number int, _, _ string, comments []Comment, posted func(int)) error {
	for i, c := range comments {
		body := map[string]any{"content": map[string]string{"raw": c.named()}}
		if c.OnLine {
			body = map[string]any{"content": map[string]string{"raw": c.Body}, "inline": map[string]any{"path": c.Path, "to": c.Line}}
		}
		if err := b.api.post(ctx, b.pullPath(repo, number)+"/comments", body, nil); err != nil {
			return err
		}
		posted(i)
	}
	return nil
}

func (b *bitbucket) verdict(ctx context.Context, repo string, number int, _, verdict, body string) error {
	// Bitbucket takes no text with a verdict, so it goes as a comment first.
	if body != "" {
		if err := b.comment(ctx, repo, number, "", "", []Comment{{Body: body}}, func(int) {}); err != nil {
			return err
		}
	}
	end := map[string]string{"approve": "/approve", "request_changes": "/request-changes"}[verdict]
	return b.api.post(ctx, b.pullPath(repo, number)+end, nil, nil)
}
