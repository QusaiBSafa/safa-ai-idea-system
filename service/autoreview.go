package main

import (
	"context"
	"slices"
	"strings"
	"time"
)

// AutoReview is what the user chose for reviews that start by themselves.
type AutoReview struct {
	On          bool     `json:"on"`
	After       string   `json:"after"` // "wait", "comment" or "decide"
	MaxLines    int      `json:"maxLines"`
	RequestWhen string   `json:"requestWhen"` // "serious", "any" or "never"
	Rules       []Rule   `json:"rules"`
	Prompt      string   `json:"prompt"`
	Model       string   `json:"model"`
	Effort      string   `json:"effort"`
	Repos       []string `json:"repos"` // folders of connected repositories
	SkipDrafts  bool     `json:"skipDrafts"`
}

type Rule struct {
	Name string `json:"name"`
	On   bool   `json:"on"`
}

// AutoDone is one line of the list of the latest auto reviews.
type AutoDone struct {
	Number int       `json:"number"`
	Title  string    `json:"title"`
	Result string    `json:"result"`
	At     time.Time `json:"at"`
}

const (
	maxAuto    = 5 // for each check
	maxAutoLog = 20
)

func (s AutoReview) options() ReviewOptions {
	prompt := strings.TrimSpace(s.Prompt)
	if prompt == "" {
		prompt = defaultPrompt
	}
	wanted := []string{}
	for _, r := range s.Rules {
		if r.On {
			wanted = append(wanted, "- "+r.Name)
		}
	}
	if len(wanted) > 0 {
		prompt += "\n\nLook at:\n" + strings.Join(wanted, "\n")
	}
	return ReviewOptions{Model: s.Model, Effort: s.Effort, Show: "comments", Prompt: prompt}.checked()
}

// chosenRepos lists the repositories that auto review watches, as "host:owner/name".
func chosenRepos(cfg Config) map[string]bool {
	out := map[string]bool{}
	s := cfg.Settings.AutoReview
	if !s.On || cfg.Settings.hides("reviews") { // hiding Reviews pauses it
		return out
	}
	for _, r := range cfg.Settings.Repos {
		if host, repo, ok := parseRemote(r.Remote); ok && connected(cfg, host) && slices.Contains(s.Repos, r.Path) {
			out[host+":"+repo] = true
		}
	}
	return out
}

// autoWaits forgets the repositories that are no longer watched, and says
// whether a watched one still needs its first check. The lock must be held.
func (a *App) autoWaits() bool {
	chosen := chosenRepos(a.cfg)
	for repo := range a.data.AutoReady {
		if !chosen[repo] {
			delete(a.data.AutoReady, repo)
		}
	}
	for repo := range chosen {
		if !a.data.AutoReady[repo] {
			return true
		}
	}
	return false
}

// autoMark runs after each check. The first check of a watched repository marks
// what already waits as seen, so that turning auto review on reviews no
// backlog. The lock must be held.
func (a *App) autoMark(fresh map[string]*sourceData) {
	chosen := chosenRepos(a.cfg)
	a.autoWaits()
	for host, d := range fresh {
		if (d.Error != "" && !d.Partial) || (host != "github" && host != "bitbucket") || !connected(a.cfg, host) {
			continue
		}
		wanted := map[string]bool{}
		for _, p := range d.PRs {
			if p.State != "open" || !p.ReviewWanted || p.Indirect {
				continue
			}
			key := prKey(p)
			wanted[key] = true
			if !a.data.AutoReady[p.Host+":"+p.Repo] {
				a.data.AutoSeen[key] = true
			}
		}
		// A request that is gone counts as new if it comes back.
		for key := range a.data.AutoSeen {
			repo, _, _ := strings.Cut(strings.TrimPrefix(key, host+":"), "#")
			if strings.HasPrefix(key, host+":") && !wanted[key] && !slices.Contains(d.Failed, repo) {
				delete(a.data.AutoSeen, key)
			}
		}
		for repo := range chosen {
			if name, ok := strings.CutPrefix(repo, host+":"); ok && !slices.Contains(d.Failed, name) {
				a.data.AutoReady[repo] = true
			}
		}
	}
}

// nextAuto is the oldest request that auto review has not seen.
func (a *App) nextAuto() (PullRequest, AutoReview, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	s := a.cfg.Settings.AutoReview
	chosen := chosenRepos(a.cfg)
	var next PullRequest
	found := false
	for host, d := range a.data.BySource {
		if !connected(a.cfg, host) {
			continue
		}
		for _, p := range d.PRs {
			repo := p.Host + ":" + p.Repo
			if p.State != "open" || !p.ReviewWanted || p.Indirect || !chosen[repo] || !a.data.AutoReady[repo] || a.data.AutoSeen[prKey(p)] || (p.Draft && s.SkipDrafts) {
				continue
			}
			if !found || p.Updated.Before(next.Updated) {
				next, found = p, true
			}
		}
	}
	return next, s, found
}

