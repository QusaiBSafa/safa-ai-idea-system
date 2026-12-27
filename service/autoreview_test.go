package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const clean = `{"summary":"Looks right.","decision":"approve","findings":[]}`

const bbPulls = "/bitbucket/repositories/acme/payments-api/pullrequests"

// autoSetup has auto review on. The request that already waits is forgotten
// again when `fresh` is set, as if it had just arrived.
func autoSetup(t *testing.T, answer string, s AutoReview, fresh bool) (*fake, *App, func()) {
	f, a, _ := reviewSetup(t, answer)
	a.spawn = func(run func()) { run() }
	cfg := a.config()
	s.On, s.Repos = true, []string{cfg.Settings.Repos[0].Path}
	cfg.Settings.AutoReview = s
	a.configure(cfg)
	a.sync(context.Background())
	if len(a.state().Reviews) != 0 {
		t.Fatal("turning auto review on reviewed the backlog")
	}
	check := func() {
		if fresh {
			a.mu.Lock()
			delete(a.data.AutoSeen, bbID)
			a.mu.Unlock()
		}
		fresh = false
		a.sync(context.Background())
	}
	return f, a, check
}

func TestAutoReviewIsOffByDefault(t *testing.T) {
	_, a, _ := reviewSetup(t, answer)
	a.spawn = func(run func()) { run() }
	a.data.AutoSeen = map[string]bool{}
	a.sync(context.Background())
	if len(a.state().Reviews) != 0 {
		t.Fatal(a.state().Reviews)
	}
}

func TestAutoReviewRunsOnceForANewRequest(t *testing.T) {
	f, a, check := autoSetup(t, answer, AutoReview{After: "wait", Rules: []Rule{{"Security", true}, {"Speed", false}}}, true)
	check()
	r := a.state().Reviews[bbID]
	if r == nil || r.Status != "ready" || !r.Auto || r.As != "comments" {
		t.Fatalf("%+v", r)
	}
	a.clearReview(bbID)
	check()
	if len(a.state().Reviews) != 0 || len(a.state().AutoLog) != 1 || a.state().AutoLog[0].Result != "Waiting for you." {
		t.Fatal("reviewed twice", a.state().AutoLog)
	}
	if len(f.posts) != 0 {
		t.Fatal("waiting must post nothing", f.posts)
	}
	seen, _ := os.ReadFile(filepath.Join(filepath.Dir(a.config().Tools["claude"]), "seen"))
	if !strings.Contains(string(seen), "- Security") || strings.Contains(string(seen), "- Speed") {
		t.Error("only the ticked rules are sent")
	}
}

func TestAutoReviewSkipsDraftsUntilTheyAreReady(t *testing.T) {
	f, a, check := autoSetup(t, answer, AutoReview{After: "wait", SkipDrafts: true}, true)
	list := f.routes[bbPulls+"?OPEN"]
	f.routes[bbPulls+"?OPEN"] = strings.Replace(list, `{"id":318,`, `{"id":318,"draft":true,`, 1)
	check()
	if len(a.state().Reviews) != 0 {
		t.Fatal("a draft was reviewed")
	}
	f.routes[bbPulls+"?OPEN"] = list
	check()
	if a.state().Reviews[bbID] == nil {
		t.Fatal("it was not reviewed when ready")
	}
}

