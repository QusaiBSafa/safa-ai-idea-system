package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// taskApp has a clock that the test moves, and runs everything in its turn.
func taskApp(t *testing.T, script string) (*App, *time.Time, *[]string, string) {
	t.Helper()
	root := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(root, "claude-config"))
	now := time.Date(2027, 1, 14, 11, 0, 0, 0, time.Local) // a Thursday
	events := []string{}
	a := newApp(func(event string, data any) {
		if m, ok := data.(map[string]string); ok {
			events = append(events, m["title"]+": "+m["body"])
		}
	})
	a.now = func() time.Time { return now }
	var background sync.WaitGroup // it may write in the folder, so wait before that is removed
	a.spawn = func(run func()) { background.Add(1); go func() { defer background.Done(); run() }() }
	t.Cleanup(background.Wait)
	cfg := Config{DataDir: filepath.Join(root, "data"), Settings: Settings{AI: "claude", AIAuth: "plan"}, Tools: map[string]string{}}
	if script != "" {
		if runtime.GOOS == "windows" {
			t.Skip("needs a shell script")
		}
		bin := filepath.Join(root, "claude")
		if err := os.WriteFile(bin, []byte("#!/bin/sh\necho \"$@\" >> "+root+"/args\ncat > "+root+"/asked\n"+script), 0o755); err != nil {
			t.Fatal(err)
		}
		cfg.Tools["claude"] = bin
	}
	a.configure(cfg)
	return a, &now, &events, root
}

func only(t *testing.T, a *App) Task {
	t.Helper()
	list := a.state().Tasks
	if len(list) != 1 {
		t.Fatalf("%d tasks", len(list))
	}
	return list[0]
}

func TestNextTime(t *testing.T) {
	at := func(d, h int) time.Time { return time.Date(2027, 1, d, h, 0, 0, 0, time.Local) }
	for _, c := range []struct {
		at     time.Time
		repeat string
		now    time.Time
		want   time.Time
	}{
		{at(14, 9), "day", at(14, 9), at(15, 9)},
		{at(15, 9), "weekday", at(15, 9), at(18, 9)}, // Friday to Monday
		{at(7, 12), "week", at(14, 12), at(21, 12)},
		{at(1, 9), "day", at(20, 10), at(21, 9)},
		{at(4, 9), "week", at(28, 10), time.Date(2027, 2, 1, 9, 0, 0, 0, time.Local)},
	} {
		if got := nextTime(c.at, c.repeat, c.now); !got.Equal(c.want) {
			t.Errorf("%v %s: got %v, want %v", c.at, c.repeat, got.Local(), c.want)
		}
	}
	if !nextTime(at(1, 9), "never", at(2, 9)).IsZero() {
		t.Error("a task that does not repeat has no next time")
	}
}

func TestReminders(t *testing.T) {
	a, now, events, _ := taskApp(t, "")
	if _, err := a.saveTask(Task{Title: " "}); err == nil {
		t.Error("a task needs a title")
	}
	id, err := a.saveTask(Task{Title: "Ask Omar", Kind: "task", At: now.Add(15 * time.Minute), Repeat: "never"})
	if err != nil {
		t.Fatal(err)
	}
	a.checkTasks(context.Background())
	if len(*events) != 0 {
		t.Errorf("too early: %v", *events)
	}
	due := now.Add(15 * time.Minute)
	*now = now.Add(2 * time.Hour) // Safa was closed, so it comes late
	a.checkTasks(context.Background())
	a.checkTasks(context.Background())
	if got := only(t, a); !got.Due.Equal(due) || !got.At.IsZero() || len(*events) != 1 || (*events)[0] != "Reminder: Ask Omar" {
		t.Errorf("%+v %v", got, *events)
	}
	a.snoozeTask(id, now.Add(time.Hour))
	if !only(t, a).Due.IsZero() {
		t.Error("it is still due")
	}
	*now = now.Add(time.Hour)
	a.checkTasks(context.Background())
	if only(t, a).Due.IsZero() {
		t.Error("it did not come back")
	}
	a.finishTask(id, true)
	if got := only(t, a); !got.Done || !got.Due.IsZero() {
		t.Errorf("%+v", got)
	}

	// One that repeats is answered, and comes again.
	in := only(t, a)
	in.At, in.Repeat = now.Add(time.Minute), "day"
	a.saveTask(in)
	*now = now.Add(time.Minute)
	a.checkTasks(context.Background())
	a.finishTask(id, true)
	if got := only(t, a); got.Done || !got.Due.IsZero() || !got.At.Equal(now.AddDate(0, 0, 1)) {
		t.Errorf("%+v", got)
	}

	// The tasks are there after a restart.
	b := newApp(func(string, any) {})
	b.now = a.now
	b.configure(a.config())
	if got := only(t, b); got.Title != "Ask Omar" || got.Repeat != "day" {
		t.Errorf("%+v", got)
	}
	a.deleteTask(id)
	if len(a.state().Tasks) != 0 || a.finishTask(id, true) == nil {
		t.Error("it was not deleted")
	}
}

