package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func find(items []Item, prefix string) *Item {
	for i := range items {
		if strings.HasPrefix(items[i].ID, prefix) {
			return &items[i]
		}
	}
	return nil
}

func TestCatchUp(t *testing.T) {
	f := newFake(t)
	a, events := f.app(t)
	a.sync(context.Background())
	s := a.state()
	if len(s.Errors) != 0 {
		t.Fatalf("errors: %v", s.Errors)
	}
	want := map[string]string{
		"slack:C1": GroupReply, "slack:D1": GroupReply, "jira:PAY-471:9": GroupReply, "review:bitbucket:acme/payments-api#318": GroupReview,
		"build:bitbucket:acme/payments-api#327": GroupFix, "comment:bitbucket:acme/payments-api#327:1": GroupReply, "merged:bitbucket:acme/payments-api#309": GroupNews,
	}
	for id, group := range want {
		if i := find(s.Items, id); i == nil || i.Group != group {
			t.Errorf("%s: got %+v, want group %s", id, i, group)
		}
	}
	if len(s.Items) != len(want) {
		for _, i := range s.Items {
			t.Log(i.ID)
		}
		t.Errorf("got %d items, want %d", len(s.Items), len(want))
	}
	if i := find(s.Items, "slack:C1"); i.Ticket != "PAY-482" || i.Who != "Lena Fischer" || !strings.Contains(i.Messages[0].Text, "updates & complained") || i.Ask != "@Lena Fischer should PAY-482 retry for 24 or 72 hours?" {
		t.Errorf("slack item: %+v", i)
	}
	if i := find(s.Items, "jira:"); i.Ask != "Does the export need the tax column?" {
		t.Errorf("jira ask: %q", i.Ask)
	}
	if len(s.Tickets) != 3 || len(s.PRs) != 4 {
		t.Errorf("%d tickets, %d pull requests", len(s.Tickets), len(s.PRs))
	}
	for _, p := range s.PRs {
		switch p.Number {
		case 327:
			if p.Build != "failed" || p.Conflicts != "yes" || p.Approvals != 1 || p.Reviewers != 2 || len(p.Comments) != 1 || p.WaitingFor[0] != "Omar" {
				t.Errorf("bitbucket: %+v", p)
			}
		case 7:
			if p.Build != "running" || p.Conflicts != "no" || p.Approvals != 1 || p.Reviewers != 2 || p.Tickets[0] != "PAY-471" {
				t.Errorf("github: %+v", p)
			}
		}
	}
	if !slices.Contains(*events, "new-items") {
		t.Error("no event for new items")
	}
	*events = nil
	a.sync(context.Background())
	if slices.Contains(*events, "new-items") {
		t.Error("the same items were announced twice")
	}
}

func TestReplySnoozeAndRestart(t *testing.T) {
	f := newFake(t)
	a, _ := f.app(t)
	a.sync(context.Background())
	slackItem := find(a.state().Items, "slack:C1")
	if err := a.reply(context.Background(), slackItem.ID, "72 hours <!channel>"); err != nil {
		t.Fatal(err)
	}
	post := f.posts["/slack/chat.postMessage"]
	if post["channel"] != "C1" || post["thread_ts"] != slackItem.Thread || post["text"] != "72 hours &lt;!channel&gt;" {
		t.Errorf("slack post: %v", post)
	}
	jiraItem := find(a.state().Items, "jira:")
	if err := a.reply(context.Background(), jiraItem.ID, "Yes.\n\nPlease add it."); err != nil {
		t.Fatal(err)
	}
	if raw, _ := json.Marshal(f.posts["/rest/api/3/issue/PAY-471/comment"]); strings.Count(string(raw), "paragraph") != 2 {
		t.Errorf("jira post: %s", raw)
	}
	dm := find(a.state().Items, "slack:D1")
	a.mark(dm.ID, time.Now().Add(time.Hour))
	if s := a.state(); find(s.Items, "slack:") != nil || find(s.Items, "jira:") != nil {
		t.Error("finished or snoozed items are still listed")
	}

	again := newApp(func(string, any) {})
	again.endpoints = a.endpoints
	again.configure(a.cfg)
	if s := again.state(); len(s.Items) != 4 || s.LastSync.IsZero() {
		t.Errorf("after a restart: %d items, last check %v", len(s.Items), s.LastSync)
	}
	again.now = func() time.Time { return time.Now().Add(2 * time.Hour) }
	if find(again.state().Items, "slack:D1") == nil {
		t.Error("the snoozed item did not come back")
	}
	raw, _ := os.ReadFile(a.file())
	if strings.Contains(string(raw), "tok-") {
		t.Error("a token was written to disk")
	}
}

