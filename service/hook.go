package main

import (
	"encoding/json"
	"io"
	"os"
	"time"
)

// hookLine is what Safa keeps of one Claude Code hook event. The result of a
// tool is never kept, because it can hold anything from the project.
type hookLine struct {
	At          int64  `json:"at"` // milliseconds since 1970
	Event       string `json:"event"`
	Tool        string `json:"tool,omitempty"`
	Command     string `json:"command,omitempty"`
	Error       string `json:"error,omitempty"`
	Interrupted bool   `json:"interrupted,omitempty"`
}

// hook runs as "safad hook <file>" from a session's settings. It adds one line
// to the file. It prints nothing and never fails, so it cannot change what
// Claude does.
func hook(in io.Reader, file string, now time.Time) {
	defer func() { recover() }()
	var e struct {
		Event       string `json:"hook_event_name"`
		Tool        string `json:"tool_name"`
		Input       map[string]any
		ToolInput   map[string]any `json:"tool_input"`
		Error       any            `json:"error"`
		Message     string         `json:"last_assistant_message"`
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
