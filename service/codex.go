package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

func codexDir() string {
	if dir := os.Getenv("CODEX_HOME"); dir != "" {
		return dir
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".codex")
}

// codexLimits is how Codex writes the limits of a plan.
type codexLimits struct {
	Plan      string       `json:"plan_type"`
	Primary   *codexWindow `json:"primary"`
	Secondary *codexWindow `json:"secondary"`
}

type codexWindow struct {
	Used    float64 `json:"used_percent"`
	Minutes int64   `json:"window_minutes"`
	At      int64   `json:"resets_at"`
	In      int64   `json:"resets_in_seconds"`
}

func (c *codexLimits) list(at time.Time) []Limit {
	out := []Limit{}
	if c == nil {
		return out
	}
	for _, w := range []*codexWindow{c.Primary, c.Secondary} {
		if w == nil {
			continue
		}
		l := Limit{Name: weekly, Used: w.Used}
		if w.Minutes < 24*60 {
			l.Name = fiveHours
		}
		if w.At > 0 {
			l.Resets = time.Unix(w.At, 0).UTC()
		} else if w.In > 0 {
			l.Resets = at.Add(time.Duration(w.In) * time.Second).UTC()
		}
		out = append(out, l)
	}
	return out
}

type codexUsage struct {
	Input  int64 `json:"input_tokens"` // with what came from the cache
	Cached int64 `json:"cached_input_tokens"`
	Output int64 `json:"output_tokens"`
	Total  int64 `json:"total_tokens"`
}

func (c codexUsage) tokens() Tokens {
	return Tokens{max(0, c.Input-c.Cached), c.Cached, c.Output}
}

// rollout is the file that Codex writes for one session.
type rollout struct {
	at     time.Time // of the newest count
	total  Tokens
	days   map[string]Tokens
	memory int
	limits []Limit
	plan   string
}

func (r *rollout) line(line []byte) {
	if !bytes.Contains(line, []byte(`"token_count"`)) {
		return
	}
	var m struct {
		Timestamp time.Time `json:"timestamp"`
		Payload   struct {
			Type string `json:"type"`
			Info *struct {
				Total  codexUsage `json:"total_token_usage"`
				Last   codexUsage `json:"last_token_usage"`
				Window int64      `json:"model_context_window"`
			} `json:"info"`
			Limits *codexLimits `json:"rate_limits"`
		} `json:"payload"`
	}
	if json.Unmarshal(line, &m) != nil || m.Payload.Type != "token_count" {
		return
	}
	if i := m.Payload.Info; i != nil {
		now := i.Total.tokens()
		if r.days == nil {
			r.days = map[string]Tokens{}
		}
		r.days[day(m.Timestamp)] = r.days[day(m.Timestamp)].plus(now.minus(r.total))
		r.total = now
		if i.Window > 0 {
			r.memory = int(min(100, i.Last.Total*100/i.Window))
		}
	}
	if l := m.Payload.Limits.list(m.Timestamp); len(l) > 0 {
		r.at, r.limits, r.plan = m.Timestamp, l, planName(m.Payload.Limits.Plan)
	}
}

func (u *usage) followCodex(r *record, now time.Time) bool {
	if len(r.files) == 0 && now.Sub(r.searched) > 5*time.Second {
		r.searched = now
		if file := u.codexRollout(r); file != "" {
			r.watch(file)
		}
	}
	changed := false
	for file, t := range r.files {
		if t.codex == nil {
			t.codex = &rollout{}
		}
		t.lines(file, t.codex.line)
		c := t.codex
		r.use.Tokens, r.use.Days, r.use.Memory = c.total, c.days, c.memory
		changed = u.heard("codex", c.plan, slices.Clone(c.limits), c.at) || changed
	}
	return changed
}

// codexRollout finds the file of a session by its folder and start, because
// Codex picks the name itself.
func (u *usage) codexRollout(r *record) string {
	taken := map[string]bool{}
	for _, other := range u.records {
		for file := range other.files {
			taken[file] = true
		}
	}
	start := time.UnixMilli(r.meta.StartedAt)
	best, bestAt := "", time.Time{}
	for _, d := range []time.Time{start.Local(), start.Local().AddDate(0, 0, 1)} {
		files, _ := filepath.Glob(filepath.Join(globEscape(codexDir()), "sessions", d.Format("2006"), d.Format("01"), d.Format("02"), "rollout-*.jsonl"))
		for _, file := range files {
			if taken[file] {
				continue
			}
			at, cwd := codexStart(file)
			if at.Before(start.Add(-2*time.Second)) || at.Sub(start) > 10*time.Minute || !samePath(cwd, r.meta.Path) {
				continue
			}
			if best == "" || at.Before(bestAt) {
				best, bestAt = file, at
			}
		}
	}
	return best
}

func samePath(x, y string) bool {
	clean := func(p string) string { return strings.TrimSuffix(filepath.ToSlash(p), "/") }
	if clean(x) == clean(y) {
		return true
	}
	a, errA := os.Stat(x)
	b, errB := os.Stat(y)
	return errA == nil && errB == nil && os.SameFile(a, b)
}

// codexStart reads the first line of a rollout.
func codexStart(file string) (time.Time, string) {
	var m struct {
		Payload struct {
			Cwd       string    `json:"cwd"`
			Timestamp time.Time `json:"timestamp"`
		} `json:"payload"`
	}
	first := true
	(&transcript{}).lines(file, func(line []byte) {
		if first {
			first = false
			json.Unmarshal(line, &m)
		}
	})
	return m.Payload.Timestamp, m.Payload.Cwd
}

// codexHeard reads the limits that Codex saved with one background answer.
func codexHeard(thread string, now time.Time) []Limit {
	if thread == "" || strings.ContainsAny(thread, `/\*?[`) {
		return nil
	}
	for _, d := range []time.Time{now.Local(), now.Local().AddDate(0, 0, -1)} {
		files, _ := filepath.Glob(filepath.Join(globEscape(codexDir()), "sessions", d.Format("2006"), d.Format("01"), d.Format("02"), "rollout-*"+thread+".jsonl"))
		for _, file := range files {
			r := &rollout{}
			(&transcript{}).lines(file, r.line)
			return r.limits
		}
	}
	return nil
}
