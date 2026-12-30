package main

import (
	"slices"
	"time"
)

// Settings holds everything that is safe to keep in a plain file.
type Settings struct {
	AI        string `json:"ai"`       // "claude" or "codex"
	AIAuth    string `json:"aiAuth"`   // "plan" or "key"
	Schedule  string `json:"schedule"` // "often", "hourly", "daily" or "manual"
	DailyAt   string `json:"dailyAt"`  // "09:00"
	Jira      Site   `json:"jira"`
	Bitbucket Site   `json:"bitbucket"`
	Repos     []Repo `json:"repos"`

	Review     ReviewOptions `json:"review"`
	AutoReview AutoReview    `json:"autoReview"`

	// Hidden lists what the user switched off, such as "reviews" or "evals".
	Hidden []string `json:"hidden"`
	// Workflow is what the user wants in each suggested workflow, in their words.
	Workflow string `json:"workflow"`
	// ReviewFolders are the folders that the user chose for reviews, by
	// "host:owner/name". Others are found by their remote.
	ReviewFolders map[string]string `json:"reviewFolders"`
}

func (s Settings) hides(name string) bool { return slices.Contains(s.Hidden, name) }

type Site struct {
	URL   string `json:"url"`
	Email string `json:"email"`
}

type Repo struct {
	Path   string `json:"path"`
	Name   string `json:"name"`
	Base   string `json:"base"`
	Remote string `json:"remote"` // the URL of the "origin" remote
}

// Secrets come from the system keychain. The service keeps them in memory only.
type Secrets struct {
	Slack     string `json:"slack"`
	Jira      string `json:"jira"`
	Bitbucket string `json:"bitbucket"`
	GitHub    string `json:"github"`
	AI        string `json:"ai"`
}

type Config struct {
	Settings Settings          `json:"settings"`
	Secrets  Secrets           `json:"secrets"`
	DataDir  string            `json:"dataDir"`
	Tools    map[string]string `json:"tools"` // full paths of "claude" and "codex"
	Path     string            `json:"path"`  // PATH for programs the service starts
}

const (
	GroupReply  = "reply"
	GroupFix    = "fix"
	GroupReview = "review"
	GroupNews   = "news"
)

type Message struct {
	By   string    `json:"by"`
	At   time.Time `json:"at"`
	Text string    `json:"text"`
	Mine bool      `json:"mine"`
}

// Item is one line in the catch-up list.
type Item struct {
	ID       string    `json:"id"`
	Group    string    `json:"group"`
	Source   string    `json:"source"` // "slack", "jira", "bitbucket" or "github"
	Who      string    `json:"who"`
	Where    string    `json:"where"`
	Ask      string    `json:"ask"`
	Why      string    `json:"why"`
	URL      string    `json:"url"`
	Ticket   string    `json:"ticket"`
	At       time.Time `json:"at"`
	Messages []Message `json:"messages"`
	CanReply bool      `json:"canReply"`

	// Where a reply goes.
	Channel string `json:"channel,omitempty"`
	Thread  string `json:"thread,omitempty"`
}

type Ticket struct {
	Key      string    `json:"key"`
	Title    string    `json:"title"`
	Status   string    `json:"status"`
	Category string    `json:"category"` // "new", "indeterminate" or "done"
	URL      string    `json:"url"`
	Updated  time.Time `json:"updated"`
}

type TicketDetail struct {
	Ticket
	Description string       `json:"description"`
	Comments    []Message    `json:"comments"`
	Transitions []Transition `json:"transitions"`
	// Version changes with the text and the comments, not with the status.
	Version string `json:"version"`
}

type Transition struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type PullRequest struct {
	Host       string      `json:"host"` // "bitbucket" or "github"
	Repo       string      `json:"repo"` // "owner/name"
	Number     int         `json:"number"`
	Title      string      `json:"title"`
	URL        string      `json:"url"`
	Branch     string      `json:"branch"`
	Base       string      `json:"base"`
	Author     string      `json:"author"`
	Mine       bool        `json:"mine"`
	State      string      `json:"state"` // "open" or "merged"
	Build      string      `json:"build"` // "passed", "failed", "running" or "none"
	Approvals  int         `json:"approvals"`
	Reviewers  int         `json:"reviewers"`
	WaitingFor []string    `json:"waitingFor"`
	Conflicts  string      `json:"conflicts"` // "yes", "no" or "unknown"
	Comments   []PRComment `json:"comments"`
	Tickets    []string    `json:"tickets"`
	Updated    time.Time   `json:"updated"`

	ReviewWanted bool `json:"reviewWanted"`
	// Indirect: it waits for you, but nobody has just asked you by name. A team
	// was asked, or you only commented. Auto review leaves these alone.
	Indirect bool   `json:"indirect"`
	Draft    bool   `json:"draft"`
	Head     string `json:"head"` // the latest commit
	Added    int    `json:"added"`
	Removed  int    `json:"removed"`
	Files    int    `json:"files"`
}

type PRComment struct {
	Message
	ID     string `json:"id"`
	Path   string `json:"path"`
	thread string
}

// State is what the window draws.
type State struct {
	Items     []Item            `json:"items"`
	Tickets   []Ticket          `json:"tickets"`
	PRs       []PullRequest     `json:"prs"`
	Errors    map[string]string `json:"errors"`
	LastSync  time.Time         `json:"lastSync"`
	TicketsAt time.Time         `json:"ticketsAt"`
	NextSync  time.Time         `json:"nextSync"`
	Syncing   bool              `json:"syncing"`

	Reviews map[string]*Review `json:"reviews"`
	AutoLog []AutoDone         `json:"autoLog"`
	Tasks   []Task             `json:"tasks"`
}
