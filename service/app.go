package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

func itoa(n int) string { return strconv.Itoa(n) }

const lookBack = 7 * 24 * time.Hour

// Endpoints can be replaced by tests.
type Endpoints struct{ Slack, Atlassian, Bitbucket, GitHub string }

var defaultEndpoints = Endpoints{
	Slack: "https://slack.com/api", Atlassian: "https://api.atlassian.com", Bitbucket: "https://api.bitbucket.org/2.0", GitHub: "https://api.github.com",
}

// saved is written to disk between runs. It holds no tokens.
type saved struct {
	BySource  map[string]*sourceData `json:"bySource"`
	Done      map[string]time.Time   `json:"done"`
	Snoozed   map[string]time.Time   `json:"snoozed"`
	Seen      map[string]time.Time   `json:"seen"`
	LastSync  time.Time              `json:"lastSync"`
	TicketsAt time.Time              `json:"ticketsAt"`
	Reviews   map[string]*Review     `json:"reviews"`
	AutoSeen  map[string]bool        `json:"autoSeen"`
	AutoReady map[string]bool        `json:"autoReady"` // repositories whose first check is done
	AutoLog   []AutoDone             `json:"autoLog"`
}

type sourceData struct {
	Items   []Item        `json:"items"`
	Tickets []Ticket      `json:"tickets"`
	PRs     []PullRequest `json:"prs"`
	Error   string        `json:"error"`
	// Some repositories answered and others did not.
	Partial bool     `json:"-"`
	Failed  []string `json:"-"` // the repositories that did not
}

type App struct {
	emit      func(event string, data any)
	now       func() time.Time
	endpoints Endpoints

	mu          sync.Mutex
	cfg         Config
	ready       bool
	data        saved
	next        time.Time
	syncing     bool
	again       bool // another check was asked for during this one
	wake        chan struct{}
	posting     map[string]bool // pull requests that are being posted to
	autoRunning bool
	spawn       func(func()) // runs work that a check does not wait for

	usage    *usage
	tasks    []*Task
	taskWake chan struct{}
	taskRuns map[string]context.CancelFunc // the tasks that the AI works on now
	working  sync.WaitGroup
	taskCtx  context.Context // ends when Snow closes
}

func newApp(emit func(string, any)) *App {
	return &App{emit: emit, now: time.Now, endpoints: defaultEndpoints, data: emptySaved(), wake: make(chan struct{}, 1), posting: map[string]bool{}, spawn: func(f func()) { go f() },
		usage: newUsage(), taskWake: make(chan struct{}, 1), taskRuns: map[string]context.CancelFunc{}}
}

func emptySaved() saved {
	return saved{BySource: map[string]*sourceData{}, Done: map[string]time.Time{}, Snoozed: map[string]time.Time{}, Seen: map[string]time.Time{}, Reviews: map[string]*Review{}, AutoSeen: map[string]bool{}, AutoReady: map[string]bool{}}
}

func (a *App) file() string { return filepath.Join(a.cfg.DataDir, "catchup.json") }

func (a *App) configure(cfg Config) {
	a.mu.Lock()
	first := !a.ready
	a.cfg, a.ready = cfg, true
	if first {
		if raw, err := os.ReadFile(a.file()); err == nil {
			d := emptySaved()
			if json.Unmarshal(raw, &d) == nil && d.BySource != nil && d.Done != nil && d.Snoozed != nil && d.Seen != nil {
				a.data = d
			}
		}
		for _, r := range a.data.Reviews {
			if r.Status == "busy" {
				r.Status, r.Error = "failed", "Snow closed while this review was running."
			}
			for i := range r.Talk {
				if r.Talk[i].waits() {
					r.Talk[i].Error = "Snow closed before the answer came."
				}
			}
		}
		cleanReviews(cfg)
		a.usage.load(cfg.DataDir)
		a.loadTasks()
	}
	// Forget what came from a service that is no longer connected.
	for name := range a.data.BySource {
		if !connected(cfg, name) {
			delete(a.data.BySource, name)
		}
	}
	a.next = nextSync(cfg.Settings, a.data.LastSync, a.now())
	if a.autoWaits() { // check now, so that only newer requests are reviewed
		a.next = a.now()
	}
	a.mu.Unlock()
	select {
	case a.wake <- struct{}{}:
	default:
	}
	a.wakeTasks()
}