func TestUnreadableTasksAreKept(t *testing.T) {
	a, _, _, root := taskApp(t, "")
	file := filepath.Join(root, "data", "tasks.json")
	os.MkdirAll(filepath.Dir(file), 0o700)
	os.WriteFile(file, []byte("[{broken"), 0o600)
	b := newApp(func(string, any) {})
	b.configure(a.config())
	b.saveTask(Task{Title: "New"})
	if raw, _ := os.ReadFile(file + ".unreadable"); string(raw) != "[{broken" {
		t.Errorf("%q", raw)
	}
}

const resultLine = `echo '{"type":"result","is_error":false,"session_id":"%s","result":"%s","modelUsage":{"m":{"inputTokens":10,"outputTokens":5,"cacheReadInputTokens":100,"cacheCreationInputTokens":20}}}'`

func says(session, text string) string {
	return strings.Replace(strings.Replace(resultLine, "%s", session, 1), "%s", strings.ReplaceAll(text, `"`, `\"`), 1) + "\n"
}

func TestScheduledTask(t *testing.T) {
	a, now, events, root := taskApp(t, `echo '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","unifiedWindows":{"five_hour":{"utilization":0.46,"resetsAt":1800000000},"seven_day":{"utilization":0.63,"resetsAt":1800500000}}}}'
`+says("s1", `{"state":"done","headline":"2 new errors","findings":[{"title":"Rate is empty","detail":"14 times."}]}`))
	id, err := a.saveTask(Task{Title: "Check errors", Act: "claude", At: now.Add(time.Minute), Repeat: "weekday", Wait: true, May: "edit"})
	if err != nil {
		t.Fatal(err)
	}
	*now = now.Add(time.Minute)
	a.checkTasks(context.Background())
	a.working.Wait()
	got := only(t, a)
	if len(got.Runs) != 1 || got.May != "read" {
		t.Fatalf("%+v", got)
	}
	if r := got.Runs[0]; r.Status != "ready" || r.Head != "2 new errors" || len(r.Items) != 1 || r.Tokens != 135 || r.Session != "s1" || r.Path != filepath.Join(root, "data", "tasks") {
		t.Errorf("%+v", r)
	}
	if len(*events) != 1 || (*events)[0] != "Claude finished a task: Check errors" {
		t.Errorf("%v", *events)
	}
	args, _ := os.ReadFile(filepath.Join(root, "args"))
	if !strings.Contains(string(args), "--setting-sources= --tools Read,Grep,Glob,Bash --permission-mode dontAsk --session-id ") {
		t.Errorf("args: %s", args)
	}
	if acc := a.account("claude"); len(acc.Limits) != 2 || acc.Limits[0].Used != 46 || acc.Limits[1].Name != weekly {
		t.Errorf("%+v", acc)
	}

	// Over 80%, a careful task waits for the reset, and another one does not.
	reset := now.Add(3 * time.Hour).UTC()
	a.usage.heard("claude", "", []Limit{{fiveHours, 85, reset}, {weekly, 10, reset.Add(time.Hour)}}, now.Add(time.Second))
	*now = now.Add(24 * time.Hour)
	reset = now.Add(3 * time.Hour).UTC()
	a.usage.heard("claude", "", []Limit{{fiveHours, 85, reset}, {weekly, 10, reset.Add(time.Hour)}}, *now)
	a.checkTasks(context.Background())
	if got := only(t, a); got.Pending.IsZero() || !got.Until.Equal(reset) || got.Limit != fiveHours || got.Used != 85 || len(got.Runs) != 1 {
		t.Errorf("%+v", got)
	}
	*now = reset.Add(time.Second)
	a.checkTasks(context.Background())
	a.working.Wait()
	if got := only(t, a); !got.Pending.IsZero() || len(got.Runs) != 2 {
		t.Errorf("%+v", got)
	}
	if asked, _ := os.ReadFile(filepath.Join(root, "asked")); !strings.Contains(string(asked), "Your result was: 2 new errors") {
		t.Errorf("the last result is missing: %s", asked)
	}
	a.readTask(id)
	if got := only(t, a); !got.Runs[0].Seen || got.Done {
		t.Errorf("%+v", got)
	}
	if u := a.readUsage(context.Background()); u.Today != 135 || len(u.Groups) != 1 || u.Groups[0].Unit != "run" {
		t.Errorf("%+v", u)
	}
}

