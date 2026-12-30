import { invoke } from "@tauri-apps/api/core";

export type ServiceName = "slack" | "jira" | "bitbucket" | "github" | "claude" | "codex";
export type Message = { by: string; at: string; text: string; mine: boolean };
export type Item = {
  id: string;
  group: "reply" | "fix" | "review" | "news";
  source: "slack" | "jira" | "bitbucket" | "github";
  who: string;
  where: string;
  ask: string;
  why: string;
  url: string;
  ticket: string;
  at: string;
  messages: Message[];
  canReply: boolean;
};
export type Ticket = { key: string; title: string; status: string; category: string; url: string; updated: string };
export type TicketDetail = Ticket & { description: string; comments: Message[]; transitions: { id: string; name: string }[]; version: string };
export type PullRequest = {
  host: "bitbucket" | "github";
  repo: string;
  number: number;
  title: string;
  url: string;
  branch: string;
  state: "open" | "merged";
  build: "passed" | "failed" | "running" | "none";
  approvals: number;
  reviewers: number;
  waitingFor: string[];
  conflicts: "yes" | "no" | "unknown";
  comments: (Message & { id: string; path: string })[];
  tickets: string[];
  mine: boolean;
  base: string;
  author: string;
  updated: string;
  reviewWanted: boolean;
  indirect: boolean;
  draft: boolean;
  added: number;
  removed: number;
  files: number;
};
export type Finding = { severity: "serious" | "small"; path: string; line: number; comment: string; posted: boolean };
/** A question about a review. It waits while it has no answer and no error. */
export type Turn = { question: string; answer: string; error: string; newer: boolean };
export type Review = {
  status: "busy" | "ready" | "failed";
  auto: boolean;
  as: "terminal" | "comments";
  summary: string;
  decision: string;
  findings: Finding[];
  cut: boolean;
  verdict: "" | "approve" | "request_changes";
  error: string;
  at: string;
  /** Missing in reviews from before questions could be asked. */
  talk?: Turn[] | null;
  /** The commit that was reviewed. */
  head?: string;
  folder?: string;
  /** The code around the changes that the AI could read. Missing in older reviews. */
  read?: "branch" | "base" | "";
};
export type ReviewOptions = { model: string; effort: string; show: string; prompt: string };
export type Task = {
  id: string;
  kind: "task" | "note";
  title: string;
  text: string;
  created: string;
  done: boolean;
  doneAt: string;
  /** The next time. A time that is not set starts with "0001". */
  at: string;
  repeat: "never" | "day" | "weekday" | "week";
  /** "claude" is the AI that the user chose, also when that is Codex. */
  act: "remind" | "claude";
  snooze: string;
  /** The reminder that came and has no answer yet. */
  due: string;
  prompt: string;
  folder: string;
  may: "read" | "edit";
  wait: boolean;
  paused: boolean;
  /** The time of a run that has not started, and the limit it waits for. */
  pending: string;
  until: string;
  limit: string;
  used: number;
  /** Newest first. */
  runs: TaskRun[];
};
export type TaskRun = {
  start: string;
  end: string;
  status: "busy" | "ready" | "question" | "failed" | "moved";
  head: string;
  items: { title: string; detail: string }[];
  question: { text: string; why: string; options: string[] } | null;
  error: string;
  seen: boolean;
  tokens: number;
  ai: string;
  session: string;
  path: string;
  branch: string;
};
export type Limit = { name: string; used: number; resets: string };
export type Account = { ai: string; plan: string; limits: Limit[]; at: string; signedIn: boolean };
export type SessionUse = { input: number; cache: number; output: number; total: number; memory: number };
export type Usage = {
  accounts: Account[];
  today: number;
  groups: { name: string; count: number; unit: string; tokens: number }[];
  /** By the id of the session, and by the key of the ticket. */
  sessions: Record<string, SessionUse>;
  tickets: Record<string, number>;
};
export type State = {
  items: Item[];
  tickets: Ticket[];
  prs: PullRequest[];
  errors: Record<string, string>;
  lastSync: string;
  ticketsAt: string;
  nextSync: string;
  syncing: boolean;
  reviews: Record<string, Review>;
  autoLog: { number: number; title: string; result: string; at: string }[];
  tasks: Task[];
};
export type Repo = { path: string; name: string; base: string; remote: string };
export type Settings = {
  ai: "claude" | "codex";
  /** How to pay for the AI in use. The other AI has its own way. */
  aiAuth: "plan" | "key";
  otherAuth: "plan" | "key";
  schedule: "often" | "hourly" | "daily" | "manual";
  dailyAt: string;
  autoSwitch: boolean;
  jira: { url: string; email: string };
  bitbucket: { url: string; email: string };
  repos: Repo[];
  review: ReviewOptions;
  autoReview: AutoReview;
  hidden: Hideable[];
  /** What the user wants in each suggested workflow. */
  workflow: string;
  /** The folders chosen for reviews, by "host:owner/name". */
  reviewFolders: Record<string, string>;
};
/** What the user can switch off in Settings: screens, tabs of a ticket, and the usage bar. */
export type Hideable = "catchup" | "tickets" | "reviews" | "tasks" | "trees" | "work" | "changes" | "files" | "output" | "evals" | "bar";
export type AutoReview = {
  on: boolean;
  after: "wait" | "comment" | "decide";
  maxLines: number;
  requestWhen: "serious" | "any" | "never";
  rules: { name: string; on: boolean }[];
  prompt: string;
  model: string;
  effort: string;
  repos: string[];
  skipDrafts: boolean;
};
/** A prompt to run, and the name of its terminal. */
export type Step = { name: string; prompt: string };
export type Work = {
  /** The suggested workflow, and whether the user changed it. */
  prompt?: string;
  promptEdited?: boolean;
  /** `version` is the one of the ticket that was read. */
  summary?: { lines: string[]; version: string };
  /** The prompt that reproduces the issue, and the last session that ran it. */
  reproduce?: string;
  reproduceSession?: string;
  /** Texts to send with skills, by skill name. */
  skills?: Record<string, string>;
  /** Errors and failed checks that were fixed, and the file each fix was saved in. */
  fixed?: Record<string, string>;
  path?: string;
  /** A closed worktree is kept on disk, but no longer listed as open. */
  closed?: boolean;
  repo?: string;
  branch?: string;
  title?: string;
};
export type Worktree = { repo: string; path: string; branch: string; main: boolean };
export type GitStatus = { branch: string; ahead: number; changed: number; pushed: boolean };
export type Changed = { path: string; old: string; kind: string; added: number; removed: number; binary: boolean };
export type Against = "base" | "commit";
export type Found = { path: string; line: number; text: string };
export type Skill = { name: string; description: string; group: "repo" | "global" };
/** `session` is empty for a file of the worktree `tree`, and the other way round. */
export type Output = { session: string; tree: string; file: string; kind: "shot" | "doc"; title: string; caption: string; from: string; at: number };
export type Report = {
  running: boolean;
  progress: { done: boolean; text: string }[];
  result: { happened: boolean; summary: string; screenshots: number } | null;
};
export type Problem = { key: string; title: string; chip: string; log: string; count: number; at: number };
export type Check = { id: string; result: "pass" | "partly" | "fail" | "none"; reason: string; evidence: string };
export type Eval = { status: "busy" | "ready" | "failed"; at: number; summary: string; checks: Check[]; error: string };
/** A Claude step, how it went, and whether it can be told something now. */
export type Session = {
  id: string;
  name: string;
  startedAt: number;
  running: boolean;
  asking: boolean;
  eval: Eval | null;
  /** Claude did more after it was evaluated. */
  stale: boolean;
  /** There is something to evaluate. */
  ready: boolean;
  problems: Problem[];
  ai: string;
  path: string;
  /** What the user asked last. */
  about: string;
};
export type Fix = { why: string; file: string; old: string; new: string; note: string };
export type Boot = {
  settings: Settings;
  connected: ServiceName[];
  tools: string[];
  work: Record<string, Work>;
  state: State;
  problem: string | null;
  /** The folder for tasks that belong to no project. */
  tasksDir: string;
};