func connected(cfg Config, name string) bool {
	switch name {
	case "slack":
		return cfg.Secrets.Slack != ""
	case "jira":
		return cfg.Secrets.Jira != ""
	case "bitbucket":
		return cfg.Secrets.Bitbucket != ""
	case "github":
		return cfg.Secrets.GitHub != ""
	}
	return false
}

func anyConnected(cfg Config) bool {
	return slices.ContainsFunc([]string{"slack", "jira", "bitbucket", "github"}, func(n string) bool { return connected(cfg, n) })
}

// nextSync says when the next scheduled check is due. The zero time means never.
func nextSync(s Settings, last, now time.Time) time.Time {
	switch s.Schedule {
	case "manual":
		return time.Time{}
	case "daily":
		at, err := time.Parse("15:04", s.DailyAt)
		if err != nil {
			at, _ = time.Parse("15:04", "09:00")
		}
		local := now.Local()
		today := time.Date(local.Year(), local.Month(), local.Day(), at.Hour(), at.Minute(), 0, 0, local.Location())
		if !now.Before(today) && last.Before(today) {
			return now
		}
		if now.Before(today) {
			return today
		}
		return today.AddDate(0, 0, 1)
	}
	every := time.Hour
	if s.Schedule == "often" {
		every = 10 * time.Minute
	}
	if last.IsZero() || now.Sub(last) >= every {
		return now
	}
	return last.Add(every)
}

// run starts scheduled checks. It looks at the clock every minute instead of
// sleeping until the next check, so it also works after the computer wakes up.
func (a *App) run(ctx context.Context) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		a.mu.Lock()
		due := a.ready && anyConnected(a.cfg) && !a.next.IsZero() && !a.now().Before(a.next)
		a.mu.Unlock()
		if due {
			a.sync(ctx)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-a.wake:
		}
	}
}