func (a *App) autoSee(id string) {
	a.mu.Lock()
	a.data.AutoSeen[id] = true
	err := a.save()
	a.mu.Unlock()
	if err != nil {
		a.emit("problem", "Snow could not save the review on this computer: "+err.Error())
	}
}

// autoReview reviews the new requests, one at a time.
func (a *App) autoReview() {
	a.mu.Lock()
	if a.autoRunning {
		a.mu.Unlock()
		return
	}
	a.autoRunning = true
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		a.autoRunning = false
		a.mu.Unlock()
	}()
	for done := 0; done < maxAuto; {
		p, s, ok := a.nextAuto()
		if !ok {
			return
		}
		id := prKey(p)
		a.mu.Lock()
		r := a.data.Reviews[id]
		reviewed := r != nil && (r.Status == "busy" || r.Head == p.Head)
		a.mu.Unlock()
		if reviewed { // you started one yourself
			a.autoSee(id)
			continue
		}
		options := s.options()
		if _, err := a.startReview(id, options, "", true); err != nil {
			return // too many are running, so it waits for the next check
		}
		a.autoSee(id)
		done++
		ctx, cancel := context.WithTimeout(context.Background(), reviewLimit+10*time.Minute)
		a.runReview(ctx, p, options)
		a.autoAct(ctx, p)
		cancel()
	}
}

// autoAct follows the user's rules after a review. The AI's own decision never
// posts anything; it can only keep Snow from approving.
func (a *App) autoAct(ctx context.Context, p PullRequest) {
	id := prKey(p)
	a.mu.Lock()
	s := a.cfg.Settings.AutoReview
	s.On = s.On && !a.cfg.Settings.hides("reviews")
	var r Review
	if stored := a.data.Reviews[id]; stored != nil {
		r = *stored
	}
	a.mu.Unlock()
	switch {
	case r.Status == "failed":
		a.autoDone(p, "The review failed.")
	case r.Status != "ready":
	case !s.On || s.After == "wait" || r.Cut:
		a.autoDone(p, "Waiting for you.")
	default:
		a.autoDone(p, a.autoPost(ctx, p, s, r))
	}
}

// autoPost posts the findings, then approves or requests changes if the rules
// say so. It returns what happened, in words.
func (a *App) autoPost(ctx context.Context, p PullRequest, s AutoReview, r Review) string {
	id := prKey(p)
	said := ""
	if len(r.Findings) > 0 {
		all := make([]int, len(r.Findings))
		for i := range all {
			all[i] = i
		}
		if err := a.post(ctx, id, all); err != nil {
			return "Snow could not post all comments: " + err.Error() + " Waiting for you."
		}
		said = "Comments posted. "
	}
	if s.After != "decide" {
		return said + "Waiting for you."
	}
	serious := slices.ContainsFunc(r.Findings, func(f Finding) bool { return f.Severity == "serious" })
	verdict := ""
	switch {
	case s.RequestWhen == "serious" && serious, s.RequestWhen == "any" && len(r.Findings) > 0:
		verdict = "request_changes"
	case len(r.Findings) == 0 && r.Decision == "approve" && !r.Binary && a.smallAndGreen(ctx, p, s.MaxLines):
		verdict = "approve"
	default:
		return said + "Waiting for you."
	}
	if err := a.verdict(ctx, id, verdict); err != nil {
		return said + err.Error() + " Waiting for you."
	}
	if verdict == "approve" {
		return "Approved."
	}
	return said + "Changes requested."
}

// smallAndGreen asks the host again, so that an old answer approves nothing.
// A size that the host did not give counts as too large.
func (a *App) smallAndGreen(ctx context.Context, p PullRequest, maxLines int) bool {
	h, err := a.hostOf(ctx, a.config(), p.Host)
	if err != nil {
		return false
	}
	p.Build, p.Files, p.Added, p.Removed = "none", 0, 0, 0
	if h.details(ctx, &p) != nil {
		return false
	}
	return p.Build == "passed" && p.Files > 0 && p.Added+p.Removed <= maxLines
}

func (a *App) autoDone(p PullRequest, result string) {
	a.mu.Lock()
	a.data.AutoLog = append([]AutoDone{{Number: p.Number, Title: p.Title, Result: result, At: a.now().UTC()}}, a.data.AutoLog...)
	a.data.AutoLog = a.data.AutoLog[:min(len(a.data.AutoLog), maxAutoLog)]
	err := a.save()
	a.mu.Unlock()
	if err != nil {
		a.emit("problem", "Snow could not save the review on this computer: "+err.Error())
	}
	a.emit("state", a.state())
	a.emit("notice", map[string]string{"title": "Auto review of #" + itoa(p.Number), "body": p.Title + ". " + result})
}
