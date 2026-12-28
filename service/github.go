package main

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"
)

type github struct {
	api *api
	me  string
}

type ghUser struct {
	Login string `json:"login"`
}

type ghPull struct {
	Number    int        `json:"number"`
	Title     string     `json:"title"`
	State     string     `json:"state"`
	HTMLURL   string     `json:"html_url"`
	User      ghUser     `json:"user"`
	UpdatedAt time.Time  `json:"updated_at"`
	MergedAt  *time.Time `json:"merged_at"`
	Draft     bool       `json:"draft"`
	Additions int        `json:"additions"`
	Deletions int        `json:"deletions"`
	Changed   int        `json:"changed_files"`
	Mergeable *bool      `json:"mergeable"`
	Reviewers []ghUser   `json:"requested_reviewers"`
	Head      struct {
		Ref string `json:"ref"`
		SHA string `json:"sha"`
	} `json:"head"`
	Base struct {
		Ref string `json:"ref"`
	} `json:"base"`
}

func newGitHub(base, token string) (*github, error) {
	auth := bearer(token)
	a, err := newAPI(base, func(r *http.Request) {
		auth(r)
		r.Header.Set("X-GitHub-Api-Version", "2022-11-28")
		r.Header.Set("Accept", "application/vnd.github+json")
	})
	if err != nil {
		return nil, err
	}
	return &github{api: a}, nil
}

func (g *github) whoami(ctx context.Context) (string, error) {
	var u ghUser
	if err := g.api.get(ctx, "/user", nil, &u); err != nil {
		return "", err
	}
	g.me = u.Login
	return u.Login, nil
}

func (g *github) pulls(ctx context.Context, repo string) ([]PullRequest, error) {
	out := []PullRequest{}
	path := "/repos/" + repoPath(repo) + "/pulls"
	for page := 1; page <= 3; page++ {
		var list []ghPull
		if err := g.api.get(ctx, path, url.Values{"state": {"open"}, "sort": {"updated"}, "direction": {"desc"}, "per_page": {"100"}, "page": {itoa(page)}}, &list); err != nil {
			return nil, err
		}
		for _, p := range list {
			out = append(out, g.convert(repo, p))
		}
		if len(list) < 100 {
			break
		}
	}
	var closed []ghPull
	if err := g.api.get(ctx, path, url.Values{"state": {"closed"}, "sort": {"updated"}, "direction": {"desc"}, "per_page": {"50"}}, &closed); err != nil {
		return nil, err
	}
	for _, p := range closed {
		if p.MergedAt != nil {
			out = append(out, g.convert(repo, p))
		}
	}
	return out, nil
}

// asked adds what the list of requested reviewers leaves out: requests to a
// team of yours, and pull requests that you only commented on. GitHub removes
// you from the reviewers as soon as you comment.
func (g *github) asked(ctx context.Context, repo string, prs []PullRequest) error {
	find := func(what string) (map[int]bool, error) {
		var r struct {
			Items []struct {
				Number int `json:"number"`
			} `json:"items"`
		}
		q := url.Values{"q": {"repo:" + repo + " is:pr is:open " + what + ":" + g.me}, "per_page": {"100"}}
		if err := g.api.get(ctx, "/search/issues", q, &r); err != nil {
			return nil, err
		}
		out := map[int]bool{}
		for _, i := range r.Items {
			out[i.Number] = true
		}
		return out, nil
	}
	team, err := find("review-requested")
	if err != nil {
		return err
	}
	reviewed, err := find("reviewed-by")
	if err != nil {
		return err
	}
	for i := range prs {
		p := &prs[i]
		if p.State == "open" && !p.Mine && !p.ReviewWanted && (team[p.Number] || reviewed[p.Number]) {
			p.ReviewWanted, p.Indirect = true, true // details drops it if you answered
		}
	}
	return nil
}

