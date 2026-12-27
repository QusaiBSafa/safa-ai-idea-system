package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// fake stands in for Slack, Jira, Bitbucket and GitHub.
type fake struct {
	*httptest.Server
	mu    sync.Mutex
	posts map[string]map[string]any
	down  map[string]bool
	// File uploads: the token header, the file name and its text.
	uploads map[string]string
	routes  map[string]string
	count   map[string]int // successful posts by path
	fail    func(path string, body map[string]any) bool
	onGet   func(path string)
	status  map[string]int // answer a path with this error
}

func iso(ago time.Duration) string {
	return time.Now().Add(-ago).UTC().Format("2006-01-02T15:04:05.000-0700")
}
func rfc(ago time.Duration) string { return time.Now().Add(-ago).UTC().Format(time.RFC3339) }
func ts(ago time.Duration) string  { return fmt.Sprintf("%d.000100", time.Now().Add(-ago).Unix()) }

func newFake(t *testing.T) *fake {
	f := &fake{posts: map[string]map[string]any{}, down: map[string]bool{}, uploads: map[string]string{}, count: map[string]int{}}
	para := func(parts ...string) string {
		return `{"type":"doc","content":[{"type":"paragraph","content":[` + strings.Join(parts, ",") + `]}]}`
	}
	text := func(s string) string { return fmt.Sprintf(`{"type":"text","text":%q}`, s) }
	askedTS, threadTS := ts(3*time.Hour), ts(20*time.Hour)
	routes := map[string]string{
		"/slack/auth.test":  `{"ok":true,"user":"qusai","user_id":"UME","team":"Acme"}`,
		"/slack/users.info": `{"ok":true,"user":{"real_name":"Lena Fischer"}}`,
		"/slack/search.messages": `{"ok":true,"messages":{"matches":[
			{"type":"message","user":"U1","username":"lena","ts":"` + askedTS + `","text":"<@UME> should PAY-482 retry for 24 or 72 hours?","permalink":"https://acme.slack.com/archives/C1/p1?thread_ts=` + threadTS + `","channel":{"id":"C1","name":"payments"}},
			{"type":"message","user":"U1","username":"lena","ts":"` + ts(5*time.Hour) + `","text":"<@UME> thanks","permalink":"https://acme.slack.com/archives/C2/p2","channel":{"id":"C2","name":"answered"}}]}}`,
		"/slack/conversations.replies?C1": `{"ok":true,"messages":[{"user":"U2","ts":"` + threadTS + `","text":"Two merchants lost updates &amp; complained."},{"user":"U1","ts":"` + askedTS + `","text":"<@UME> should PAY-482 retry for 24 or 72 hours?"}]}`,
		"/slack/conversations.replies?C2": `{"ok":true,"messages":[{"user":"U1","ts":"` + ts(5*time.Hour) + `","text":"<@UME> thanks"},{"user":"UME","ts":"` + ts(4*time.Hour) + `","text":"You are welcome"}]}`,
		"/slack/users.conversations":      `{"ok":true,"channels":[{"id":"D1","user":"U3","is_im":true,"updated":2},{"id":"D2","user":"U4","is_im":true,"updated":1}]}`,
		"/slack/conversations.history?D1": `{"ok":true,"messages":[{"user":"U3","ts":"` + ts(time.Hour) + `","text":"Are you free to pair?"},{"user":"UME","ts":"` + ts(9*time.Hour) + `","text":"Hi"}]}`,
		"/slack/conversations.history?D2": `{"ok":true,"messages":[{"user":"UME","ts":"` + ts(time.Hour) + `","text":"Done"}]}`,

		"/rest/api/3/myself": `{"accountId":"me","displayName":"Qusai"}`,
		"/rest/api/3/search/jql": `{"issues":[
			{"key":"PAY-482","fields":{"summary":"Retry failed webhooks for longer","updated":"` + iso(time.Hour) + `","status":{"name":"In Progress","statusCategory":{"key":"indeterminate"}}}},
			{"key":"PAY-471","fields":{"summary":"Add refunds to the finance export","updated":"` + iso(2*time.Hour) + `","status":{"name":"To Do","statusCategory":{"key":"new"}}}}],"nextPageToken":"p2"}`,
		"/rest/api/3/search/jql?p2":             `{"issues":[{"key":"PAY-100","fields":{"summary":"Old ticket","updated":"2020-01-01T00:00:00.000+0000","status":{"name":"To Do","statusCategory":{"key":"new"}}}}]}`,
		"/rest/api/3/issue/PAY-482/comment":     `{"comments":[{"id":"2","author":{"accountId":"me","displayName":"Qusai"},"created":"` + iso(time.Hour) + `","body":` + para(text("Yes.")) + `},{"id":"1","author":{"accountId":"o","displayName":"Omar"},"created":"` + iso(2*time.Hour) + `","body":` + para(text("Is this ready?")) + `}]}`,
		"/rest/api/3/issue/PAY-471/comment":     `{"comments":[{"id":"9","author":{"accountId":"o","displayName":"Omar Haddad"},"created":"` + iso(24*time.Hour) + `","body":` + para(`{"type":"mention","attrs":{"id":"me","text":"@Qusai"}}`, text(" finance has a new template. Does the export need the tax column?")) + `}]}`,
		"/rest/api/3/issue/PAY-482":             `{"key":"PAY-482","fields":{"summary":"Retry failed webhooks for longer","updated":"` + iso(time.Hour) + `","status":{"name":"In Progress","statusCategory":{"key":"indeterminate"}},"description":{"type":"doc","content":[{"type":"paragraph","content":[` + text("Webhooks stop retrying after 24 hours.") + `]},{"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[` + text("Retry for 72 hours") + `]}]},{"type":"listItem","content":[{"type":"paragraph","content":[` + text("Show each try") + `]}]}]}]}}}`,
		"/rest/api/3/issue/PAY-482/transitions": `{"transitions":[{"id":"31","name":"Done"}]}`,

		"/github/search/issues":        `{"items":[]}`,
		"/bitbucket/user/workspaces":   `{"values":[{"workspace":{"slug":"acme"}}]}`,
		"/bitbucket/repositories/acme": `{"values":[{"full_name":"acme/payments-api","updated_on":"` + rfc(time.Hour) + `"}]}`,
		"/bitbucket/user":              `{"uuid":"{me}","display_name":"Qusai"}`,
		"/bitbucket/repositories/acme/payments-api/pullrequests?OPEN": `{"values":[
			{"id":327,"title":"PAY-482 Retry webhooks for 72 hours","state":"OPEN","author":{"uuid":"{me}","display_name":"Qusai"},"updated_on":"` + rfc(time.Hour) + `","source":{"branch":{"name":"feature/PAY-482-retry"}},"destination":{"branch":{"name":"main"}},"links":{"html":{"href":"https://bitbucket.org/acme/payments-api/pull-requests/327"}},"participants":[{"role":"REVIEWER","approved":true,"user":{"uuid":"{l}","display_name":"Lena"}},{"role":"REVIEWER","approved":false,"user":{"uuid":"{o}","display_name":"Omar"}}]},
			{"id":318,"title":"Cache currency rates","state":"OPEN","author":{"uuid":"{t}","display_name":"Tomás Vega"},"updated_on":"` + rfc(5*time.Hour) + `","source":{"branch":{"name":"cache"},"commit":{"hash":"c318"}},"destination":{"branch":{"name":"main"}},"links":{"html":{"href":"https://bitbucket.org/acme/payments-api/pull-requests/318"}},"participants":[{"role":"REVIEWER","approved":false,"user":{"uuid":"{me}","display_name":"Qusai"}}]},
			{"id":300,"title":"Not related to me","state":"OPEN","author":{"uuid":"{t}"},"updated_on":"` + rfc(5*time.Hour) + `","participants":[]}]}`,
		"/bitbucket/repositories/acme/payments-api/pullrequests?MERGED":       `{"values":[{"id":309,"title":"PAY-433 Rename","state":"MERGED","author":{"uuid":"{me}","display_name":"Qusai"},"updated_on":"` + rfc(2*time.Hour) + `","participants":[]}]}`,
		"/bitbucket/repositories/acme/payments-api/pullrequests/327/statuses": `{"values":[{"state":"SUCCESSFUL"},{"state":"FAILED"}]}`,
		"/bitbucket/repositories/acme/payments-api/pullrequests/327/comments": `{"values":[{"id":1,"user":{"uuid":"{o}","display_name":"Omar"},"created_on":"` + rfc(3*time.Hour) + `","content":{"raw":"Please add a limit."},"inline":{"path":"retry/schedule.go"}},{"id":2,"user":{"uuid":"{o}","display_name":"Omar"},"created_on":"` + rfc(4*time.Hour) + `","content":{"raw":"Old and resolved?"},"resolution":{}}]}`,
		"/bitbucket/repositories/acme/payments-api/pullrequests/327/diffstat": `{"values":[{"status":"modified"},{"status":"merge conflict"}]}`,
		"/bitbucket/repositories/acme/payments-api/pullrequests/318/statuses": `{"values":[{"state":"SUCCESSFUL"}]}`,
		"/bitbucket/repositories/acme/payments-api/pullrequests/318/comments": `{"values":[]}`,
		"/bitbucket/repositories/acme/payments-api/pullrequests/318/diffstat": `{"values":[]}`,

		"/github/user":                                  `{"login":"qusai"}`,
		"/github/repos/acme/web/pulls?open":             `[{"number":7,"title":"PAY-471 Export","state":"open","html_url":"https://github.com/acme/web/pull/7","user":{"login":"qusai"},"updated_at":"` + rfc(time.Hour) + `","head":{"ref":"pay-471","sha":"abc"},"base":{"ref":"main"},"requested_reviewers":[{"login":"lena"}]}]`,
		"/github/repos/acme/web/pulls?closed":           `[{"number":5,"title":"Closed, not merged","state":"closed","user":{"login":"qusai"},"updated_at":"` + rfc(time.Hour) + `"}]`,
		"/github/repos/acme/web/pulls/7":                `{"number":7,"mergeable":true,"head":{"sha":"abc"},"requested_reviewers":[{"login":"lena"}]}`,
		"/github/repos/acme/web/commits/abc/check-runs": `{"check_runs":[{"status":"completed","conclusion":"success"},{"status":"in_progress"}]}`,
		"/github/repos/acme/web/commits/abc/status":     `{"statuses":[]}`,
		"/github/repos/acme/web/pulls/7/reviews":        `[{"id":1,"user":{"login":"omar"},"state":"CHANGES_REQUESTED","body":"","submitted_at":"` + rfc(3*time.Hour) + `"},{"id":2,"user":{"login":"omar"},"state":"APPROVED","body":"","submitted_at":"` + rfc(2*time.Hour) + `"}]`,
		"/github/repos/acme/web/pulls/7/comments":       `[]`,
		"/github/repos/acme/web/issues/7/comments":      `[{"id":3,"user":{"login":"qusai"},"body":"Ready","created_at":"` + rfc(time.Hour) + `"}]`,
	}
	const diff = "diff --git a/rates/cache.go b/rates/cache.go\n--- a/rates/cache.go\n+++ b/rates/cache.go\n@@ -40,1 +40,2 @@\n a\n+b\n"
	routes["/bitbucket/repositories/acme/payments-api/pullrequests/318"] = `{"id":318,"source":{"commit":{"hash":"c318"}}}`
	routes["/bitbucket/repositories/acme/payments-api/pullrequests/318/diff"] = diff
	f.routes = routes
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		service := strings.Split(r.URL.Path, "/")[1]
		if f.down[service] {
			http.Error(w, "down", 500)
			return
		}
		if r.URL.Path == "/_edge/tenant_info" {
			if r.Header.Get("Authorization") != "" {
				t.Error("the token was sent when asking for the cloud id")
			}
			io.WriteString(w, `{"cloudId":"cloud-1"}`)
			return
		}
		user, pass, isBasic := r.BasicAuth()
		// Like Atlassian, take tokens with scopes on the gateway only.
		if path, ok := strings.CutPrefix(r.URL.Path, "/atlassian/ex/jira/cloud-1"); ok {
			switch {
			case user == "me@acme.test" && pass == "scoped":
				r.URL.Path, service, pass = path, "rest", "tok-rest"
			case pass == "few-scopes":
				http.Error(w, `{"code":401,"message":"Unauthorized; scope does not match"}`, 401)
				return
			}
		}
		okAuth := r.Header.Get("Authorization") == "Bearer tok-"+service || (isBasic && user == "me@acme.test" && pass == "tok-"+service)
		if !okAuth {
			http.Error(w, "no", 401)
			return
		}
		if r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/attachments") {
			file, head, err := r.FormFile("file")
			if err != nil {
				http.Error(w, "no file", 400)
				return
			}
			text, _ := io.ReadAll(file)
			f.uploads[r.URL.Path] = r.Header.Get("X-Atlassian-Token") + " " + head.Filename + " " + string(text)
			io.WriteString(w, `[]`)
			return
		}
		if r.Method == "POST" {
			var body map[string]any
			raw, _ := io.ReadAll(r.Body)
			json.Unmarshal(raw, &body)
			if f.fail != nil && f.fail(r.URL.Path, body) {
				http.Error(w, "no", 500)
				return
			}
			f.posts[r.URL.Path] = body
			f.count[r.URL.Path]++
			switch {
			case strings.HasSuffix(r.URL.Path, "/pullrequests"):
				io.WriteString(w, `{"links":{"html":{"href":"https://bitbucket.org/acme/payments-api/pull-requests/400"}}}`)
			default:
				io.WriteString(w, `{"ok":true}`)
			}
			return
		}
		if code := f.status[r.URL.Path]; code != 0 {
			http.Error(w, "no", code)
			return
		}
		if f.onGet != nil {
			f.onGet(r.URL.Path)
		}
		if strings.Contains(r.Header.Get("Accept"), "diff") {
			io.WriteString(w, diff)
			return
		}
		q := r.URL.Query()
		for _, k := range []string{q.Get("channel"), q.Get("state"), q.Get("nextPageToken"), q.Get("q")} {
			if body, ok := routes[r.URL.Path+"?"+k]; ok && k != "" {
				io.WriteString(w, body)
				return
			}
		}
		if body, ok := routes[r.URL.Path]; ok {
			io.WriteString(w, body)
			return
		}
		t.Logf("fake: no route for %s", r.URL)
		http.NotFound(w, r)
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fake) app(t *testing.T) (*App, *[]string) {
	events := &[]string{}
	var mu sync.Mutex
	a := newApp(func(e string, _ any) { mu.Lock(); *events = append(*events, e); mu.Unlock() })
	a.endpoints = Endpoints{f.URL + "/slack", f.URL + "/atlassian", f.URL + "/bitbucket", f.URL + "/github"}
	a.configure(f.config(t.TempDir()))
	return a, events
}

func (f *fake) config(dir string) Config {
	return Config{
		DataDir: dir,
		Settings: Settings{
			AI: "claude", AIAuth: "plan", Schedule: "hourly",
			Jira: Site{f.URL, "me@acme.test"}, Bitbucket: Site{Email: "me@acme.test"},
			Repos: []Repo{{Path: os.TempDir(), Name: "payments-api", Base: "main", Remote: "git@bitbucket.org:acme/payments-api.git"}, {Path: "/web", Name: "web", Base: "main", Remote: "https://github.com/acme/web"}},
		},
		Secrets: Secrets{Slack: "tok-slack", Jira: "tok-rest", Bitbucket: "tok-bitbucket", GitHub: "tok-github"},
	}
}
