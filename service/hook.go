package main

import (
	"encoding/json"
	"io"
	"os"
	"path"
	"slices"
	"strings"
	"time"
)

// hookLine is what Safa keeps of one Claude Code hook event. The result of a
// tool is not kept, because it can hold anything from the project. The one
// exception is the end of a test run, which says whether the tests passed.
type hookLine struct {
	At          int64  `json:"at"` // milliseconds since 1970
	Event       string `json:"event"`
	Tool        string `json:"tool,omitempty"`
	Command     string `json:"command,omitempty"`
	Error       string `json:"error,omitempty"`
	Interrupted bool   `json:"interrupted,omitempty"`
	Background  bool   `json:"background,omitempty"` // it was still running when Claude went on
	Test        bool   `json:"test,omitempty"`       // the command runs tests
	Text        string `json:"text,omitempty"`       // what the user asked, Claude's last message, or the end of a test run
}

func lastPart(s string, n int) string {
	r := []rune(strings.TrimSpace(s))
	return string(r[max(0, len(r)-n):])
}

var (
	// Programs that only run tests.
	testRunners = []string{"pytest", "jest", "vitest", "mocha", "rspec", "phpunit", "ctest", "tox", "nextest", "unittest"}
	// Programs that run tests when they are told to.
	testHosts = []string{"npm", "pnpm", "yarn", "bun", "deno", "node", "go", "cargo", "make", "just", "mvn", "mvnw", "gradle", "gradlew", "dotnet", "swift", "rake", "rails", "composer", "php", "artisan", "bazel", "mix", "flutter", "dart", "python", "python3", "playwright", "cypress"}
	// Words that come before the program that does the work.
	testWrappers = []string{"npx", "bunx", "uv", "poetry", "pipenv", "bundle", "exec", "run", "dlx", "sudo", "time", "env", "xvfb-run", "-m"}
)

// runsTests says whether a shell command runs tests, so that "cat test.go" does
// not count and "cd web && npm test" does.
func runsTests(command string) bool {
	for _, part := range strings.FieldsFunc(command, func(r rune) bool { return strings.ContainsRune("&|;\n()", r) }) {
		words := strings.Fields(part)
		for len(words) > 0 && (slices.Contains(testWrappers, words[0]) || strings.Contains(words[0], "=")) {
			words = words[1:]
		}
		if len(words) == 0 {
			continue
		}
		name := strings.TrimSuffix(path.Base(words[0]), ".js")
		if slices.Contains(testRunners, name) {
			return true
		}
		if !slices.Contains(testHosts, name) {
			continue
		}
		for _, w := range words[1:] {
			if slices.Contains(testRunners, w) || slices.Contains([]string{"test", "tests", "--test", "verify"}, w) || strings.HasPrefix(w, "test:") || strings.HasSuffix(w, ":test") {
				return true
			}
		}
	}
	return false
}

// hook runs as "safad hook <file>" from a session's settings. It adds one line
// to the file. It prints nothing and never fails, so it cannot change what
// Claude does.
func hook(in io.Reader, file string, now time.Time) {
	defer func() { recover() }()
	var e struct {
		Event       string         `json:"hook_event_name"`
		Tool        string         `json:"tool_name"`
		ToolInput   map[string]any `json:"tool_input"`
		Error       any            `json:"error"`
		Message     string         `json:"last_assistant_message"`
		Prompt      string         `json:"prompt"`
		Response    any            `json:"tool_response"`
		Interrupted bool           `json:"is_interrupt"`
	}
	if json.NewDecoder(io.LimitReader(in, 32<<20)).Decode(&e) != nil || e.Event == "" {
		return
	}
	line := hookLine{At: now.UnixMilli(), Event: clip(e.Event, 40), Tool: clip(e.Tool, 100), Interrupted: e.Interrupted}
	for _, key := range []string{"command", "file_path", "pattern", "url", "description"} {
		if s, ok := e.ToolInput[key].(string); ok && s != "" {
			line.Command = clip(s, 500)
			break
		}
	}
	line.Background, _ = e.ToolInput["run_in_background"].(bool)
	if command, ok := e.ToolInput["command"].(string); ok {
		line.Test = runsTests(command)
	}
	switch e.Event {
	case "PostToolUse":
		if out, ok := e.Response.(map[string]any); ok && line.Test {
			stdout, _ := out["stdout"].(string)
			stderr, _ := out["stderr"].(string)
			line.Text = lastPart(stdout+"\n"+stderr, 1500)
		}
	case "UserPromptSubmit":
		line.Text = clip(e.Prompt, 4000)
	case "Stop":
		line.Text = clip(e.Message, 4000)
	}
	if s, ok := e.Error.(string); ok {
		line.Error = s
	}
	if e.Event == "StopFailure" && e.Message != "" {
		line.Error += "\n" + e.Message
	}
	line.Error = clip(line.Error, 4000)
	raw, err := json.Marshal(line)
	if err != nil {
		return
	}
	f, err := os.OpenFile(file, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	f.Write(append(raw, '\n'))
}