func (g *github) convert(repo string, p ghPull) PullRequest {
	pr := PullRequest{
		Host: "github", Repo: repo, Number: p.Number, Title: p.Title, URL: p.HTMLURL, Branch: p.Head.Ref, Base: p.Base.Ref,
		Author: p.User.Login, Mine: p.User.Login == g.me, State: "open", Build: "none", Conflicts: "unknown",
		WaitingFor: []string{}, Comments: []PRComment{}, Tickets: []string{}, Updated: p.UpdatedAt, Reviewers: len(p.Reviewers),
		Draft: p.Draft, Head: p.Head.SHA,
	}
	if p.MergedAt != nil {
		pr.State, pr.Updated = "merged", *p.MergedAt
	}
	for _, r := range p.Reviewers {
		pr.WaitingFor = append(pr.WaitingFor, r.Login)
		pr.ReviewWanted = pr.ReviewWanted || (r.Login == g.me && !pr.Mine)
	}
	return pr
}

func (g *github) details(ctx context.Context, pr *PullRequest) error {
	repo := "/repos/" + repoPath(pr.Repo)
	var p ghPull
	if err := g.api.get(ctx, repo+"/pulls/"+itoa(pr.Number), nil, &p); err != nil {
		return err
	}
	pr.Draft, pr.Head, pr.Added, pr.Removed, pr.Files = p.Draft, p.Head.SHA, p.Additions, p.Deletions, p.Changed
	if p.Mergeable != nil {
		pr.Conflicts = map[bool]string{true: "no", false: "yes"}[*p.Mergeable]
	}

	var checks struct {
		Runs []struct {
			Status     string `json:"status"`
			Conclusion string `json:"conclusion"`
		} `json:"check_runs"`
	}
	var status struct {
		Statuses []struct {
			State string `json:"state"`
		} `json:"statuses"`
	}
	states := []string{}
	// Some tokens may read only one of the two, so a failure here is not fatal.
	if g.api.get(ctx, repo+"/commits/"+p.Head.SHA+"/check-runs", url.Values{"per_page": {"100"}}, &checks) == nil {
		for _, c := range checks.Runs {
			switch {
			case c.Status != "completed":
				states = append(states, "running")
			case c.Conclusion == "success" || c.Conclusion == "neutral" || c.Conclusion == "skipped":
				states = append(states, "passed")
			default:
				states = append(states, "failed")
			}
		}
	}
	if g.api.get(ctx, repo+"/commits/"+p.Head.SHA+"/status", nil, &status) == nil {
		for _, s := range status.Statuses {
			states = append(states, map[string]string{"success": "passed", "pending": "running", "failure": "failed", "error": "failed"}[s.State])
		}
	}
	pr.Build = worst(states)

	var reviews []struct {
		ID        int       `json:"id"`
		User      ghUser    `json:"user"`
		State     string    `json:"state"`
		Body      string    `json:"body"`
		Submitted time.Time `json:"submitted_at"`
	}
	if err := g.api.get(ctx, repo+"/pulls/"+itoa(pr.Number)+"/reviews", url.Values{"per_page": {"100"}}, &reviews); err != nil {
		return err
	}
	pr.Comments = []PRComment{}
	latest := map[string]string{}
	for _, r := range reviews {
		if r.State == "APPROVED" || r.State == "CHANGES_REQUESTED" || r.State == "DISMISSED" {
			latest[r.User.Login] = r.State
		}
		if r.Body != "" {
			pr.Comments = append(pr.Comments, PRComment{ID: "r" + itoa(r.ID), thread: "general", Message: Message{By: r.User.Login, At: r.Submitted, Text: r.Body, Mine: r.User.Login == g.me}})
		}
	}
	// Approving or requesting changes answers it, unless you are asked again.
	if pr.Indirect && (latest[g.me] == "APPROVED" || latest[g.me] == "CHANGES_REQUESTED") {
		pr.ReviewWanted, pr.Indirect = false, false
	}
	pr.Approvals, pr.Reviewers = 0, len(p.Reviewers)
	for who, s := range latest {
		if s == "APPROVED" {
			pr.Approvals++
		}
		asked := false
		for _, r := range p.Reviewers {
			asked = asked || r.Login == who
		}
		if !asked {
			pr.Reviewers++
		}
	}

	type comment struct {
		ID      int       `json:"id"`
		User    ghUser    `json:"user"`
		Body    string    `json:"body"`
		Path    string    `json:"path"`
		Created time.Time `json:"created_at"`
		ReplyTo int       `json:"in_reply_to_id"`
	}
	var inline, general []comment
	if err := g.api.get(ctx, repo+"/pulls/"+itoa(pr.Number)+"/comments", url.Values{"per_page": {"100"}}, &inline); err != nil {
		return err
	}
	if err := g.api.get(ctx, repo+"/issues/"+itoa(pr.Number)+"/comments", url.Values{"per_page": {"100"}}, &general); err != nil {
		return err
	}
	for _, c := range inline {
		root := c.ReplyTo
		if root == 0 {
			root = c.ID
		}
		pr.Comments = append(pr.Comments, PRComment{ID: itoa(c.ID), Path: c.Path, thread: itoa(root), Message: Message{By: c.User.Login, At: c.Created, Text: c.Body, Mine: c.User.Login == g.me}})
	}
	for _, c := range general {
		pr.Comments = append(pr.Comments, PRComment{ID: itoa(c.ID), thread: "general", Message: Message{By: c.User.Login, At: c.Created, Text: c.Body, Mine: c.User.Login == g.me}})
	}
	sortComments(pr.Comments)
	return nil
}