export const service = <T = unknown>(method: string, params: Record<string, unknown> = {}) => invoke<T>("service", { method, params });

export const api = {
  boot: () => invoke<Boot>("boot"),
  setPreferences: ({ ai, aiAuth, otherAuth, schedule, dailyAt, autoSwitch, hidden, workflow, reviewFolders }: Settings) =>
    invoke("set_preferences", { preferences: { ai, aiAuth, otherAuth, schedule, dailyAt, autoSwitch, hidden, workflow, reviewFolders } }),
  setReview: (review: ReviewOptions) => invoke("set_review", { review }),
  setAutoReview: (autoReview: AutoReview) => invoke("set_auto_review", { autoReview }),
  connect: (name: ServiceName, secret: string, url = "", email = "") => invoke<string>("connect", { service: name, secret, url, email }),
  disconnect: (name: ServiceName) => invoke("disconnect", { service: name }),
  addRepo: (path: string) => invoke<Repo>("add_repo", { path }),
  removeRepo: (path: string) => invoke("remove_repo", { path }),
  saveWork: (ticket: string, value: Work) => invoke("save_work", { ticket, value }),
  branches: (repo: string) => invoke<string[]>("branches", { repo }),
  worktrees: () => invoke<Worktree[]>("worktrees"),
  createWorktree: (repo: string, ticket: string, base: string, branch: string) =>
    invoke<Worktree>("create_worktree", { repo, ticket, base, branch }),
  removeWorktree: (path: string) => invoke("remove_worktree", { path }),
  gitStatus: (path: string) => invoke<GitStatus>("git_status", { path }),
  gitDiff: (path: string) => invoke<string>("git_diff", { path }),
  gitPush: (path: string) => invoke("git_push", { path }),
  changedFiles: (path: string, against: Against) => invoke<Changed[]>("changed_files", { path, against }),
  fileDiff: (path: string, file: string, against: Against) => invoke<string>("file_diff", { path, file, against }),
  listFiles: (path: string) => invoke<string[]>("list_files", { path }),
  readFile: (path: string, file: string) => invoke<string>("read_file", { path, file }),
  findSymbols: (path: string, query: string) => invoke<Found[]>("find_symbols", { path, query }),
  openInEditor: (path: string, file: string) => invoke("open_in_editor", { path, file }),
  listSkills: (path: string) => invoke<Skill[]>("list_skills", { path }),
  listOutputs: (ticket: string, tree?: string) => invoke<Output[]>("list_outputs", { ticket, tree }),
  readOutput: (ticket: string, o: Output) => invoke<string>("read_output", { ticket, session: o.session, tree: o.tree, file: o.file }),
  sessionReport: (ticket: string, session: string) => invoke<Report>("session_report", { ticket, session }),
  openOutputFolder: (ticket: string, o: Output) => invoke("open_output_folder", { ticket, session: o.session, tree: o.tree, file: o.file }),
  attachOutput: (ticket: string, o: Output) => invoke("attach_output", { ticket, session: o.session, tree: o.tree, file: o.file }),
  listSessions: (ticket: string) => invoke<Session[]>("list_sessions", { ticket }),
  evaluateSession: (ticket: string, session: string) => invoke("evaluate_session", { ticket, session }),
  suggestFix: (path: string, error: string) => invoke<Fix>("suggest_fix", { path, error }),
  saveFix: (path: string, f: Fix) => invoke("save_fix", { path, file: f.file, old: f.old, new: f.new }),
  undoFix: (path: string, file: string) => invoke("undo_fix", { path, file }),
  typeInTerminal: (id: number, text: string) => invoke("term_write", { id, text }),
  openLink: (url: string) => invoke("open_link", { url }),
};
