package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// Tokens is what an AI read and wrote.
type Tokens struct {
	Input  int64 `json:"input"` // new text that it read
	Cache  int64 `json:"cache"` // text that it read again from its cache
	Output int64 `json:"output"`
}

func (t Tokens) total() int64 { return t.Input + t.Cache + t.Output }

func (t Tokens) plus(o Tokens) Tokens {
	return Tokens{t.Input + o.Input, t.Cache + o.Cache, t.Output + o.Output}
}

func (t Tokens) minus(o Tokens) Tokens {
	return Tokens{max(0, t.Input-o.Input), max(0, t.Cache-o.Cache), max(0, t.Output-o.Output)}
}

// Limit is one window of an account's plan.
type Limit struct {
	Name   string    `json:"name"`
	Used   float64   `json:"used"` // percent
	Resets time.Time `json:"resets"`
}

// Account is what Snow last heard about a plan. The limits come with answers of
// the AI, so Snow never signs in or asks for them by itself.
type Account struct {
	AI       string    `json:"ai"`
	Plan     string    `json:"plan"`
	Limits   []Limit   `json:"limits"`
	At       time.Time `json:"at"`
	SignedIn bool      `json:"signedIn"`
}

const (
	fiveHours = "5-hour limit"
	weekly    = "Weekly limit"
)

// spent is one answer that Snow asked for in the background.
type spent struct {
	At     time.Time `json:"at"`
	Name   string    `json:"name"`
	Unit   string    `json:"unit"` // "session" or "run"
	Tokens Tokens    `json:"tokens"`
}

// SessionUse is what one terminal session used.
type SessionUse struct {
	Tokens
	Total  int64 `json:"total"`
	Memory int   `json:"memory"` // percent of the context window that is full
	// Days splits the tokens by local date.
	Days map[string]Tokens `json:"days,omitempty"`
}

type UsageGroup struct {
	Name   string `json:"name"`
	Count  int    `json:"count"`
	Unit   string `json:"unit"`
	Tokens int64  `json:"tokens"`
}

// Usage is what the window draws.
type Usage struct {
	Accounts []Account             `json:"accounts"`
	Today    int64                 `json:"today"`
	Groups   []UsageGroup          `json:"groups"`
	Sessions map[string]SessionUse `json:"sessions"`
	Tickets  map[string]int64      `json:"tickets"`
}

// usage has a lock of its own, because it reads files.
type usage struct {
	mu       sync.Mutex
	accounts map[string]Account
	ledger   []spent
	records  map[string]*record
	planAt   time.Time
}

type usageFile struct {
	Accounts map[string]Account `json:"accounts"`
	Ledger   []spent            `json:"ledger"`
}

// record is one terminal session that Snow started.
type record struct {
	dir      string
	meta     recordMeta
	use      SessionUse
	status   time.Time // when its status.json last changed
	files    map[string]*transcript
	searched time.Time
	done     bool
}

// recordMeta is what Rust writes in a session's meta.json.
type recordMeta struct {
	ID        string `json:"id"`
	Ticket    string `json:"ticket"`
	Path      string `json:"path"`
	AI        string `json:"ai"`
	StartedAt int64  `json:"startedAt"`
	EndedAt   *int64 `json:"endedAt"`
}

func newUsage() *usage {
	return &usage{accounts: map[string]Account{}, records: map[string]*record{}}
}

// writeFile replaces a file in one step, so a crash leaves the old one.
func writeFile(file string, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	tmp := file + "." + itoa(os.Getpid()) + ".tmp" // a status line can run twice at once
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, file)
}

func readFile(file string, v any) bool {
	raw, err := os.ReadFile(file)
	return err == nil && json.Unmarshal(raw, v) == nil
}

func (u *usage) load(dataDir string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	var f usageFile
	if readFile(filepath.Join(dataDir, "usage.json"), &f) {
		if f.Accounts != nil {
			u.accounts = f.Accounts
		}
		u.ledger = f.Ledger
	}
}

// save needs the lock.
func (u *usage) save(dataDir string, now time.Time) {
	u.ledger = slices.DeleteFunc(u.ledger, func(s spent) bool { return now.Sub(s.At) > 48*time.Hour })
	writeFile(filepath.Join(dataDir, "usage.json"), usageFile{u.accounts, u.ledger})
}

// heard keeps the newest limits of an account. It needs the lock.
func (u *usage) heard(ai, plan string, limits []Limit, at time.Time) bool {
	old := u.accounts[ai]
	if len(limits) == 0 || !at.After(old.At) {
		return false
	}
	if plan == "" {
		plan = old.Plan
	}
	// One answer may name only one of the limits.
	for _, l := range old.Limits {
		if !slices.ContainsFunc(limits, func(n Limit) bool { return n.Name == l.Name }) {
			limits = append(limits, l)
		}
	}
	slices.SortFunc(limits, func(x, y Limit) int { return strings.Compare(x.Name, y.Name) }) // "5-hour" comes first
	u.accounts[ai] = Account{AI: ai, Plan: plan, Limits: limits, At: at, SignedIn: true}
	return true
}