func TestTaskWaitsForTheLimit(t *testing.T) {
	a, now, events, _ := taskApp(t, "")
	reset := now.Add(2 * time.Hour)
	bin := filepath.Join(t.TempDir(), "claude")
	if runtime.GOOS == "windows" {
		t.Skip("needs a shell script")
	}
	os.WriteFile(bin, []byte("#!/bin/sh\n"+`echo '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour","resetsAt":`+itoa(int(reset.Unix()))+`}}'
echo '{"type":"result","is_error":true,"result":"You have hit your limit"}'
exit 1`), 0o755)
	cfg := a.config()
	cfg.Tools = map[string]string{"claude": bin}
	a.configure(cfg)
	a.saveTask(Task{Title: "Check errors", Act: "claude", At: *now})
	a.checkTasks(context.Background())
	a.working.Wait()
	a.checkTasks(context.Background())
	if got := only(t, a); got.Pending.IsZero() || !got.Until.Equal(reset) || len(got.Runs) != 0 || got.Done {
		t.Errorf("%+v", got)
	}
	if len(*events) != 0 {
		t.Errorf("%v", *events)
	}
}

func TestTaskQuestionInAWorktree(t *testing.T) {
	a, now, _, root := taskApp(t, `case "$*" in
*--resume*) git push origin HEAD:refs/heads/leak; touch new && git add new && git -c user.name=a -c user.email=a@b.c commit -qm "Move to Node 22"
`+says("s1", `{"state":"done","headline":"Updated 8 packages","findings":[]}`)+`;;
*) `+says("s1", `Sure. {"state":"question","question":"Also move to Node 22?","why":"One package needs it.","options":["Yes","No"]}`)+`;;
esac`)
	git := func(dir string, args ...string) string {
		out, err := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=a", "-c", "user.email=a@b.c"}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %s", args, out)
		}
		return strings.TrimSpace(string(out))
	}
	server, repo := filepath.Join(root, "server.git"), filepath.Join(root, "deploy-tools")
	git(root, "init", "-q", "--bare", server)
	git(root, "init", "-q", "-b", "main", repo)
	git(repo, "commit", "-q", "--allow-empty", "-m", "First")
	git(repo, "remote", "add", "origin", server)
	git(repo, "push", "-q", "origin", "main")
	cfg := a.config()
	cfg.Settings.Repos = []Repo{{Path: repo, Name: "deploy-tools", Base: "main"}}
	a.configure(cfg)
	id, _ := a.saveTask(Task{Title: "Update old packages!", Act: "claude", At: *now, Folder: repo, May: "edit"})
	a.checkTasks(context.Background())
	a.working.Wait()
	r := only(t, a).Runs[0]
	if r.Status != "question" || r.Question.Text != "Also move to Node 22?" || len(r.Question.Options) != 2 || !strings.HasPrefix(r.Branch, "task/update-old-packages-") {
		t.Fatalf("%+v", r)
	}
	if err := a.answerTask(id, "Yes"); err != nil {
		t.Fatal(err)
	}
	a.working.Wait()
	r = only(t, a).Runs[0]
	if r.Status != "ready" || r.Head != "Updated 8 packages" || len(r.Talk) != 1 || r.Talk[0].Answer != "Yes" {
		t.Errorf("%+v", r)
	}
	if got := git(repo, "log", "-1", "--format=%s", r.Branch); got != "Move to Node 22" {
		t.Errorf("the commit is missing: %s", got)
	}
	if got := git(server, "branch"); strings.Contains(got, "leak") {
		t.Errorf("a task pushed: %s", got)
	}
	if a.answerTask(id, "Yes") == nil {
		t.Error("the question was answered already")
	}
	a.readTask(id)
	if !only(t, a).Done {
		t.Error("a task that does not repeat is done when its result is read")
	}
}

func TestEmptyTaskWorktreeIsRemoved(t *testing.T) {
	a, now, _, root := taskApp(t, says("s1", "Nothing was old."))
	repo := filepath.Join(root, "api")
	for _, args := range [][]string{{"init", "-q", "-b", "main", repo}, {"-C", repo, "-c", "user.name=a", "-c", "user.email=a@b.c", "commit", "-q", "--allow-empty", "-m", "First"}} {
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("%s", out)
		}
	}
	cfg := a.config()
	cfg.Settings.Repos = []Repo{{Path: repo, Base: "main"}}
	a.configure(cfg)
	a.saveTask(Task{Title: "Update", Act: "claude", At: *now, Folder: repo, May: "edit"})
	a.checkTasks(context.Background())
	a.working.Wait()
	r := only(t, a).Runs[0]
	left, _ := os.ReadDir(filepath.Join(root, "api-worktrees"))
	if r.Status != "ready" || r.Head != "Finished" || r.Items[0].Detail != "Nothing was old." || r.Branch != "" || r.Session != "" || len(left) != 0 {
		t.Errorf("%+v, %d worktrees left", r, len(left))
	}
}
