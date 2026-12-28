package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// Task is a task or a note of the user's own, with a reminder or a time at
// which the AI does it.
type Task struct {
	ID      string    `json:"id"`
	Kind    string    `json:"kind"` // "task" or "note"
	Title   string    `json:"title"`
	Text    string    `json:"text"`
	Created time.Time `json:"created"`
	Done    bool      `json:"done"`
	DoneAt  time.Time `json:"doneAt"`

	At     time.Time `json:"at"`     // the next time, or zero for none
	Repeat string    `json:"repeat"` // "never", "day", "weekday" or "week"
	Act    string    `json:"act"`    // "remind" or "claude", which is the chosen AI
	Snooze time.Time `json:"snooze"` // when a reminder comes back
	Due    time.Time `json:"due"`    // the reminder that came and has no answer yet

	Prompt string `json:"prompt"`
	Folder string `json:"folder"` // a connected repository, or "" for none
	May    string `json:"may"`    // "read" or "edit"
	Wait   bool   `json:"wait"`   // when more than 80% of a limit is used
	Paused bool   `json:"paused"`

	Pending time.Time `json:"pending"` // the time of a run that has not started
	Forced  bool      `json:"forced"`  // the user pressed "Run now"
	Until   time.Time `json:"until"`   // the limit that the run waits for
	Limit   string    `json:"limit"`
	Used    int       `json:"used"`
	Runs    []TaskRun `json:"runs"` // newest first
}

// TaskRun is one time that the AI worked on a task.
type TaskRun struct {
	Start    time.Time `json:"start"`
	End      time.Time `json:"end"`
	Status   string    `json:"status"` // "busy", "ready", "question", "failed" or "moved" to a terminal
	Head     string    `json:"head"`
	Items    []Point   `json:"items"`
	Question *Question `json:"question"`
	Error    string    `json:"error"`
	Seen     bool      `json:"seen"`
	Tokens   int64     `json:"tokens"`
	AI       string    `json:"ai"`
	Session  string    `json:"session"`
	Path     string    `json:"path"`   // where it ran
	Branch   string    `json:"branch"` // where its changes are
	Talk     []Turn    `json:"talk"`   // the questions that the user answered
}

type Point struct {
	Title  string `json:"title"`
	Detail string `json:"detail"`
}

type Question struct {
	Text    string   `json:"text"`
	Why     string   `json:"why"`
	Options []string `json:"options"`
}

const (
	taskLimit = 30 * time.Minute
	maxRuns   = 20
	maxTasks  = 1000
)

