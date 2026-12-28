package main

import (
	"context"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
)

// codeHost is the part of Bitbucket and GitHub that Snow needs.
type codeHost interface {
	whoami(ctx context.Context) (string, error)
	pulls(ctx context.Context, repo string) ([]PullRequest, error)
	// asked marks the open pull requests that wait for you but that the list
	// does not show as such.
	asked(ctx context.Context, repo string, prs []PullRequest) error
	details(ctx context.Context, pr *PullRequest) error
	create(ctx context.Context, repo, title, description, branch, base string) (string, error)
	// head is the latest commit of a pull request, and diff what it changes.
	head(ctx context.Context, repo string, number int) (string, error)
	diff(ctx context.Context, repo string, number int) (string, error)
	// comment posts comments, and calls posted for each one that arrived.
	comment(ctx context.Context, repo string, number int, head, summary string, comments []Comment, posted func(int)) error
	verdict(ctx context.Context, repo string, number int, head, verdict, body string) error
}

// Comment is one remark on a pull request. OnLine says that the diff shows the
// line, so the host accepts a comment there.
type Comment struct {
	Path   string
	Line   int
	Body   string
	OnLine bool
}

// named puts the file and line before a comment that is not on a line.
func (c Comment) named() string {
	switch {
	case c.Path == "":
		return c.Body
	case c.Line > 0:
		return c.Path + ", line " + itoa(c.Line) + ": " + c.Body
	}
	return c.Path + ": " + c.Body
}

var hunkRe = regexp.MustCompile(`^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`)

var remoteRe = regexp.MustCompile(`^(?:https?://(?:[^@/]+@)?|ssh://(?:[^@/]+@)?|[^@/:]+@)(github\.com|bitbucket\.org)(?::\d+/|[:/])([\w.-]+)/([\w.-]+?)(?:\.git)?/?$`)

// parseRemote turns a git remote into a host name and "owner/name".
func parseRemote(remote string) (host, repo string, ok bool) {
	m := remoteRe.FindStringSubmatch(strings.TrimSpace(remote))
	if m == nil {
		return "", "", false
	}
	return strings.TrimSuffix(strings.TrimSuffix(m[1], ".com"), ".org"), m[2] + "/" + m[3], true
}

func label(host string) string {
	if host == "github" {
		return "GitHub"
	}
	return "Bitbucket"
}

func repoPath(repo string) string {
	owner, name, _ := strings.Cut(repo, "/")
	return url.PathEscape(owner) + "/" + url.PathEscape(name)
}

// prItems turns pull requests into catch-up lines.
func prItems(prs []PullRequest, since time.Time) []Item {
	items := []Item{}
	for _, p := range prs {
		id := p.Host + ":" + p.Repo + "#" + itoa(p.Number)
		base := Item{Source: p.Host, Where: label(p.Host) + ", #" + itoa(p.Number), URL: p.URL, At: p.Updated, Who: p.Author, Messages: []Message{}}
		if len(p.Tickets) > 0 {
			base.Ticket = p.Tickets[0]
		}
		switch {
		case p.State == "merged":
			if p.Mine && p.Updated.After(since) {
				base.ID, base.Group, base.Ask = "merged:"+id, GroupNews, "Your pull request was merged: "+p.Title
				base.Why = "You wrote this pull request. You do not need to do anything."
				items = append(items, base)
			}
		case p.ReviewWanted:
			base.ID, base.Group, base.Ask, base.Why = "review:"+id, GroupReview, p.Title, "You are a reviewer and have not approved this yet."
			if p.Build == "failed" {
				base.Why += " The build has failed, so it may change."
			}
			items = append(items, base)
		case p.Mine:
			if p.Build == "failed" {
				fix := base
				fix.ID, fix.Group, fix.Ask, fix.Why = "build:"+id, GroupFix, "The build failed on "+p.Title, "You wrote this pull request, and its latest build failed."
				items = append(items, fix)
			}
			if c := unanswered(p.Comments); c != nil {
				base.ID, base.Group, base.Who, base.At = "comment:"+id+":"+c.ID, GroupReply, c.By, c.At
				base.Ask, base.Why = headline(c.Text), c.By+" commented on your pull request, and you have not answered."
				for _, m := range p.Comments {
					if m.thread == c.thread {
						base.Messages = append(base.Messages, m.Message)
					}
				}
				items = append(items, base)
			}
		}
	}
	return items
}

// unanswered finds the oldest thread where somebody else wrote last.
func unanswered(cs []PRComment) *PRComment {
	last := map[string]*PRComment{}
	order := []string{}
	for i := range cs {
		if last[cs[i].thread] == nil {
			order = append(order, cs[i].thread)
		}
		last[cs[i].thread] = &cs[i]
	}
	for _, t := range order {
		if !last[t].Mine {
			return last[t]
		}
	}
	return nil
}

func sortComments(cs []PRComment) {
	slices.SortStableFunc(cs, func(a, b PRComment) int { return a.At.Compare(b.At) })
}
