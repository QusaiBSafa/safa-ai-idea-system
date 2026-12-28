package main

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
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

// readPlan asks Claude Code for the name of the plan, once an hour. Codex writes
// it with its limits.
func (a *App) readPlan(ctx context.Context, cfg Config) {
	u, now := a.usage, a.now()
	u.mu.Lock()
	due := cfg.Tools["claude"] != "" && now.Sub(u.planAt) > time.Hour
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
			Plan string `json:"subscriptionType"`
		}
		if json.Unmarshal(out, &s) != nil || s.Plan == "" {
			return
		}
		u.mu.Lock()
		defer u.mu.Unlock()
		acc := u.accounts["claude"]
		acc.AI, acc.Plan = "claude", planName(s.Plan)
		u.accounts["claude"] = acc
		u.save(cfg.DataDir, a.now())
	})
}