// spend notes what one background answer used, and the limits that came with it.
func (a *App) spend(cfg Config, name, unit string, r aiAnswer) {
	u, now := a.usage, a.now()
	u.mu.Lock()
	defer u.mu.Unlock()
	if r.tokens.total() > 0 {
		u.ledger = append(u.ledger, spent{At: now, Name: name, Unit: unit, Tokens: r.tokens})
	}
	u.heard(r.ai, "", r.limits, now)
	u.save(cfg.DataDir, now)
}

// current forgets windows that were reset since Snow heard of them.
func (acc Account) current(now time.Time) Account {
	acc.Limits = slices.Clone(acc.Limits)
	for i, l := range acc.Limits {
		if !l.Resets.IsZero() && !now.Before(l.Resets) {
			acc.Limits[i].Used, acc.Limits[i].Resets = 0, time.Time{}
		}
	}
	return acc
}

func (a *App) account(ai string) Account {
	a.usage.mu.Lock()
	defer a.usage.mu.Unlock()
	return a.usage.accounts[ai].current(a.now())
}

func day(t time.Time) string { return t.Local().Format(time.DateOnly) }

// readUsage looks at the sessions of this computer and adds everything up.
func (a *App) readUsage(ctx context.Context) Usage {
	cfg, now := a.config(), a.now()
	titles := a.taskTitles()
	a.readPlan(ctx, cfg)
	u := a.usage
	u.mu.Lock()
	defer u.mu.Unlock()
	out := Usage{Accounts: []Account{}, Groups: []UsageGroup{}, Sessions: map[string]SessionUse{}, Tickets: map[string]int64{}}
	groups := map[string]*UsageGroup{}
	add := func(name, unit string, tokens int64) {
		g := groups[name+"\n"+unit]
		if g == nil {
			g = &UsageGroup{Name: name, Unit: unit}
			groups[name+"\n"+unit] = g
		}
		g.Count++
		g.Tokens += tokens
		out.Today += tokens
	}
	today := day(now)
	changed := false
	seen := map[string]bool{}
	metas, _ := filepath.Glob(filepath.Join(globEscape(cfg.DataDir), "sessions", "*", "*", "meta.json"))
	for _, file := range metas {
		dir := filepath.Dir(file)
		seen[dir] = true
		r := u.records[dir]
		if r == nil {
			r = &record{dir: dir, files: map[string]*transcript{}}
			u.records[dir] = r
		}
		changed = u.follow(r, now) || changed
		if r.use.Total == 0 {
			continue
		}
		shown := r.use
		shown.Days = nil
		out.Sessions[r.meta.ID] = shown
		out.Tickets[r.meta.Ticket] += r.use.Total
		if t := r.use.Days[today].total(); t > 0 {
			name := r.meta.Ticket
			if title := titles[strings.TrimPrefix(name, "task_")]; title != "" {
				name = title
			} else if strings.HasPrefix(name, "task_") {
				name = "A deleted task"
			}
			add(name, "session", t)
		}
	}
	maps.DeleteFunc(u.records, func(dir string, _ *record) bool { return !seen[dir] })
	for _, s := range u.ledger {
		if day(s.At) == today {
			add(s.Name, s.Unit, s.Tokens.total())
		}
	}
	for _, g := range groups {
		out.Groups = append(out.Groups, *g)
	}
	slices.SortFunc(out.Groups, func(x, y UsageGroup) int {
		if x.Tokens != y.Tokens {
			return int(min(1, max(-1, y.Tokens-x.Tokens)))
		}
		return strings.Compare(x.Name+x.Unit, y.Name+y.Unit)
	})
	for _, ai := range []string{"claude", "codex"} {
		acc := u.accounts[ai].current(now)
		acc.AI = ai
		if ai == "codex" {
			acc.SignedIn = codexSignedIn()
		}
		if acc.Limits == nil {
			acc.Limits = []Limit{}
		}
		out.Accounts = append(out.Accounts, acc)
	}
	if changed {
		u.save(cfg.DataDir, now)
	}
	return out
}

