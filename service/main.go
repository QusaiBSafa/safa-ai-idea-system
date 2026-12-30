// Command snowd is the background part of Snow. The window starts it and talks
// to it over standard input and output, one JSON message a line. It opens no
// network port, and it stops when the window stops.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"
	"time"
)

type request struct {
	ID     int64           `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

type response struct {
	ID     int64  `json:"id,omitempty"`
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
	Event  string `json:"event,omitempty"`
	Data   any    `json:"data,omitempty"`
}

type params struct {
	ID          string        `json:"id"`
	Text        string        `json:"text"`
	Until       string        `json:"until"`
	Key         string        `json:"key"`
	Service     string        `json:"service"`
	Transition  string        `json:"transition"`
	Repo        string        `json:"repo"`
	Title       string        `json:"title"`
	Description string        `json:"description"`
	Branch      string        `json:"branch"`
	Base        string        `json:"base"`
	Settings    Settings      `json:"settings"`
	Secret      string        `json:"secret"`
	Path        string        `json:"path"`
	Skills      []Skill       `json:"skills"`
	Error       string        `json:"error"`
	Options     ReviewOptions `json:"options"`
	Folder      string        `json:"folder"`
	Indexes     []int         `json:"indexes"`
	Verdict     string        `json:"verdict"`
	Session     sessionFacts  `json:"session"`
	Task        Task          `json:"task"`
	On          bool          `json:"on"`
}

func (a *App) handle(ctx context.Context, method string, raw json.RawMessage) (any, error) {
	if method == "configure" {
		var c Config
		if err := json.Unmarshal(raw, &c); err != nil {
			return nil, err
		}
		a.configure(c)
		return a.state(), nil
	}
	var p params
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, err
		}
	}
	cfg := a.config()
	switch method {
	case "state":
		return a.state(), nil
	case "sync":
		go a.sync(ctx)
		return true, nil
	case "tickets.refresh":
		return true, a.refreshTickets(ctx)
	case "test":
		return a.test(ctx, p)
	case "item.done":
		return true, a.mark(p.ID, time.Time{})
	case "item.snooze":
		until, err := time.Parse(time.RFC3339, p.Until)
		if err != nil {
			return nil, err
		}
		return true, a.mark(p.ID, until)
	case "item.reply":
		return true, a.reply(ctx, p.ID, p.Text)
	case "item.draft":
		i, err := a.item(p.ID)
		if err != nil {
			return nil, err
		}
		dir, err := emptyDir(cfg.DataDir)
		if err != nil {
			return nil, err
		}
		return a.ask(ctx, cfg, dir, draftPrompt(i), false)
	case "fix.suggest": // not for the window: Rust checks the folder first
		answer, err := a.ask(ctx, cfg, p.Path, fixPrompt(p.Error, p.Text, p.Skills), true)
		if err != nil {
			return nil, err
		}
		return parseFix(answer)
	case "session.evaluate": // not for the window: Rust checks the folder first
		return a.evaluate(ctx, cfg, p.Path, p.Key, p.Session)
	case "review.start":
		options := p.Options.checked()
		pr, err := a.startReview(p.ID, options, p.Folder, false)
		if err != nil {
			return nil, err
		}
		go a.runReview(ctx, pr, options) // the answer arrives with a "state" event
		return true, nil
	case "review.ask":
		pr, r, err := a.startTalk(p.ID, p.Text)
		if err != nil {
			return nil, err
		}
		go a.runTalk(ctx, pr, r) // the answer arrives with a "state" event
		return true, nil
	case "review.post":
		return true, a.post(ctx, p.ID, p.Indexes)
	case "review.verdict":
		return true, a.verdict(ctx, p.ID, p.Verdict)
	case "review.clear":
		return true, a.clearReview(p.ID)
	case "task.save":
		return a.saveTask(p.Task)
	case "task.delete":
		return true, a.deleteTask(p.ID)
	case "task.done":
		return true, a.finishTask(p.ID, p.On)
	case "task.snooze":
		until, err := time.Parse(time.RFC3339, p.Until)
		if err != nil {
			return nil, err
		}
		return true, a.snoozeTask(p.ID, until)
	case "task.run":
		return true, a.runTaskNow(p.ID)
	case "task.pause":
		return true, a.pauseTask(p.ID, p.On)
	case "task.answer":
		return true, a.answerTask(p.ID, p.Text)
	case "task.read":
		return true, a.readTask(p.ID)
	case "usage.get":
		return a.readUsage(ctx), nil
	case "pr.create":
		return a.openPR(ctx, p.Repo, p.Title, p.Description, p.Branch, p.Base)
	}

	j, err := a.jira(ctx, cfg)
	if err != nil {
		return nil, err
	}
	switch method {
	case "ticket.get":
		return j.detail(ctx, p.Key)
	case "ticket.comment":
		return true, j.comment(ctx, p.Key, p.Text)
	case "ticket.move":
		return true, j.move(ctx, p.Key, p.Transition)
	case "ticket.attach": // not for the window: it takes a file path
		return true, j.attach(ctx, p.Key, p.Path)
	case "reproduce.prompt", "skills.suggest":
		r, err := a.repo(p.Repo)
		if err != nil {
			return nil, err
		}
		t, err := j.detail(ctx, p.Key)
		if err != nil {
			return nil, err
		}
		if method == "reproduce.prompt" {
			answer, err := a.ask(ctx, cfg, r.Path, reproducePrompt(t), true)
			if err != nil {
				return nil, err
			}
			return parsePrompt(answer)
		}
		answer, err := a.ask(ctx, cfg, r.Path, skillsPrompt(t, p.Skills), true)
		if err != nil {
			return nil, err
		}
		return parseSkillTexts(answer, p.Skills)
	case "workflow.suggest":
		r, err := a.repo(p.Repo)
		if err != nil {
			return nil, err
		}
		t, err := j.detail(ctx, p.Key)
		if err != nil {
			return nil, err
		}
		answer, err := a.ask(ctx, cfg, r.Path, workflowPrompt(t, cfg.Settings.Workflow, a.openComments(p.Key)), true)
		if err != nil {
			return nil, err
		}
		return parsePrompt(answer)
	case "ticket.summary":
		t, err := j.detail(ctx, p.Key)
		if err != nil {
			return nil, err
		}
		dir, err := emptyDir(cfg.DataDir)
		if err != nil {
			return nil, err
		}
		answer, err := a.ask(ctx, cfg, dir, summaryPrompt(t), false)
		if err != nil {
			return nil, err
		}
		lines, err := parseSummary(answer)
		if err != nil {
			return nil, err
		}
		return Summary{lines, t.Version}, nil
	}
	return nil, fmt.Errorf("unknown method %q", method)
}

// test checks a token before the window saves it.
func (a *App) test(ctx context.Context, p params) (string, error) {
	var who interface {
		whoami(context.Context) (string, error)
	}
	var err error
	switch p.Service {
	case "slack":
		who, err = newSlack(a.endpoints.Slack, p.Secret)
	case "jira":
		who, err = newJira(a.endpoints.Atlassian, p.Settings.Jira, p.Secret)
	case "bitbucket":
		who, err = newBitbucket(a.endpoints.Bitbucket, p.Settings.Bitbucket.Email, p.Secret)
	case "github":
		who, err = newGitHub(a.endpoints.GitHub, p.Secret)
	default:
		err = errors.New("unknown service")
	}
	if err != nil {
		return "", err
	}
	return who.whoami(ctx)
}

func serve(in io.Reader, out io.Writer, endpoints Endpoints) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var mu sync.Mutex
	enc := json.NewEncoder(out)
	send := func(r response) {
		mu.Lock()
		defer mu.Unlock()
		enc.Encode(r)
	}
	app := newApp(func(event string, data any) { send(response{Event: event, Data: data}) })
	app.endpoints = endpoints
	go app.run(ctx)
	go app.runTasks(ctx)

	lines := bufio.NewScanner(in)
	lines.Buffer(make([]byte, 64<<10), 16<<20)
	for lines.Scan() {
		var r request
		if json.Unmarshal(lines.Bytes(), &r) != nil {
			continue
		}
		answer := func() {
			result, err := app.handle(ctx, r.Method, r.Params)
			if err != nil {
				send(response{ID: r.ID, Error: err.Error()})
				return
			}
			send(response{ID: r.ID, Result: result})
		}
		if r.Method == "configure" { // keep settings in order
			answer()
		} else {
			go answer()
		}
	}
	// The window closed. Stop the tasks, or their programs would go on alone.
	cancel()
	stopped := make(chan struct{})
	go func() { app.working.Wait(); close(stopped) }()
	select {
	case <-stopped:
	case <-time.After(1500 * time.Millisecond):
	}
}

func main() {
	// Claude Code runs this from a session's hooks.
	if len(os.Args) == 3 && os.Args[1] == "hook" {
		hook(os.Stdin, os.Args[2], time.Now())
		return
	}
	if len(os.Args) == 3 && os.Args[1] == "status" {
		status(os.Stdin, os.Stdout, os.Args[2], time.Now())
		return
	}
	e := defaultEndpoints
	// For automated tests only: use stand-in servers on this computer.
	if os.Getenv("SNOW_TEST") == "1" {
		base := os.Getenv("SNOW_TEST_SERVER")
		e = Endpoints{Slack: base + "/slack", Atlassian: base + "/atlassian", Bitbucket: base + "/bitbucket", GitHub: base + "/github"}
	}
	serve(os.Stdin, os.Stdout, e)
}
