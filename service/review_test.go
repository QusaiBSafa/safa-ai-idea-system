package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const sample = `diff --git a/rates/cache.go b/rates/cache.go
--- a/rates/cache.go
+++ b/rates/cache.go
@@ -40,3 +40,4 @@ func get() {
 	a
-	b
+++ counter
+	c
 	d
diff --git a/gone b/gone
--- a/gone
+++ /dev/null
@@ -1 +0,0 @@
-x
`

func TestCommentableLines(t *testing.T) {
	lines := commentable(sample)["rates/cache.go"]
	for _, n := range []int{40, 41, 42, 43} {
		if !lines[n] {
			t.Errorf("line %d is in the diff", n)
		}
	}
	if len(lines) != 4 {
		t.Error(lines)
	}
}

func TestParseReview(t *testing.T) {
	r, err := parseReview("```json\n" + `{"summary":"s","decision":"delete","findings":[{"severity":"tiny","path":"a","line":-3,"comment":"c","posted":true}]}` + "\n```")
	if err != nil || r.Decision != "comment" || r.Findings[0].Severity != "serious" || r.Findings[0].Line != 0 || r.Findings[0].Posted {
		t.Fatal(r, err)
	}
	for _, bad := range []string{"no", `{"findings":[]}`, `{"summary":"s"}`, `{"summary":"s","findings":[{"comment":""}]}`} {
		if _, err := parseReview(bad); err == nil {
			t.Error("accepted: " + bad)
		}
	}
}

// reviewSetup gives an app with a real local repository and a stand-in AI.
func reviewSetup(t *testing.T, answer string) (*fake, *App, string) {
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in program is a shell script")
	}
	f := newFake(t)
	root := t.TempDir()
	repo := filepath.Join(root, "pay")
	os.MkdirAll(repo, 0o700)
	for _, args := range [][]string{{"init", "-q", "-b", "main"}, {"config", "user.name", "T"}, {"config", "user.email", "t@example.test"}, {"config", "commit.gpgsign", "false"}} {
		if err := runGit(context.Background(), repo, args...); err != nil {
			t.Fatal(err)
		}
	}
	os.WriteFile(filepath.Join(repo, "cache.go"), []byte("package rates\n"), 0o600)
	runGit(context.Background(), repo, "add", ".")
	runGit(context.Background(), repo, "commit", "-q", "-m", "First")
	os.WriteFile(filepath.Join(repo, ".env"), []byte("SECRET=1\n"), 0o600)

	bin, seen := filepath.Join(root, "claude"), filepath.Join(root, "seen")
	os.WriteFile(filepath.Join(root, "answer"), []byte(answer), 0o600)
	os.WriteFile(bin, []byte("#!/bin/sh\n{ pwd; echo \"$@\"; ls -A; cat; } > "+seen+"\ncat "+filepath.Join(root, "answer")+"\n"), 0o755)

	a, _ := f.app(t)
	cfg := a.config()
	cfg.Tools = map[string]string{"claude": bin}
	cfg.Settings.Repos[0].Path = repo
	a.configure(cfg)
	a.sync(context.Background())
	return f, a, seen
}

const answer = `{"summary":"Caches the rates.","decision":"approve","findings":[{"severity":"serious","path":"rates/cache.go","line":41,"comment":"Keep the last rate."},{"severity":"small","path":"rates/cache.go","line":900,"comment":"Add a test."}]}`

const bbID, ghID = "bitbucket:acme/payments-api#318", "github:acme/web#7"

func review(t *testing.T, a *App, id string) *Review {
	p, err := a.startReview(id, ReviewOptions{Show: "comments"}.checked(), false)
	if err != nil {
		t.Fatal(err)
	}
	a.runReview(context.Background(), p, ReviewOptions{}.checked())
	return a.state().Reviews[id]
}