func (a *App) sync(ctx context.Context) {
	a.mu.Lock()
	if a.syncing || !a.ready {
		a.again = a.syncing
		a.mu.Unlock()
		return
	}
	a.syncing = true
	cfg := a.cfg
	old := map[string]*sourceData{}
	for k, v := range a.data.BySource {
		old[k] = v
	}
	a.mu.Unlock()
	a.emit("state", a.state())

	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	since := a.now().Add(-lookBack)
	fresh := map[string]*sourceData{}

	// Jira goes first: its project keys help to spot tickets in other places.
	if connected(cfg, "jira") {
		fresh["jira"] = a.checkJira(ctx, cfg, since)
	}
	tickets := []Ticket{}
	for _, d := range []*sourceData{fresh["jira"], old["jira"]} {
		if d != nil && len(d.Tickets) > 0 {
			tickets = d.Tickets
			break
		}
	}
	known := map[string]bool{}
	for _, t := range tickets {
		project, _, _ := strings.Cut(t.Key, "-")
		known[project] = true
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	for name, check := range map[string]func() *sourceData{
		"slack":     func() *sourceData { return a.checkSlack(ctx, cfg, since, known) },
		"bitbucket": func() *sourceData { return a.checkCode(ctx, cfg, "bitbucket", since, tickets, known, old["bitbucket"]) },
		"github":    func() *sourceData { return a.checkCode(ctx, cfg, "github", since, tickets, known, old["github"]) },
	} {
		if !connected(cfg, name) {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			d := check()
			mu.Lock()
			fresh[name] = d
			mu.Unlock()
		}()
	}
	wg.Wait()

	a.mu.Lock()
	for name, d := range fresh {
		if !connected(a.cfg, name) {
			continue
		}
		if prev := old[name]; d.Error != "" && !d.Partial && prev != nil { // keep the last good answer
			d = &sourceData{Items: prev.Items, Tickets: prev.Tickets, PRs: prev.PRs, Error: d.Error}
		}
		a.data.BySource[name] = d
		if name == "jira" && d.Error == "" {
			a.data.TicketsAt = a.now().UTC()
		}
	}
	a.data.LastSync = a.now().UTC()
	a.next = nextSync(a.cfg.Settings, a.data.LastSync, a.now())
	a.syncing = false
	if a.again { // a service or repository was added meanwhile
		a.again, a.next = false, a.now()
		select {
		case a.wake <- struct{}{}:
		default:
		}
	}
	a.autoMark(fresh)
	a.prune()
	a.dropReviews()
	news := a.unseen()
	err := a.save()
	a.mu.Unlock()

	a.emit("state", a.state())
	if err != nil {
		a.emit("problem", "Snow could not save the catch-up on this computer: "+err.Error())
	}
	if len(news) > 0 {
		a.emit("new-items", news)
	}
	a.spawn(a.autoReview)
}

// refreshTickets asks Jira alone, and keeps the old tickets if it cannot.
func (a *App) refreshTickets(ctx context.Context) error {
	cfg := a.config()
	if !connected(cfg, "jira") {
		return errors.New("Connect Jira first.")
	}
	d := a.checkJira(ctx, cfg, a.now().Add(-lookBack))
	if d.Error != "" {
		return errors.New(d.Error)
	}
	a.mu.Lock()
	if !connected(a.cfg, "jira") {
		a.mu.Unlock()
		return nil
	}
	a.data.BySource["jira"] = d
	a.data.TicketsAt = a.now().UTC()
	err := a.save()
	a.mu.Unlock()
	a.emit("state", a.state())
	return err
}

// unseen returns items that need the user and were not announced before. What
// belongs to a hidden screen is not announced, now or when it is shown again.
func (a *App) unseen() []Item {
	out := []Item{}
	s := a.cfg.Settings
	for _, i := range a.waiting() {
		if _, ok := a.data.Seen[i.ID]; !ok && i.Group != GroupNews && !s.hides("catchup") && !(i.Group == GroupReview && s.hides("reviews")) {
			out = append(out, i)
		}
		a.data.Seen[i.ID] = a.now().UTC()
	}
	return out
}

func (a *App) prune() {
	for _, m := range []map[string]time.Time{a.data.Done, a.data.Seen, a.data.Snoozed} {
		for id, t := range m {
			if a.now().Sub(t) > 60*24*time.Hour {
				delete(m, id)
			}
		}
	}
}

// dropReviews forgets the reviews of pull requests that are no longer listed.
// A host that could not be checked keeps its old list, so nothing is lost then.
func (a *App) dropReviews() {
	listed := map[string]bool{}
	for _, d := range a.data.BySource {
		for _, p := range d.PRs {
			listed[prKey(p)] = true
		}
	}
	for id, r := range a.data.Reviews {
		if !listed[id] && r.Status != "busy" {
			delete(a.data.Reviews, id)
		}
	}
}

func (a *App) save() error { return writeFile(a.file(), a.data) }

// jira signs in, so what it returns is ready to use.
func (a *App) jira(ctx context.Context, cfg Config) (*jira, error) {
	j, err := newJira(a.endpoints.Atlassian, cfg.Settings.Jira, cfg.Secrets.Jira)
	if err != nil {
		return nil, err
	}
	if _, err := j.whoami(ctx); err != nil {
		return nil, err
	}
	return j, nil
}

func (a *App) checkJira(ctx context.Context, cfg Config, since time.Time) *sourceData {
	fail := func(err error) *sourceData { return &sourceData{Error: err.Error()} }
	j, err := a.jira(ctx, cfg)
	if err != nil {
		return fail(err)
	}
	tickets, err := j.tickets(ctx)
	if err != nil {
		return fail(err)
	}
	items, err := j.items(ctx, tickets, since)
	if err != nil {
		return fail(err)
	}
	return &sourceData{Items: items, Tickets: tickets}
}

func (a *App) checkSlack(ctx context.Context, cfg Config, since time.Time, known map[string]bool) *sourceData {
	s, err := newSlack(a.endpoints.Slack, cfg.Secrets.Slack)
	if err != nil {
		return &sourceData{Error: err.Error()}
	}
	items, err := s.items(ctx, since, known)
	if err != nil {
		return &sourceData{Error: err.Error()}
	}
	return &sourceData{Items: items}
}

func (a *App) host(cfg Config, name string) (codeHost, error) {
	if name == "github" {
		return newGitHub(a.endpoints.GitHub, cfg.Secrets.GitHub)
	}
	return newBitbucket(a.endpoints.Bitbucket, cfg.Settings.Bitbucket.Email, cfg.Secrets.Bitbucket)
}

func (a *App) checkCode(ctx context.Context, cfg Config, name string, since time.Time, tickets []Ticket, known map[string]bool, prev *sourceData) *sourceData {
	h, err := a.host(cfg, name)
	if err == nil {
		_, err = h.whoami(ctx)
	}
	if err != nil {
		return &sourceData{Error: err.Error()}
	}
	mine := map[string]bool{}
	for _, t := range tickets {
		mine[t.Key] = true
	}
	kept, done := []PullRequest{}, map[string]bool{}
	problems, failed := []string{}, []string{}
	lists := []repoList{}
	for _, r := range cfg.Settings.Repos {
		host, repo, ok := parseRemote(r.Remote)
		if !ok || host != name || done[strings.ToLower(repo)] {
			continue
		}
		done[strings.ToLower(repo)] = true
		prs, err := h.pulls(ctx, repo)
		if err == nil {
			err = h.asked(ctx, repo, prs)
			lists = append(lists, repoList{repo: repo, prs: prs})
			if err != nil {
				problems = append(problems, repo+": "+err.Error())
			}
			continue
		}
		lists = append(lists, repoList{repo: repo, err: err})
	}
	// Bitbucket reviews are found without adding the repository.
	if bb, ok := h.(*bitbucket); ok {
		more, err := bb.elsewhere(ctx, done, a.now())
		if err != nil {
			problems = append(problems, err.Error())
			if prev != nil { // keep what was found there before
				for _, p := range prev.PRs {
					if !done[strings.ToLower(p.Repo)] {
						kept, failed = append(kept, p), append(failed, p.Repo)
					}
				}
			}
		}
		lists = append(lists, more...)
	}
	for _, list := range lists {
		repo, prs := list.repo, list.prs
		if list.err != nil { // keep what is known of this one, and check the others
			problems, failed = append(problems, repo+": "+list.err.Error()), append(failed, repo)
			if prev != nil {
				for _, p := range prev.PRs {
					if p.Repo == repo {
						kept = append(kept, p)
					}
				}
			}
			continue
		}
		var trouble error
		for i := range prs {
			p := &prs[i]
			p.Tickets = ticketKeys(known, p.Branch, p.Title)
			forTicket := slices.ContainsFunc(p.Tickets, func(k string) bool { return mine[k] })
			a.mu.Lock()
			reviewed := a.data.Reviews[prKey(*p)] != nil // so you can still answer it
			a.mu.Unlock()
			wanted := func() bool { return p.Mine || p.ReviewWanted || forTicket || reviewed }
			if !wanted() {
				continue
			}
			if p.State == "open" {
				if err := h.details(ctx, p); err != nil {
					trouble = fmt.Errorf("#%d: %w", p.Number, err)
				}
			}
			if wanted() { // details may find that you answered
				kept = append(kept, *p)
			}
		}
		if trouble != nil {
			problems = append(problems, repo+": "+trouble.Error())
		}
	}
	return &sourceData{Items: prItems(kept, since), PRs: kept, Error: clip(strings.Join(problems, " "), 500), Partial: len(problems) > 0, Failed: failed}
}

// visible lists what the catch-up shows.
func (a *App) visible() []Item {
	items := a.waiting()
	if a.cfg.Settings.hides("reviews") {
		items = slices.DeleteFunc(items, func(i Item) bool { return i.Group == GroupReview })
	}
	return items
}

// waiting lists the items that are neither done nor snoozed.
func (a *App) waiting() []Item {
	out := []Item{}
	for _, d := range a.data.BySource {
		for _, i := range d.Items {
			if _, done := a.data.Done[i.ID]; done || a.now().Before(a.data.Snoozed[i.ID]) {
				continue
			}
			out = append(out, i)
		}
	}
	slices.SortFunc(out, func(x, y Item) int {
		if c := y.At.Compare(x.At); c != 0 {
			return c
		}
		return strings.Compare(x.ID, y.ID)
	})
	return out
}

func (a *App) state() State {
	a.mu.Lock()
	defer a.mu.Unlock()
	s := State{Items: a.visible(), Tickets: []Ticket{}, PRs: []PullRequest{}, Errors: map[string]string{}, LastSync: a.data.LastSync, TicketsAt: a.data.TicketsAt, NextSync: a.next, Syncing: a.syncing, Reviews: maps.Clone(a.data.Reviews), AutoLog: append([]AutoDone{}, a.data.AutoLog...), Tasks: a.taskList()}
	for _, name := range []string{"slack", "jira", "bitbucket", "github"} {
		if d := a.data.BySource[name]; d != nil {
			s.Tickets = append(s.Tickets, d.Tickets...)
			s.PRs = append(s.PRs, d.PRs...)
			if d.Error != "" {
				s.Errors[name] = d.Error
			}
		}
	}
	return s
}

func (a *App) config() Config { a.mu.Lock(); defer a.mu.Unlock(); return a.cfg }

func (a *App) item(id string) (Item, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, d := range a.data.BySource {
		for _, i := range d.Items {
			if i.ID == id {
				return i, nil
			}
		}
	}
	return Item{}, errors.New("That item is no longer in the catch-up.")
}

func (a *App) mark(id string, snoozeUntil time.Time) error {
	a.mu.Lock()
	if snoozeUntil.IsZero() {
		a.data.Done[id] = a.now().UTC()
	} else {
		a.data.Snoozed[id] = snoozeUntil
		delete(a.data.Seen, id)
	}
	err := a.save()
	a.mu.Unlock()
	a.emit("state", a.state())
	return err
}

func (a *App) reply(ctx context.Context, id, text string) error {
	i, err := a.item(id)
	if err != nil {
		return err
	}
	if strings.TrimSpace(text) == "" {
		return errors.New("Write a reply first.")
	}
	cfg := a.config()
	switch {
	case i.Source == "slack" && i.CanReply:
		s, err := newSlack(a.endpoints.Slack, cfg.Secrets.Slack)
		if err != nil {
			return err
		}
		if err := s.send(ctx, i.Channel, i.Thread, text); err != nil {
			return err
		}
	case i.Source == "jira" && i.CanReply:
		j, err := a.jira(ctx, cfg)
		if err != nil {
			return err
		}
		if err := j.comment(ctx, i.Ticket, text); err != nil {
			return err
		}
	default:
		return errors.New("Reply to this one on its own page.")
	}
	return a.mark(id, time.Time{})
}

func (a *App) repo(path string) (Repo, error) {
	for _, r := range a.config().Settings.Repos {
		if r.Path == path {
			return r, nil
		}
	}
	return Repo{}, errors.New("Add this repository in Settings first.")
}

func (a *App) openPR(ctx context.Context, path, title, description, branch, base string) (string, error) {
	r, err := a.repo(path)
	if err != nil {
		return "", err
	}
	host, repo, ok := parseRemote(r.Remote)
	if !ok {
		return "", errors.New("Snow can open pull requests on Bitbucket and GitHub only.")
	}
	cfg := a.config()
	if !connected(cfg, host) {
		return "", errors.New("Connect " + label(host) + " first.")
	}
	h, err := a.host(cfg, host)
	if err != nil {
		return "", err
	}
	return h.create(ctx, repo, title, description, branch, base)
}