func newID() string {
	b := make([]byte, 8)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// newUUID is an id that Claude Code accepts for a session.
func newUUID() string {
	b := make([]byte, 16)
	rand.Read(b)
	b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func (a *App) tasksFile() string { return filepath.Join(a.cfg.DataDir, "tasks.json") }

// loadTasks needs the lock.
func (a *App) loadTasks() {
	raw, err := os.ReadFile(a.tasksFile())
	if err != nil {
		return
	}
	if json.Unmarshal(raw, &a.tasks) != nil {
		// These are the user's own words, so keep the file and start a new one.
		kept := a.tasksFile() + ".unreadable"
		os.Rename(a.tasksFile(), kept)
		a.tasks = nil
		go a.emit("problem", "Snow could not read your tasks. The file is kept at "+kept+".")
		return
	}
	a.tasks = slices.DeleteFunc(a.tasks, func(t *Task) bool { return t == nil })
	for _, t := range a.tasks {
		if r := t.last(); r != nil && r.Status == "busy" {
			r.Status, r.End, r.Error = "failed", a.now().UTC(), "Snow closed while this was running."
		}
	}
}

func (t *Task) last() *TaskRun {
	if len(t.Runs) == 0 {
		return nil
	}
	return &t.Runs[0]
}

// taskList copies the tasks for the window. It needs the lock.
func (a *App) taskList() []Task {
	out := []Task{}
	for _, t := range a.tasks {
		c := *t
		c.Runs = []TaskRun{}
		for _, r := range t.Runs {
			r.Items, r.Talk = append([]Point{}, r.Items...), append([]Turn{}, r.Talk...)
			c.Runs = append(c.Runs, r)
		}
		out = append(out, c)
	}
	return out
}

func (a *App) taskTitles() map[string]string {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := map[string]string{}
	for _, t := range a.tasks {
		out[t.ID] = t.Title
	}
	return out
}

func (a *App) wakeTasks() {
	select {
	case a.taskWake <- struct{}{}:
	default:
	}
}

// changeTask changes one task, saves it and tells the window.
func (a *App) changeTask(id string, change func(t *Task) error) error {
	a.mu.Lock()
	i := slices.IndexFunc(a.tasks, func(t *Task) bool { return t.ID == id })
	if i < 0 {
		a.mu.Unlock()
		return errors.New("That task is no longer there.")
	}
	err := change(a.tasks[i])
	if err == nil {
		err = writeFile(a.tasksFile(), a.tasks)
	}
	a.mu.Unlock()
	a.emit("state", a.state())
	a.wakeTasks()
	return err
}

// nextTime is the first time after now that a task repeats. It counts in days
// of the calendar, so 9:00 stays 9:00 when the clocks change.
func nextTime(at time.Time, repeat string, now time.Time) time.Time {
	step := map[string]int{"day": 1, "weekday": 1, "week": 7}[repeat]
	if at.IsZero() || step == 0 {
		return time.Time{}
	}
	local := at.Local()
	if days := int(now.Sub(at).Hours()/24) - 1; days > step { // skip the time that Snow was closed
		local = local.AddDate(0, 0, days/step*step)
	}
	for !local.After(now) || repeat == "weekday" && weekend(local) {
		local = local.AddDate(0, 0, step)
	}
	return local.UTC()
}

func weekend(t time.Time) bool { return t.Weekday() == time.Saturday || t.Weekday() == time.Sunday }

// saveTask adds a task, or changes what the user wrote in one.
func (a *App) saveTask(in Task) (string, error) {
	in.Title, in.Text, in.Prompt = clip(strings.TrimSpace(in.Title), 300), clip(strings.TrimSpace(in.Text), 20_000), clip(strings.TrimSpace(in.Prompt), 20_000)
	switch {
	case in.Title == "":
		return "", errors.New("Write a title first.")
	case in.Act == "claude" && in.At.IsZero():
		return "", errors.New("Choose a time first.")
	}
	if in.Folder != "" {
		if _, err := a.repo(in.Folder); err != nil {
			return "", err
		}
	}
	if in.Kind != "note" {
		in.Kind = "task"
	}
	if !slices.Contains([]string{"day", "weekday", "week"}, in.Repeat) || in.At.IsZero() {
		in.Repeat = "never"
	}
	if in.Act != "claude" {
		in.Act = "remind"
	}
	if in.May != "edit" || in.Folder == "" { // without a repository there is nothing to change
		in.May = "read"
	}
	if in.Act == "claude" && in.Prompt == "" {
		in.Prompt = strings.TrimSpace(in.Title + "\n" + in.Text)
	}
	if in.Repeat == "weekday" && weekend(in.At.Local()) {
		in.At = nextTime(in.At, "weekday", in.At)
	}
	if in.ID == "" {
		in.ID = newID()
		a.mu.Lock()
		if len(a.tasks) >= maxTasks {
			a.mu.Unlock()
			return "", errors.New("There are 1,000 tasks. Delete some of them first.")
		}
		a.tasks = append(a.tasks, &Task{ID: in.ID, Created: a.now().UTC()})
		a.mu.Unlock()
	}
	return in.ID, a.changeTask(in.ID, func(t *Task) error {
		if !t.At.Equal(in.At) || t.Act != in.Act { // a new time replaces what came before
			t.Due, t.Snooze, t.Pending, t.Until, t.Done = time.Time{}, time.Time{}, time.Time{}, time.Time{}, false
		}
		t.Kind, t.Title, t.Text, t.At, t.Repeat, t.Act = in.Kind, in.Title, in.Text, in.At.UTC(), in.Repeat, in.Act
		t.Prompt, t.Folder, t.May, t.Wait = in.Prompt, in.Folder, in.May, in.Wait
		return nil
	})
}

func (a *App) deleteTask(id string) error {
	a.mu.Lock()
	if stop := a.taskRuns[id]; stop != nil {
		stop()
	}
	a.tasks = slices.DeleteFunc(a.tasks, func(t *Task) bool { return t.ID == id })
	err := writeFile(a.tasksFile(), a.tasks)
	a.mu.Unlock()
	a.emit("state", a.state())
	return err
}

// finishTask marks a task as done. A reminder that repeats, or one of a note,
// is only answered: it stays for the next time.
func (a *App) finishTask(id string, done bool) error {
	return a.changeTask(id, func(t *Task) error {
		stays := t.Repeat != "never" || t.Kind == "note"
		if done && !t.Due.IsZero() && stays {
			t.Due = time.Time{}
			return nil
		}
		t.Done, t.DoneAt = done, a.now().UTC()
		t.Due, t.Snooze = time.Time{}, time.Time{}
		if !done {
			t.DoneAt = time.Time{}
			if !t.At.After(a.now()) {
				t.At = nextTime(t.At, t.Repeat, a.now())
			}
		}
		return nil
	})
}

func (a *App) snoozeTask(id string, until time.Time) error {
	return a.changeTask(id, func(t *Task) error {
		t.Due, t.Snooze, t.Done = time.Time{}, until.UTC(), false
		return nil
	})
}

func (a *App) runTaskNow(id string) error {
	return a.changeTask(id, func(t *Task) error {
		if t.Act != "claude" {
			return errors.New("This task has no time for the AI to do it.")
		}
		if r := t.last(); r != nil && r.Status == "busy" {
			return errors.New("This is running already.")
		}
		t.Pending, t.Forced, t.Until, t.Done = a.now().UTC(), true, time.Time{}, false
		return nil
	})
}

func (a *App) pauseTask(id string, on bool) error {
	return a.changeTask(id, func(t *Task) error {
		t.Paused, t.Pending, t.Until = on, time.Time{}, time.Time{}
		if !on && !t.At.After(a.now()) { // what it missed while it was paused does not count
			t.At = nextTime(t.At, t.Repeat, a.now())
		}
		return nil
	})
}

// readTask puts a result away. One that does not repeat is done then.
func (a *App) readTask(id string) error {
	return a.changeTask(id, func(t *Task) error {
		r := t.last()
		if r == nil || r.Status == "busy" {
			return nil
		}
		if r.Status == "question" { // the user goes on with it in a terminal
			r.Status, r.Head = "moved", "Answered in the terminal"
		}
		r.Seen = true
		if t.At.IsZero() && t.Pending.IsZero() && r.Status != "failed" {
			t.Done, t.DoneAt = true, a.now().UTC()
		}
		return nil
	})
}

// runTasks looks at the clock often, so that reminders come on time. This also
// works after the computer wakes up.
func (a *App) runTasks(ctx context.Context) {
	a.mu.Lock()
	a.taskCtx = ctx
	a.mu.Unlock()
	tick := time.NewTicker(10 * time.Second)
	defer tick.Stop()
	for {
		a.checkTasks(ctx)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-a.taskWake:
		}
	}
}

// checkTasks sends the reminders that are due, and starts the next run.
func (a *App) checkTasks(ctx context.Context) {
	a.mu.Lock()
	// While My tasks is hidden, time passes as if Snow were closed.
	if !a.ready || a.cfg.Settings.hides("tasks") {
		a.mu.Unlock()
		return
	}
	now, came, changed := a.now(), []string{}, false
	for _, t := range a.tasks {
		if t.Done || t.Paused {
			continue
		}
		if !t.Snooze.IsZero() && !t.Snooze.After(now) {
			t.Due, t.Snooze, changed = t.Snooze, time.Time{}, true
			came = append(came, t.Title)
		}
		if t.At.IsZero() || t.At.After(now) {
			continue
		}
		at := t.At
		t.At, changed = nextTime(at, t.Repeat, now), true
		if t.Act != "claude" {
			t.Due, t.Snooze = at, time.Time{}
			came = append(came, t.Title)
		} else if t.Pending.IsZero() { // several missed runs become one
			t.Pending = at
		}
	}
	cfg := a.cfg
	start := a.nextRun(cfg, now, &changed)
	if start != nil {
		changed = true
		start.Runs = slices.Insert(start.Runs, 0, TaskRun{Start: now.UTC(), Status: "busy", Items: []Point{}, AI: aiOf(cfg)})
		start.Runs = start.Runs[:min(len(start.Runs), maxRuns)]
		start.Pending, start.Forced, start.Until = time.Time{}, false, time.Time{}
		a.launch(ctx, *start, "")
	}
	var err error
	if changed {
		err = writeFile(a.tasksFile(), a.tasks)
	}
	a.mu.Unlock()
	if changed {
		a.emit("state", a.state())
	}
	if err != nil {
		a.emit("problem", "Snow could not save your tasks on this computer: "+err.Error())
	}
	slices.Sort(came)
	came = slices.Compact(came)
	switch len(came) {
	case 0:
	case 1:
		a.emit("notice", map[string]string{"title": "Reminder", "body": came[0]})
	default:
		a.emit("notice", map[string]string{"title": itoa(len(came)) + " reminders", "body": strings.Join(came, "\n")})
	}
}

func aiOf(cfg Config) string {
	if cfg.Settings.AI == "codex" {
		return "codex"
	}
	return "claude"
}

func shortName(ai string) string {
	if ai == "codex" {
		return "Codex"
	}
	return "Claude"
}

// nextRun picks the run that waited longest, or says what each one waits for.
// It needs the lock. Runs go one after another.
func (a *App) nextRun(cfg Config, now time.Time, changed *bool) *Task {
	waiting := []*Task{}
	for _, t := range a.tasks {
		if r := t.last(); !t.Pending.IsZero() && !t.Done && !t.Paused && (r == nil || r.Status != "busy") {
			waiting = append(waiting, t)
		}
	}
	if len(waiting) == 0 {
		return nil
	}
	slices.SortStableFunc(waiting, func(x, y *Task) int { return x.Pending.Compare(y.Pending) })
	account := a.account(aiOf(cfg))
	var pick *Task
	for _, t := range waiting {
		l := Limit{}
		if cfg.Settings.AIAuth != "key" { // a key has no such limits
			l = holds(account, t.Wait && !t.Forced)
		}
		if used := int(l.Used); !t.Until.Equal(l.Resets) || t.Limit != l.Name || t.Used != used {
			t.Until, t.Limit, t.Used, *changed = l.Resets, l.Name, used, true
		}
		if l.Name == "" && pick == nil && len(a.taskRuns) == 0 {
			pick = t
		}
	}
	return pick
}

// holds finds the limit that a run has to wait for, which is the last to reset.
func holds(acc Account, careful bool) Limit {
	found := Limit{}
	for _, l := range acc.Limits {
		if !l.Resets.IsZero() && (l.Used >= 100 || careful && l.Used > 80) && l.Resets.After(found.Resets) {
			found = l
		}
	}
	return found
}

// answerTask gives the user's answer to the AI, which then goes on.
func (a *App) answerTask(id, text string) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return errors.New("Write an answer first.")
	}
	// The run belongs to the service, and not to this one request.
	return a.changeTask(id, func(t *Task) error {
		r := t.last()
		if r == nil || r.Status != "question" {
			return errors.New("This question is no longer open.")
		}
		if r.AI != aiOf(a.cfg) {
			return fmt.Errorf("%s asked this. Choose it in Account usage first, or press Run now to start again.", shortName(r.AI))
		}
		r.Status = "busy"
		a.launch(a.taskCtx, *t, clip(text, 4000))
		return nil
	})
}