func TestOneServiceDown(t *testing.T) {
	f := newFake(t)
	a, _ := f.app(t)
	a.sync(context.Background())
	before := len(a.state().Items)
	f.down["slack"] = true
	a.sync(context.Background())
	s := a.state()
	if len(s.Items) != before || s.Errors["slack"] == "" || len(s.Errors) != 1 {
		t.Errorf("%d items (had %d), errors %v", len(s.Items), before, s.Errors)
	}
}

func TestTicketsAndPullRequests(t *testing.T) {
	f := newFake(t)
	a, _ := f.app(t)
	ctx := context.Background()
	got, err := a.handle(ctx, "ticket.get", json.RawMessage(`{"key":"PAY-482"}`))
	if err != nil {
		t.Fatal(err)
	}
	d := got.(*TicketDetail)
	if d.Description != "Webhooks stop retrying after 24 hours.\n\n• Retry for 72 hours\n• Show each try" || len(d.Comments) != 2 || d.Comments[0].By != "Omar" || len(d.Transitions) != 1 {
		t.Errorf("%q %+v", d.Description, d)
	}
	url, err := a.openPR(ctx, os.TempDir(), "PAY-482 Retry", "Text", "feature/x", "main")
	if err != nil || !strings.HasSuffix(url, "/400") {
		t.Error(url, err)
	}
	if _, err := a.openPR(ctx, "/not-added", "t", "", "b", "main"); err == nil {
		t.Error("opened a pull request for a folder that was not added")
	}
	if _, err := a.test(ctx, params{Service: "slack", Secret: "wrong"}); err == nil || !strings.Contains(err.Error(), "not accepted") {
		t.Error("wrong token:", err)
	}
}

func TestJiraTokens(t *testing.T) {
	f := newFake(t)
	a, _ := f.app(t)
	ctx := context.Background()
	try := func(url, email, token string) (string, error) {
		return a.test(ctx, params{Service: "jira", Secret: token, Settings: Settings{Jira: Site{url, email}}})
	}
	for _, token := range []string{"tok-rest", "scoped"} {
		if who, err := try(f.URL, "me@acme.test", token); err != nil || who != "Qusai" {
			t.Errorf("%s: %q %v", token, who, err)
		}
	}
	for _, c := range []struct{ email, token, want string }{
		{"other@acme.test", "tok-rest", "email and token together"},
		{"other@acme.test", "scoped", "email and token together"},
		{"me@acme.test", "few-scopes", "missing a scope"},
	} {
		if _, err := try(f.URL, c.email, c.token); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%+v: %v", c, err)
		}
	}
	notCloud := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/rest/api/3/myself" {
			w.WriteHeader(401)
			return
		}
		http.NotFound(w, r)
	}))
	defer notCloud.Close()
	if _, err := try(notCloud.URL, "me@acme.test", "x"); err == nil || !strings.Contains(err.Error(), "Jira Cloud address") {
		t.Error("not Jira Cloud:", err)
	}

	// Everything else has to use the gateway too.
	cfg := a.cfg
	cfg.Secrets.Jira = "scoped"
	a.configure(cfg)
	a.sync(ctx)
	if s := a.state(); s.Errors["jira"] != "" || len(s.Tickets) != 3 || s.Tickets[0].URL != f.URL+"/browse/PAY-482" {
		t.Errorf("sync: %v %+v", s.Errors, s.Tickets)
	}
	if err := a.reply(ctx, find(a.state().Items, "jira:").ID, "Yes"); err != nil {
		t.Error("reply:", err)
	}
	for _, method := range []string{"ticket.get", "ticket.comment", "ticket.move"} {
		if _, err := a.handle(ctx, method, json.RawMessage(`{"key":"PAY-482","text":"Hi","transition":"31"}`)); err != nil {
			t.Error(method, err)
		}
	}
}

