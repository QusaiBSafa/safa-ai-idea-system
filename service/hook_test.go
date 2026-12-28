package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestHook(t *testing.T) {
	file := filepath.Join(t.TempDir(), "events.jsonl")
	now := time.UnixMilli(5000)
	hook(strings.NewReader(`{"hook_event_name":"PostToolUseFailure","tool_name":"Bash","tool_input":{"command":"npm test"},"error":"Exit code 1\n`+strings.Repeat("x", 5000)+`","is_interrupt":false,"tool_response":"secret"}`), file, now)
	hook(strings.NewReader(`{"hook_event_name":"StopFailure","error":"authentication_failed","last_assistant_message":"Not signed in"}`), file, now)
	hook(strings.NewReader(`not json`), file, now)
	hook(strings.NewReader(`{}`), file, now)
	hook(strings.NewReader(`{"hook_event_name":"Stop"}`), filepath.Join(file, "no", "such"), now) // must not fail
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 2 || strings.Contains(string(raw), "secret") || len(lines[0]) > 4200 {
		t.Fatalf("%d lines: %.300s", len(lines), raw)
	}
	if !strings.HasPrefix(lines[0], `{"at":5000,"event":"PostToolUseFailure","tool":"Bash","command":"npm test","error":"Exit code 1\n`) {
		t.Errorf("%.200s", lines[0])
	}
	if !strings.Contains(lines[1], `authentication_failed\nNot signed in`) {
		t.Errorf("%s", lines[1])
	}
}

func TestHookKeepsWhatWasAsked(t *testing.T) {
	file := filepath.Join(t.TempDir(), "events.jsonl")
	now := time.UnixMilli(5000)
	hook(strings.NewReader(`{"hook_event_name":"UserPromptSubmit","prompt":"Use 5 tries"}`), file, now)
	hook(strings.NewReader(`{"hook_event_name":"PostToolUse","tool_name":"Bash","tool_input":{"command":"go test ./...","run_in_background":true},"tool_response":{"stdout":"ok","stderr":""}}`), file, now)
	hook(strings.NewReader(`{"hook_event_name":"PostToolUse","tool_name":"Bash","tool_input":{"command":"cat .env"},"tool_response":{"stdout":"secret"}}`), file, now)
	hook(strings.NewReader(`{"hook_event_name":"Stop","last_assistant_message":"Done"}`), file, now)
	raw, _ := os.ReadFile(file)
	want := `{"at":5000,"event":"UserPromptSubmit","text":"Use 5 tries"}
{"at":5000,"event":"PostToolUse","tool":"Bash","command":"go test ./...","background":true,"test":true,"text":"ok"}
{"at":5000,"event":"PostToolUse","tool":"Bash","command":"cat .env"}
{"at":5000,"event":"Stop","text":"Done"}
`
	if string(raw) != want {
		t.Errorf("%s", raw)
	}
}

func TestRunsTests(t *testing.T) {
	for _, yes := range []string{"npm test", "cd web && npm run test:unit", "CI=1 npx vitest run", "go test ./... 2>&1 | tail -20", "./gradlew :app:test", "python -m pytest -q", "cargo test", "node_modules/.bin/jest", "uv run pytest", "npx playwright test"} {
		if !runsTests(yes) {
			t.Error(yes)
		}
	}
	for _, no := range []string{"", "cat src/test/a.go", "ls tests", "git commit -m 'npm test'", "grep -r test .", "npm install", "npx playwright install", "make build"} {
		if runsTests(no) {
			t.Error(no)
		}
	}
}

func TestParseFix(t *testing.T) {
	f, err := parseFix("```json\n{\"why\":\"w\",\"file\":\"CLAUDE.md\",\"old\":\"\",\"new\":\"Use make test.\"}\n```")
	if err != nil || f.File != "CLAUDE.md" || f.New != "Use make test." {
		t.Fatal(f, err)
	}
	for _, bad := range []string{"none", "{}", `{"file":"a","new":""}`} {
		if _, err := parseFix(bad); err == nil {
			t.Error(bad)
		}
	}
	if p := fixPrompt("boom", "mine", []Skill{{Name: "run-app"}}); !strings.Contains(p, "===\nboom\n===") || !strings.Contains(p, "run-app") {
		t.Error(p)
	}
}
