package main

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode"
)

// planName turns "max" into "Max plan". An unknown plan has no name.
func planName(id string) string {
	id = strings.TrimSpace(strings.ReplaceAll(id, "_", " "))
	if id == "" || strings.EqualFold(id, "unknown") {
		return ""
	}
	r := []rune(clip(id, 30))
	r[0] = unicode.ToUpper(r[0])
	return string(r) + " plan"
}

// readPlan asks Claude Code who is signed in, and for the name of the plan. It
// does so once an hour, or once a minute until someone has signed in. Codex
// writes its plan with its limits.
func (a *App) readPlan(ctx context.Context, cfg Config) {
	u, now := a.usage, a.now()
	u.mu.Lock()
	wait := time.Hour
	if !u.accounts["claude"].SignedIn {
		wait = time.Minute
	}
	due := cfg.Tools["claude"] != "" && now.Sub(u.planAt) > wait
	if due {
		u.planAt = now
	}
	u.mu.Unlock()
	if !due {
		return
	}
	a.spawn(func() {
		dir, err := emptyDir(cfg.DataDir)
		if err != nil {
			return
		}
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, cfg.Tools["claude"], "auth", "status")
		hideWindow(cmd)
		cmd.Dir, cmd.Env = dir, aiEnv(os.Environ(), cfg)
		out, _ := cmd.Output()
		var s struct {
			SignedIn bool   `json:"loggedIn"`
			Plan     string `json:"subscriptionType"`
		}
		if json.Unmarshal(out, &s) != nil {
			return
		}
		u.mu.Lock()
		defer u.mu.Unlock()
		acc := u.accounts["claude"]
		acc.AI, acc.SignedIn = "claude", s.SignedIn
		if s.Plan != "" {
			acc.Plan = planName(s.Plan)
		}
		u.accounts["claude"] = acc
		u.save(cfg.DataDir, a.now())
	})
}

// codexSignedIn looks for the file that "codex login" writes. Codex can keep it
// in the keychain instead, and then this does not know.
func codexSignedIn() bool {
	info, err := os.Stat(filepath.Join(codexDir(), "auth.json"))
	return err == nil && info.Size() > 0
}