func TestAI(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell script")
	}
	f := newFake(t)
	a, _ := f.app(t)
	a.sync(context.Background())
	bin := filepath.Join(t.TempDir(), "claude")
	os.WriteFile(bin, []byte("#!/bin/sh\ncat > \"$0.in\"\necho \"$@\" > \"$0.args\"\necho \"key=$ANTHROPIC_API_KEY\" > \"$0.env\"\ncat \"$0.out\"\n"), 0o755)
	os.WriteFile(bin+".out", []byte("```\nFinish PAY-482.\n```"), 0o600)
	t.Setenv("ANTHROPIC_API_KEY", "from-the-shell")
	cfg := a.cfg
	cfg.Tools = map[string]string{"claude": bin}
	cfg.Settings.Workflow = "If this is a bug, write a test first."
	a.configure(cfg)
	got, err := a.handle(context.Background(), "workflow.suggest", json.RawMessage(`{"key":"PAY-482","repo":`+quote(os.TempDir())+`}`))
	if err != nil {
		t.Fatal(err)
	}
	if got != "Finish PAY-482." {
		t.Errorf("%+v", got)
	}
	in, _ := os.ReadFile(bin + ".in")
	args, _ := os.ReadFile(bin + ".args")
	env, _ := os.ReadFile(bin + ".env")
	if !strings.Contains(string(in), "Retry for 72 hours") || strings.Contains(string(args), "PAY-482") {
		t.Errorf("the ticket must go in on standard input only. args: %s", args)
	}
	for _, want := range []string{"If this is a bug, write a test first.", "review comments", "Please add a limit"} {
		if !strings.Contains(string(in), want) {
			t.Errorf("the AI was not told %q:\n%s", want, in)
		}
	}
	os.WriteFile(bin+".out", []byte(`Here: ["One.", " ", "Two\nlines.", "3", "4", "5", "6"]`), 0o600)
	got, err = a.handle(context.Background(), "ticket.summary", json.RawMessage(`{"key":"PAY-482"}`))
	if s, ok := got.(Summary); err != nil || !ok || len(s.Lines) != 5 || s.Lines[1] != "Two lines." || s.Version == "" {
		t.Errorf("%+v %v", got, err)
	}
	if string(env) != "key=\n" {
		t.Errorf("a key from the shell reached a plan user: %s", env)
	}
	cfg.Settings.AIAuth, cfg.Secrets.AI = "key", "sk-mine"
	if e := aiEnv([]string{"A=1", "ANTHROPIC_API_KEY=old"}, cfg); !slices.Equal(e, []string{"A=1", "ANTHROPIC_API_KEY=sk-mine"}) {
		t.Error(e)
	}
}

func quote(s string) string { b, _ := json.Marshal(s); return string(b) }

func TestACheckDuringACheckComesAfterIt(t *testing.T) {
	a, _ := newFake(t).app(t)
	a.syncing = true
	a.sync(context.Background())
	a.syncing = false
	a.sync(context.Background())
	if next := a.state().NextSync; next.After(time.Now()) {
		t.Error("the second check waits until", next)
	}
	a.sync(context.Background())
	if next := a.state().NextSync; !next.After(time.Now()) {
		t.Error("it does not stop checking")
	}
}

func TestSchedule(t *testing.T) {
	at := func(s string) time.Time { v, _ := time.ParseInLocation("2006-01-02 15:04", s, time.Local); return v }
	for _, c := range []struct{ schedule, last, now, want string }{
		{"often", "2026-01-05 08:55", "2026-01-05 09:00", "2026-01-05 09:05"},
		{"often", "2026-01-05 08:30", "2026-01-05 09:00", "2026-01-05 09:00"},
		{"hourly", "2026-01-05 08:30", "2026-01-05 09:00", "2026-01-05 09:30"},
		{"hourly", "2026-01-05 01:00", "2026-01-05 09:00", "2026-01-05 09:00"},
		{"daily", "2026-01-04 09:00", "2026-01-05 08:00", "2026-01-05 09:00"},
		{"daily", "2026-01-04 09:00", "2026-01-05 10:00", "2026-01-05 10:00"},
		{"daily", "2026-01-05 09:00", "2026-01-05 10:00", "2026-01-06 09:00"},
	} {
		if got := nextSync(Settings{Schedule: c.schedule, DailyAt: "09:00"}, at(c.last), at(c.now)); !got.Equal(at(c.want)) {
			t.Errorf("%+v: got %v", c, got)
		}
	}
	if !nextSync(Settings{Schedule: "manual"}, time.Time{}, time.Now()).IsZero() {
		t.Error("manual must never be due")
	}
}

