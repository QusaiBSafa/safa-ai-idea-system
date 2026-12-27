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