// globEscape makes a folder name safe inside a pattern. Windows has no escape,
// so there each special character matches any one character.
func globEscape(dir string) string {
	if filepath.Separator == '\\' {
		return strings.NewReplacer("[", "?", "*", "?").Replace(dir)
	}
	return strings.NewReplacer(`\`, `\\`, "[", `\[`, "*", `\*`, "?", `\?`).Replace(dir)
}

// statusFile is what "snowd status" keeps of Claude Code's status line.
type statusFile struct {
	At          time.Time `json:"at"`
	Transcripts []string  `json:"transcripts"` // more than one after /clear
	Memory      int       `json:"memory"`
	Limits      []Limit   `json:"limits"`
}

// follow reads what is new in one session. It says whether the limits changed.
func (u *usage) follow(r *record, now time.Time) bool {
	if r.done || !readFile(filepath.Join(r.dir, "meta.json"), &r.meta) || r.meta.ID == "" {
		return false
	}
	kept := filepath.Join(r.dir, "usage.json")
	ended := r.meta.EndedAt != nil && now.Sub(time.UnixMilli(*r.meta.EndedAt)) > time.Minute
	if ended && readFile(kept, &r.use) {
		r.done = true
		return false
	}
	changed := false
	if r.meta.AI == "codex" {
		changed = u.followCodex(r, now)
	} else {
		changed = u.followClaude(r, now)
	}
	r.use.Total = r.use.Tokens.total()
	if ended { // the AI deletes its own files after some weeks, so keep the sum
		r.done = true
		if r.use.Total > 0 {
			writeFile(kept, r.use)
		}
		r.files = nil
	}
	return changed
}

func (u *usage) followClaude(r *record, now time.Time) bool {
	changed := false
	file := filepath.Join(r.dir, "status.json")
	if info, err := os.Stat(file); err == nil && !info.ModTime().Equal(r.status) {
		var s statusFile
		if readFile(file, &s) {
			r.status, r.use.Memory = info.ModTime(), s.Memory
			changed = u.heard("claude", "", s.Limits, s.At)
			for _, t := range s.Transcripts {
				r.watch(t)
			}
		}
	}
	// Without a status line yet, look for the file. That is slow, so not every time.
	if len(r.files) == 0 && now.Sub(r.searched) > 15*time.Second {
		r.searched = now
		if t := claudeTranscript(r.meta.ID); t != "" {
			r.watch(t)
		}
	}
	since := time.UnixMilli(r.meta.StartedAt)
	r.use.Tokens, r.use.Days = readClaude(r.files, since)
	return changed
}

func (r *record) watch(file string) {
	if r.files[file] == nil {
		r.files[file] = &transcript{messages: map[string]used{}}
	}
}

func claudeDir() string {
	if dir := os.Getenv("CLAUDE_CONFIG_DIR"); dir != "" {
		return dir
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".claude")
}

func claudeTranscript(session string) string {
	found, _ := filepath.Glob(filepath.Join(globEscape(claudeDir()), "projects", "*", session+".jsonl"))
	if len(found) == 0 {
		return ""
	}
	return found[0]
}

// used is one message of a transcript. A message can be written several times
// while it grows, and the last time counts.
type used struct {
	at     time.Time
	tokens Tokens
}

// transcript is a file that is read a part at a time, as it grows.
type transcript struct {
	offset   int64
	messages map[string]used
	helpers  map[string]*transcript
	codex    *rollout
}

func (t *transcript) helper(file string) *transcript {
	if t.helpers == nil {
		t.helpers = map[string]*transcript{}
	}
	if t.helpers[file] == nil {
		t.helpers[file] = &transcript{messages: map[string]used{}}
	}
	return t.helpers[file]
}

// lines gives each complete line that is new.
func (t *transcript) lines(file string, each func([]byte)) {
	f, err := os.Open(file)
	if err != nil {
		return
	}
	defer f.Close()
	if info, err := f.Stat(); err != nil || info.Size() == t.offset {
		return
	} else if info.Size() < t.offset { // it was replaced
		t.offset = 0
	}
	if _, err := f.Seek(t.offset, io.SeekStart); err != nil {
		return
	}
	in := bufio.NewReaderSize(f, 256<<10)
	for {
		line, err := in.ReadBytes('\n')
		if err != nil {
			return
		}
		t.offset += int64(len(line))
		each(line)
	}
}

func (t *transcript) claude(line []byte) {
	if !bytes.Contains(line, []byte(`"usage"`)) {
		return
	}
	var m struct {
		Type      string    `json:"type"`
		Timestamp time.Time `json:"timestamp"`
		Message   struct {
			ID    string      `json:"id"`
			Usage claudeUsage `json:"usage"`
		} `json:"message"`
	}
	if json.Unmarshal(line, &m) == nil && m.Type == "assistant" && m.Message.ID != "" {
		t.messages[m.Message.ID] = used{m.Timestamp, m.Message.Usage.tokens()}
	}
}

type claudeUsage struct {
	Input  int64 `json:"input_tokens"`
	Write  int64 `json:"cache_creation_input_tokens"`
	Read   int64 `json:"cache_read_input_tokens"`
	Output int64 `json:"output_tokens"`
}

func (c claudeUsage) tokens() Tokens { return Tokens{c.Input + c.Write, c.Read, c.Output} }

// readClaude adds up the messages since a time. A continued session starts with
// a copy of the old one, which counted already.
func readClaude(files map[string]*transcript, since time.Time) (Tokens, map[string]Tokens) {
	all := map[string]used{}
	for file, t := range files {
		t.lines(file, t.claude)
		maps.Copy(all, t.messages)
	}
	// Helpers that Claude starts write files of their own.
	for file := range files {
		helpers, _ := filepath.Glob(filepath.Join(globEscape(strings.TrimSuffix(file, ".jsonl")), "subagents", "*.jsonl"))
		for _, h := range helpers {
			t := files[file].helper(h)
			t.lines(h, t.claude)
			maps.Copy(all, t.messages)
		}
	}
	sum, days := Tokens{}, map[string]Tokens{}
	for _, m := range all {
		if m.at.Before(since) {
			continue
		}
		sum = sum.plus(m.tokens)
		days[day(m.at)] = days[day(m.at)].plus(m.tokens)
	}
	return sum, days
}