func TestReviewAndPostOnBitbucket(t *testing.T) {
	f, a, seen := reviewSetup(t, answer)
	ctx := context.Background()
	r := review(t, a, bbID)
	if r == nil || r.Status != "ready" || len(r.Findings) != 2 || r.Head != "c318" {
		t.Fatalf("%+v", r)
	}
	raw, _ := os.ReadFile(seen)
	text := string(raw)
	for _, want := range []string{"safa-review-", "--tools Read,Grep,Glob", "--setting-sources user", "--model sonnet --effort medium", "cache.go", "+++ b/rates/cache.go"} {
		if !strings.Contains(text, want) {
			t.Errorf("the AI was not given %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, ".env") {
		t.Error("a local secret is in the review folder")
	}
	if left, _ := os.ReadDir(filepath.Join(a.config().DataDir, "reviews")); len(left) != 0 {
		t.Error("the review folder was not removed")
	}
	if len(f.posts) != 0 {
		t.Fatal("a review must not post by itself", f.posts)
	}

	// The second comment fails. The first is not posted again.
	const comments = "/bitbucket/repositories/acme/payments-api/pullrequests/318/comments"
	f.fail = func(path string, body map[string]any) bool {
		return path == comments && body["inline"] == nil
	}
	if a.post(ctx, bbID, []int{0, 1}) == nil {
		t.Fatal("the failure was not told")
	}
	if r := a.state().Reviews[bbID]; !r.Findings[0].Posted || r.Findings[1].Posted {
		t.Fatalf("%+v", r.Findings)
	}
	f.fail = nil
	f.count = map[string]int{}
	if err := a.post(ctx, bbID, []int{0, 1}); err != nil || f.count[comments] != 1 {
		t.Fatal(err, f.count)
	}
	if raw := quote(f.posts[comments]["content"].(map[string]any)["raw"].(string)); !strings.Contains(raw, "rates/cache.go, line 900: Add a test.") {
		t.Error("a line outside the diff is named in the text:", raw)
	}
	for _, v := range []string{"approve", "request_changes"} {
		if err := a.verdict(ctx, bbID, v); err != nil {
			t.Fatal(err)
		}
	}
	for _, end := range []string{"/approve", "/request-changes"} {
		if _, ok := f.posts["/bitbucket/repositories/acme/payments-api/pullrequests/318"+end]; !ok {
			t.Error("not posted:", end)
		}
	}
}

func TestReviewAndPostOnGitHub(t *testing.T) {
	f, a, _ := reviewSetup(t, answer)
	ctx := context.Background()
	// Only its own repository can be reviewed.
	if r := review(t, a, ghID); r.Status != "failed" {
		t.Fatalf("%+v", r)
	}
	cfg := a.config()
	cfg.Settings.Repos[1].Path = cfg.Settings.Repos[0].Path
	a.configure(cfg)
	if r := review(t, a, ghID); r.Status != "ready" {
		t.Fatalf("%+v", r)
	}
	if err := a.post(ctx, ghID, []int{0, 1}); err != nil {
		t.Fatal(err)
	}
	post := f.posts["/github/repos/acme/web/pulls/7/reviews"]
	inline := post["comments"].([]any)
	if post["event"] != "COMMENT" || post["commit_id"] != "abc" || len(inline) != 1 || !strings.Contains(post["body"].(string), "line 900: Add a test.") {
		t.Fatalf("%v", post)
	}
	if a.post(ctx, ghID, []int{0}) == nil {
		t.Error("a comment was posted twice")
	}
	f.routes["/github/repos/acme/web/pulls/7"] = `{"number":7,"head":{"sha":"new"}}`
	if err := a.verdict(ctx, ghID, "approve"); err == nil || !strings.Contains(err.Error(), "changed after this review") {
		t.Error("a changed pull request was approved:", err)
	}
	if err := a.clearReview(ghID); err != nil || a.state().Reviews[ghID] != nil {
		t.Error(err)
	}
}

func TestABrokenReviewIsReported(t *testing.T) {
	_, a, _ := reviewSetup(t, "I could not do that.")
	if r := review(t, a, bbID); r.Status != "failed" || !strings.Contains(r.Error, "not a review") {
		t.Fatalf("%+v", r)
	}
	if left, _ := os.ReadDir(filepath.Join(a.config().DataDir, "reviews")); len(left) != 0 {
		t.Error("the folder is left after a failure")
	}
	a.update(bbID, func(r *Review) { r.Status = "busy" })
	again := newApp(func(string, any) {})
	again.configure(a.cfg)
	if r := again.state().Reviews[bbID]; r.Status != "failed" {
		t.Error("a review that was cut off stays busy")
	}
}