// launch starts a run on its own. It needs the lock.
func (a *App) launch(ctx context.Context, t Task, said string) {
	if ctx == nil {
		ctx = context.Background()
	}
	ctx, cancel := context.WithCancel(ctx)
	a.taskRuns[t.ID] = cancel
	t.Runs = slices.Clone(t.Runs)
	cfg := a.cfg
	a.working.Add(1)
	a.spawn(func() {
		defer a.working.Done()
		defer cancel()
		r, stopped, until := a.workOn(ctx, cfg, t, said)
		a.mu.Lock()
		delete(a.taskRuns, t.ID)
		a.mu.Unlock()
		// A deleted task has nowhere to keep its result.
		if a.changeTask(t.ID, func(now *Task) error {
			if len(now.Runs) == 0 {
				return nil
			}
			if stopped && said == "" { // it starts again after the limit
				now.Runs = now.Runs[1:]
				now.Pending, now.Until = r.Start, until
				return nil
			}
			now.Runs[0] = r
			return nil
		}) != nil || stopped || ctx.Err() != nil || a.config().Settings.hides("tasks") {
			return
		}
		ai := shortName(r.AI)
		title := map[string]string{"ready": ai + " finished a task", "question": ai + " asks you a question", "failed": ai + " could not finish a task"}[r.Status]
		a.emit("notice", map[string]string{"title": title, "body": t.Title})
	})
}
