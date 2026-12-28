package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"time"
)

type claudeWindow struct {
	Used   float64 `json:"used_percentage"`
	Resets int64   `json:"resets_at"`
}

// status runs as "snowd status <folder>", as the status line of a session that
// Snow started. It notes how full the session and the plan are, and then shows
// the user's own status line, if there is one. It never fails.
func status(in io.Reader, out io.Writer, dir string, now time.Time) {
	defer func() { recover() }()
	raw, err := io.ReadAll(io.LimitReader(in, 4<<20))
	if err != nil {
		return
	}
	var s struct {
		Cwd        string `json:"cwd"`
		Transcript string `json:"transcript_path"`
		Workspace  struct {
			Project string `json:"project_dir"`
		} `json:"workspace"`
		Context struct {
			Used float64 `json:"used_percentage"`
		} `json:"context_window"`
		Limits struct {
			FiveHour *claudeWindow `json:"five_hour"`
			Week     *claudeWindow `json:"seven_day"`
		} `json:"rate_limits"`
	}
	if json.Unmarshal(raw, &s) != nil {
		return
	}
	file := filepath.Join(dir, "status.json")
	var f statusFile
	readFile(file, &f)
	f.At, f.Memory, f.Limits = now.UTC(), int(min(100, max(0, s.Context.Used))), []Limit{}
	for name, w := range map[string]*claudeWindow{fiveHours: s.Limits.FiveHour, weekly: s.Limits.Week} {
		if w != nil {
			f.Limits = append(f.Limits, Limit{Name: name, Used: w.Used, Resets: time.Unix(w.Resets, 0).UTC()})
		}
	}
	if s.Transcript != "" && !slices.Contains(f.Transcripts, s.Transcript) {
		f.Transcripts = append(f.Transcripts, s.Transcript)
	}
	writeFile(file, f)

	project := s.Workspace.Project
	if project == "" {
		project = s.Cwd
	}
	command := ownStatusLine(project)
	if command == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "sh", "-c", command)
	if runtime.GOOS == "windows" {
		if bash, err := exec.LookPath("bash"); err == nil {
			cmd = exec.CommandContext(ctx, bash, "-c", command)
		} else {
			cmd = exec.CommandContext(ctx, "powershell", "-NoProfile", "-Command", command)
		}
	}
	hideWindow(cmd)
	cmd.Stdin, cmd.Stdout, cmd.WaitDelay = bytes.NewReader(raw), out, time.Second
	cmd.Run()
}

// ownStatusLine finds the status line that Claude Code would show without Snow.
func ownStatusLine(project string) string {
	files := []string{filepath.Join(claudeDir(), "settings.json")}
	if project != "" {
		files = append([]string{filepath.Join(project, ".claude", "settings.local.json"), filepath.Join(project, ".claude", "settings.json")}, files...)
	}
	for _, file := range files {
		var s struct {
			Line *struct {
				Command string `json:"command"`
			} `json:"statusLine"`
		}
		if readFile(file, &s) && s.Line != nil {
			return s.Line.Command
		}
	}
	return ""
}
