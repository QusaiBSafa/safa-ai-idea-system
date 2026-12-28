package main

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func put(t *testing.T, file, text string) {
	t.Helper()
	os.MkdirAll(filepath.Dir(file), 0o700)
	if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func message(id string, at time.Time, in, write, read, out int) string {
	return fmt.Sprintf(`{"type":"assistant","timestamp":%q,"message":{"id":%q,"usage":{"input_tokens":%d,"cache_creation_input_tokens":%d,"cache_read_input_tokens":%d,"output_tokens":%d}}}`+"\n", at.UTC().Format(time.RFC3339Nano), id, in, write, read, out)
}

func TestSessionTokens(t *testing.T) {
	a, now, _, root := taskApp(t, "")
	id := "0b0e7a3e-0000-4000-8000-000000000000"
	record := filepath.Join(root, "data", "sessions", "PAY-1", id)
	start := now.Add(-time.Hour)
	meta := func(end string) {
		put(t, filepath.Join(record, "meta.json"), fmt.Sprintf(`{"id":%q,"ticket":"PAY-1","path":"/w","startedAt":%d,"endedAt":%s}`, id, start.UnixMilli(), end))
	}
	meta("null")
	file := filepath.Join(root, "claude-config", "projects", "-w", id+".jsonl")
	yesterday := now.Add(-20 * time.Hour)
	lines := message("old", yesterday, 1000, 1000, 1000, 1000) + // copied from the session that it continues
		message("a", start.Add(time.Minute), 1, 2, 3, 1) + message("a", start.Add(time.Minute), 1, 2, 3, 4)
	put(t, file, lines+`{"type":"assistant","half`)
	put(t, filepath.Join(strings.TrimSuffix(file, ".jsonl"), "subagents", "agent-1.jsonl"), message("h", start.Add(2*time.Minute), 100, 0, 0, 0))
	u := a.readUsage(context.Background())
	if got := u.Sessions[id]; got.Tokens != (Tokens{103, 3, 4}) || got.Total != 110 || u.Tickets["PAY-1"] != 110 || u.Today != 110 {
		t.Fatalf("%+v", u)
	}

	// It reads on from where it was, and hears of the limits.
	put(t, file, lines+message("b", start.Add(3*time.Minute), 0, 0, 10, 0))
	in := fmt.Sprintf(`{"cwd":%q,"transcript_path":%q,"context_window":{"used_percentage":62.4},"rate_limits":{"five_hour":{"used_percentage":46,"resets_at":%d}}}`, filepath.ToSlash(root), file, now.Add(time.Hour).Unix())
	var out bytes.Buffer
	if runtime.GOOS != "windows" {
		put(t, filepath.Join(root, "claude-config", "settings.json"), `{"statusLine":{"type":"command","command":"cat >/dev/null; printf mine"}}`)
	}
	status(strings.NewReader(in), &out, record, *now)
	if runtime.GOOS != "windows" && out.String() != "mine" {
		t.Errorf("the user's own status line is missing: %q", out.String())
	}
	u = a.readUsage(context.Background())
	if got := u.Sessions[id]; got.Total != 120 || got.Memory != 62 {
		t.Errorf("%+v", got)
	}
	if l := u.Accounts[0].Limits; len(l) != 1 || l[0].Used != 46 {
		t.Errorf("%+v", l)
	}

	// The sum stays after Claude Code deletes its own file.
	meta(fmt.Sprint(now.Add(-2 * time.Minute).UnixMilli()))
	a.readUsage(context.Background())
	os.Remove(file)
	b := newApp(func(string, any) {})
	b.now = a.now
	b.configure(a.config())
	if got := b.readUsage(context.Background()).Sessions[id]; got.Total != 120 {
		t.Errorf("%+v", got)
	}
	// A limit that was reset is not used any more.
	*now = now.Add(2 * time.Hour)
	if l := b.readUsage(context.Background()).Accounts[0].Limits[0]; l.Used != 0 || !l.Resets.IsZero() {
		t.Errorf("%+v", l)
	}
}

func TestCodexTokens(t *testing.T) {
	a, now, _, root := taskApp(t, "")
	t.Setenv("CODEX_HOME", filepath.Join(root, "codex"))
	id := "0b0e7a3e-0000-4000-8000-000000000001"
	put(t, filepath.Join(root, "data", "sessions", "PAY-2", id, "meta.json"), fmt.Sprintf(`{"id":%q,"ticket":"PAY-2","path":"/w","ai":"codex","startedAt":%d}`, id, now.UnixMilli()))
	day := filepath.Join(root, "codex", "sessions", now.Format("2006"), now.Format("01"), now.Format("02"))
	start := func(cwd string, at time.Time) string {
		return fmt.Sprintf(`{"type":"session_meta","payload":{"id":"t","cwd":%q,"timestamp":%q}}`+"\n", cwd, at.UTC().Format(time.RFC3339Nano))
	}
	put(t, filepath.Join(day, "rollout-1-a.jsonl"), start("/other", now.Add(time.Second)))
	count := fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":100,"cached_input_tokens":60,"output_tokens":7},"last_token_usage":{"total_tokens":50},"model_context_window":200},"rate_limits":{"primary":{"used_percent":38,"window_minutes":300,"resets_at":%d},"secondary":{"used_percent":84,"window_minutes":10080,"resets_at":%d},"plan_type":"plus"}}}`+"\n",
		now.Add(time.Minute).UTC().Format(time.RFC3339Nano), now.Add(time.Hour).Unix(), now.Add(48*time.Hour).Unix())
	put(t, filepath.Join(day, "rollout-2-b.jsonl"), start("/w", now.Add(time.Second))+count)
	u := a.readUsage(context.Background())
	if got := u.Sessions[id]; got.Tokens != (Tokens{40, 60, 7}) || got.Memory != 25 {
		t.Errorf("%+v", got)
	}
	if acc := u.Accounts[1]; acc.Plan != "Plus plan" || len(acc.Limits) != 2 || acc.Limits[0].Used != 38 || acc.Limits[1].Used != 84 {
		t.Errorf("%+v", acc)
	}
	if a.readUsage(context.Background()).Accounts[1].SignedIn {
		t.Error("nobody has signed in to Codex")
	}
	put(t, filepath.Join(root, "codex", "auth.json"), "{}")
	if !a.readUsage(context.Background()).Accounts[1].SignedIn {
		t.Error("someone has signed in to Codex")
	}
	if l := codexHeard("b", *now); len(l) != 2 {
		t.Errorf("%+v", l)
	}
}

func TestCodexAnswer(t *testing.T) {
	r := aiAnswer{}
	if p := r.readCodex(`{"type":"thread.started","thread_id":"t1"}
{"type":"error","message":"Reconnecting... 1/5"}
{"type":"item.completed","item":{"type":"agent_message","text":"Hi"}}
{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":4,"output_tokens":2}}`); p != "" || r.text != "Hi" || r.tokens != (Tokens{6, 4, 2}) || r.session != "t1" {
		t.Errorf("%q %+v", p, r)
	}
	if p := r.readCodex(`{"type":"turn.failed","error":{"message":"You've hit your usage limit."}}`); p == "" || !r.stopped {
		t.Errorf("%q %+v", p, r)
	}
	r = aiAnswer{}
	if p := r.readCodex("plain text\n"); p != "" || r.text != "plain text" {
		t.Errorf("%q %+v", p, r)
	}
}