func (g *github) create(ctx context.Context, repo, title, description, branch, base string) (string, error) {
	var p ghPull
	err := g.api.post(ctx, "/repos/"+repoPath(repo)+"/pulls", map[string]any{"title": title, "body": description, "head": branch, "base": base}, &p)
	return p.HTMLURL, err
}

func (g *github) pullPath(repo string, number int) string {
	return "/repos/" + repoPath(repo) + "/pulls/" + itoa(number)
}

func (g *github) head(ctx context.Context, repo string, number int) (string, error) {
	var p ghPull
	err := g.api.get(ctx, g.pullPath(repo, number), nil, &p)
	if err == nil && p.Head.SHA == "" {
		err = errors.New("GitHub did not say which commit is the latest.")
	}
	return p.Head.SHA, err
}

func (g *github) diff(ctx context.Context, repo string, number int) (string, error) {
	var raw []byte
	err := g.api.send(ctx, http.MethodGet, g.pullPath(repo, number), nil, nil, map[string]string{"Accept": "application/vnd.github.diff"}, &raw)
	return string(raw), err
}

// comment sends one review. GitHub refuses it all if one line is not in the
// diff, so those comments go into the text of the review.
func (g *github) comment(ctx context.Context, repo string, number int, head, summary string, comments []Comment, posted func(int)) error {
	body := summary
	inline := []map[string]any{}
	for _, c := range comments {
		if c.OnLine {
			inline = append(inline, map[string]any{"path": c.Path, "line": c.Line, "side": "RIGHT", "body": c.Body})
		} else {
			body += "\n\n" + c.named()
		}
	}
	err := g.api.post(ctx, g.pullPath(repo, number)+"/reviews", map[string]any{"commit_id": head, "event": "COMMENT", "body": body, "comments": inline}, nil)
	if err == nil {
		for i := range comments {
			posted(i)
		}
	}
	return err
}

func (g *github) verdict(ctx context.Context, repo string, number int, head, verdict, body string) error {
	review := map[string]any{"commit_id": head, "event": map[string]string{"approve": "APPROVE", "request_changes": "REQUEST_CHANGES"}[verdict]}
	if body != "" {
		review["body"] = body
	}
	return g.api.post(ctx, g.pullPath(repo, number)+"/reviews", review, nil)
}
