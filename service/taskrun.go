package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode"
)

// workOn lets the AI do a task once, or go on after the user's answer. It says
// whether a limit of the plan stopped it, and until when.
func (a *App) workOn(ctx context.Context, cfg Config, t Task, said string) (TaskRun, bool, time.Time) {
	r := t.Runs[0]
	fail := func(err error) (TaskRun, bool, time.Time) {
		r.Status, r.Error, r.End, r.Seen = "failed", err.Error(), a.now().UTC(), false
		return r, false, time.Time{}
	}
	edit := t.May == "edit"
	if said == "" {
		dir, branch, err := a.taskFolder(ctx, cfg, t)
		if err != nil {
			return fail(err)
		}
		r.Path, r.Branch = dir, branch
	}
	o := askOptions{dir: r.Path, limit: taskLimit, task: &taskRun{edit: edit}}
	prompt := taskPrompt(t, edit)
	if said != "" {
		r.Talk = append(r.Talk, Turn{Question: r.Question.Text, Answer: said})
	}
	if r.AI == "claude" && r.Session != "" {
		o.task.resume, prompt = r.Session, "My answer: "+said+"\n\nGo on with the task. "+taskForm
	} else {
		o.task.session = newUUID()
		for _, q := range r.Talk { // Codex starts again, and hears what was said
			prompt += "\nYou worked on this before, and your changes are still there. You asked: " + q.Question + "\nMy answer: " + q.Answer + "\n"
		}
	}
	began := a.now()
	got, err := a.runAI(ctx, cfg, prompt, o)
	if got.session != "" {
		r.Session = got.session
	}
	if o.task.resume != "" {
		// Claude Code counts a continued session from its start.
		if file := claudeTranscript(r.Session); file != "" {
			got.tokens, _ = readClaude(map[string]*transcript{file: {messages: map[string]used{}}}, began)
		}
	}
	r.Tokens += got.tokens.total()
	a.spend(cfg, t.Title, "run", got)
	r.End, r.Seen = a.now().UTC(), false
	if got.stopped {
		until := got.until
		if !until.After(a.now()) {
			until = a.now().Add(time.Hour)
		}
		a.limitReached(cfg, got.ai, until)
		if said == "" {
			a.dropEmptyTree(cfg, t, &r)
			return r, true, until
		}
		r.Status, r.Talk = "question", r.Talk[:len(r.Talk)-1] // the user can answer again later
		return r, true, until
	}
	if ctx.Err() == context.Canceled {
		return fail(errors.New("Snow closed while this was running."))
	}
	if err != nil {
		r, _, _ = fail(err)
		a.dropEmptyTree(cfg, t, &r)
		return r, false, time.Time{}
	}
	r.Status, r.Head, r.Items, r.Question = parseTask(got.text)
	if r.Status == "ready" {
		a.dropEmptyTree(cfg, t, &r)
	}
	return r, false, time.Time{}
}

// limitReached makes sure that the account shows the limit that stopped a run,
// also when the AI did not say which one it was. Or runs would start again at once.
func (a *App) limitReached(cfg Config, ai string, until time.Time) {
	a.usage.mu.Lock()
	defer a.usage.mu.Unlock()
	acc := a.usage.accounts[ai]
	for _, l := range acc.Limits {
		if l.Used >= 100 && l.Resets.After(a.now()) {
			return
		}
	}
	name := fiveHours
	if until.Sub(a.now()) > 5*time.Hour {
		name = weekly
	}
	a.usage.heard(ai, "", []Limit{{Name: name, Used: 100, Resets: until.UTC()}}, a.now().Add(time.Millisecond))
	a.usage.save(cfg.DataDir, a.now())
}

// tasksDir is the folder for tasks without a project.
func tasksDir(dataDir string) string { return filepath.Join(dataDir, "tasks") }

// taskFolder finds or makes the folder that a run works in.
func (a *App) taskFolder(ctx context.Context, cfg Config, t Task) (dir, branch string, err error) {
	if t.Folder == "" {
		dir = tasksDir(cfg.DataDir)
		return dir, "", os.MkdirAll(dir, 0o700)
	}
	repo, err := a.repo(t.Folder)
	if err != nil {
		return "", "", err
	}
	if t.May != "edit" {
		if info, err := os.Stat(repo.Path); err != nil || !info.IsDir() {
			return "", "", errors.New("The folder of this repository was not found.")
		}
		return repo.Path, "", nil
	}
	if repo.Base == "" || strings.HasPrefix(repo.Base, "-") {
		return "", "", errors.New("This repository has no main branch to start from.")
	}
	name := slug(t.Title) + "-" + a.now().Local().Format("0102-1504")
	branch = "task/" + name
	dir = filepath.Join(filepath.Dir(repo.Path), filepath.Base(repo.Path)+"-worktrees", "task-"+name)
	if _, err := os.Stat(dir); err == nil {
		return "", "", errors.New("The folder " + dir + " is there already. Try again in a minute.")
	}
	runGit(ctx, repo.Path, "fetch", "--quiet", "origin", repo.Base) // offline, what is here is used
	err = runGit(ctx, repo.Path, "worktree", "add", "--quiet", "--no-track", "-b", branch, dir, "refs/remotes/origin/"+repo.Base)
	if err != nil {
		err = runGit(ctx, repo.Path, "worktree", "add", "--quiet", "--no-track", "-b", branch, dir, "refs/heads/"+repo.Base)
	}
	return dir, branch, err
}