func TestRemotesAndKeys(t *testing.T) {
	for remote, want := range map[string]string{
		"git@bitbucket.org:acme/pay.api.git": "bitbucket acme/pay.api", "https://me@bitbucket.org/acme/pay": "bitbucket acme/pay",
		"ssh://git@github.com/acme/web.git": "github acme/web", "https://github.com/acme/web/": "github acme/web",
		"https://evil.test/github.com/acme/web": "", "https://github.com.evil.test/a/b": "", "": "",
	} {
		h, r, ok := parseRemote(remote)
		if got := strings.TrimSpace(h + " " + r); got != want || ok != (want != "") {
			t.Errorf("%s: got %q", remote, got)
		}
	}
	keys := ticketKeys(map[string]bool{"PAY": true}, "feature/pay-482-utf-8", "PAY-471,PAY-482 and PAY-12")
	if !slices.Equal(keys, []string{"PAY-482", "PAY-471", "PAY-12"}) {
		t.Error(keys)
	}
}

func TestStaysOnItsServer(t *testing.T) {
	if _, err := newAPI("http://jira.acme.test", bearer("x")); err == nil {
		t.Error("allowed a token over plain http")
	}
	a, _ := newAPI("https://api.bitbucket.org/2.0", bearer("x"))
	if err := a.get(context.Background(), "https://evil.test/next", nil, nil); err == nil {
		t.Error("followed a link to another server")
	}
}

func TestServe(t *testing.T) {
	f := newFake(t)
	in, stdin := io.Pipe()
	stdout, out := io.Pipe()
	finished := make(chan struct{})
	go func() {
		serve(in, out, Endpoints{f.URL + "/slack", f.URL + "/atlassian", f.URL + "/bitbucket", f.URL + "/github"})
		close(finished)
	}()
	cfg, _ := json.Marshal(f.config(t.TempDir()))
	go io.WriteString(stdin, `{"id":1,"method":"configure","params":`+string(cfg)+"}\n"+`{"id":2,"method":"nope"}`+"\n")
	lines := bufio.NewScanner(stdout)
	lines.Buffer(nil, 1<<20)
	seen := map[string]bool{}
	for lines.Scan() && !(seen["1"] && seen["2"] && seen["new-items"]) {
		var r response
		json.Unmarshal(lines.Bytes(), &r)
		if r.ID > 0 {
			seen[itoa(int(r.ID))] = true
		}
		seen[r.Event] = true
		if seen["1"] && seen["2"] && seen["new-items"] {
			break
		}
	}
	go io.Copy(io.Discard, stdout)
	stdin.Close()
	select {
	case <-finished:
	case <-time.After(5 * time.Second):
		t.Fatal("did not stop when the window went away")
	}
}

func TestRefreshTickets(t *testing.T) {
	f := newFake(t)
	a, events := f.app(t)
	if err := a.refreshTickets(context.Background()); err != nil {
		t.Fatal(err)
	}
	s := a.state()
	if len(s.Tickets) != 3 || s.TicketsAt.IsZero() || !slices.Contains(*events, "state") {
		t.Fatalf("%d tickets at %v", len(s.Tickets), s.TicketsAt)
	}
	f.mu.Lock()
	f.down["rest"] = true
	f.mu.Unlock()
	if a.refreshTickets(context.Background()) == nil {
		t.Error("a failed refresh must say so")
	}
	if after := a.state(); len(after.Tickets) != 3 || !after.TicketsAt.Equal(s.TicketsAt) {
		t.Error("a failed refresh must keep the old tickets")
	}
}