func TestAutoReviewTable(t *testing.T) {
	serious := answer
	small := `{"summary":"s","decision":"comment","findings":[{"severity":"small","path":"a","line":1,"comment":"c"}]}`
	for name, c := range map[string]struct {
		answer, after, when, build string
		lines                      int
		moved                      bool // the head changes after the review
		posted, approved, rejected bool
	}{
		"wait":                     {answer: serious, after: "wait"},
		"comment":                  {answer: serious, after: "comment", posted: true},
		"approve":                  {answer: clean, after: "decide", when: "serious", build: "SUCCESSFUL", lines: 10, approved: true},
		"no build":                 {answer: clean, after: "decide", when: "serious", build: "", lines: 10},
		"too many lines":           {answer: clean, after: "decide", when: "serious", build: "SUCCESSFUL", lines: 2},
		"serious problem":          {answer: serious, after: "decide", when: "serious", build: "SUCCESSFUL", lines: 10, posted: true, rejected: true},
		"small problem":            {answer: small, after: "decide", when: "serious", build: "SUCCESSFUL", lines: 10, posted: true},
		"any problem":              {answer: small, after: "decide", when: "any", build: "SUCCESSFUL", lines: 10, posted: true, rejected: true},
		"never":                    {answer: serious, after: "decide", when: "never", build: "SUCCESSFUL", lines: 10, posted: true},
		"the AI would not approve": {answer: strings.Replace(clean, `"approve"`, `"comment"`, 1), after: "decide", build: "SUCCESSFUL", lines: 10},
		"changed":                  {answer: serious, after: "comment", moved: true},
	} {
		t.Run(name, func(t *testing.T) {
			f, a, check := autoSetup(t, c.answer, AutoReview{After: c.after, RequestWhen: c.when, MaxLines: c.lines}, true)
			f.routes[bbPulls+"/318/diffstat"] = `{"values":[{"lines_added":2,"lines_removed":1,"status":"modified"}]}`
			f.routes[bbPulls+"/318/statuses"] = `{"values":[]}`
			if c.build != "" {
				f.routes[bbPulls+"/318/statuses"] = `{"values":[{"state":"` + c.build + `"}]}`
			}
			if c.moved {
				// The host gives another commit once the review is stored.
				a.spawn = func(run func()) {
					tool := a.config().Tools["claude"]
					script, _ := os.ReadFile(tool)
					os.WriteFile(tool, append(script, []byte("touch "+tool+".ran\n")...), 0o755)
					f.onGet = func(path string) {
						if _, err := os.Stat(tool + ".ran"); err == nil && path == bbPulls+"/318" {
							f.routes[path] = `{"id":318,"source":{"commit":{"hash":"new"}}}`
						}
					}
					run()
				}
			}
			check()
			_, approved := f.posts[bbPulls+"/318/approve"]
			_, rejected := f.posts[bbPulls+"/318/request-changes"]
			_, posted := f.posts[bbPulls+"/318/comments"]
			if posted != c.posted || approved != c.approved || rejected != c.rejected {
				t.Fatalf("posted %v, approved %v, rejected %v: %+v", posted, approved, rejected, a.state().AutoLog)
			}
		})
	}
}

func TestAutoReviewStopsAtTheLimit(t *testing.T) {
	f, a, check := autoSetup(t, clean, AutoReview{After: "wait"}, false)
	one := `{"id":%d,"title":"t","state":"OPEN","author":{"uuid":"{t}"},"updated_on":"2026-01-01T00:00:00Z","source":{"branch":{"name":"b"},"commit":{"hash":"c318"}},"destination":{"branch":{"name":"main"}},"participants":[{"role":"REVIEWER","user":{"uuid":"{me}"}}]}`
	list := []string{}
	for n := 500; n < 507; n++ {
		list = append(list, strings.Replace(one, "%d", itoa(n), 1))
		path := bbPulls + "/" + itoa(n)
		f.routes[path], f.routes[path+"/diff"] = `{"source":{"commit":{"hash":"c318"}}}`, sample
		f.routes[path+"/statuses"], f.routes[path+"/comments"], f.routes[path+"/diffstat"] = `{"values":[]}`, `{"values":[]}`, `{"values":[]}`
	}
	f.routes[bbPulls+"?OPEN"] = `{"values":[` + strings.Join(list, ",") + `]}`
	check()
	if n := len(a.state().AutoLog); n != maxAuto {
		t.Fatal("reviewed", n)
	}
	check()
	if n := len(a.state().AutoLog); n != 7 {
		t.Fatal("the rest waits for the next check:", n)
	}
}