func slug(title string) string {
	words := strings.FieldsFunc(strings.ToLower(title), func(r rune) bool { return r > unicode.MaxASCII || !unicode.IsLetter(r) && !unicode.IsDigit(r) })
	s := strings.Join(words[:min(len(words), 5)], "-")
	s = strings.Trim(s[:min(len(s), 40)], "-")
	if s == "" {
		return "work"
	}
	return s
}

func gitText(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	hideWindow(cmd)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), err
}

// dropEmptyTree removes the worktree of a run that changed nothing. When there
// is any doubt, it stays.
func (a *App) dropEmptyTree(cfg Config, t Task, r *TaskRun) {
	if r.Branch == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	changes, err := gitText(ctx, r.Path, "status", "--porcelain")
	if err != nil || changes != "" {
		return
	}
	// A commit that is on no other branch is work of this run.
	own, err := gitText(ctx, r.Path, "rev-list", "--count", "HEAD", "--not", "--exclude="+r.Branch, "--branches", "--remotes")
	if err != nil || own != "0" {
		return
	}
	if runGit(ctx, t.Folder, "worktree", "remove", r.Path) == nil {
		runGit(ctx, t.Folder, "branch", "-D", r.Branch)
		// Claude Code finds a session only from the folder it ran in, which is gone.
		r.Branch, r.Path, r.Session = "", t.Folder, ""
	}
}

const taskForm = `When you are finished, return only JSON: {"state":"done","headline":"the result in at most 8 words","findings":[{"title":"...","detail":"one or two plain sentences"}]}. Use an empty list when there is nothing more to say. ` +
	`Only when you cannot go on without a decision of mine, return {"state":"question","question":"...","why":"what you did so far, and why you ask","options":["Yes, ...","No, ..."]} instead, with two or three short answers that I can choose from.`

func taskPrompt(t Task, edit bool) string {
	var b strings.Builder
	b.WriteString("Do this task for me. I am not at the computer, so work by yourself until it is finished.\n\n")
	b.WriteString("Task: " + t.Title + "\n" + t.Prompt + "\n\n")
	if edit {
		b.WriteString("You are in a new worktree with a branch of its own. Change files only there, and commit what works. Read CLAUDE.md or AGENTS.md first, if there is one. ")
	} else {
		b.WriteString("Only read, and change nothing. ")
	}
	b.WriteString("Do not push, open pull requests or post messages. If a command is refused, go on without it, and say in the result what you could not do.\n")
	for _, r := range t.Runs[1:] {
		if r.Status == "ready" {
			b.WriteString("\nYou did this before, at " + r.Start.Local().Format("Monday, January 2, 15:04") + ". Your result was: " + r.Head + "\n")
			for _, p := range r.Items[:min(len(r.Items), 20)] {
				b.WriteString("- " + p.Title + ": " + clip(p.Detail, 300) + "\n")
			}
			break
		}
	}
	b.WriteString("\n" + taskForm + "\n")
	return b.String()
}

// parseTask reads the result. An answer in another form is shown as it is.
func parseTask(text string) (status, head string, items []Point, q *Question) {
	items = []Point{}
	var m struct {
		State    string   `json:"state"`
		Headline string   `json:"headline"`
		Findings []Point  `json:"findings"`
		Question string   `json:"question"`
		Why      string   `json:"why"`
		Options  []string `json:"options"`
	}
	from, to := strings.Index(text, `{`), strings.LastIndex(text, "}")
	if from >= 0 && to > from && json.Unmarshal([]byte(text[from:to+1]), &m) == nil {
		if m.State == "question" && strings.TrimSpace(m.Question) != "" {
			q = &Question{Text: clip(m.Question, 500), Why: clip(m.Why, 2000), Options: []string{}}
			for _, o := range m.Options[:min(len(m.Options), 4)] {
				if o = clip(strings.TrimSpace(o), 100); o != "" {
					q.Options = append(q.Options, o)
				}
			}
			return "question", "", items, q
		}
		if strings.TrimSpace(m.Headline) != "" {
			for _, p := range m.Findings[:min(len(m.Findings), 50)] {
				p.Title, p.Detail = clip(strings.TrimSpace(p.Title), 300), clip(strings.TrimSpace(p.Detail), 4000)
				if p.Title != "" || p.Detail != "" {
					items = append(items, p)
				}
			}
			return "ready", clip(strings.TrimSpace(m.Headline), 120), items, nil
		}
	}
	return "ready", "Finished", append(items, Point{Detail: clip(text, 20_000)}), nil
}
