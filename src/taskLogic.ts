import type { Account, Limit, Repo, Settings, Task, TaskRun, Ticket, Usage } from "./api";
import { namesTicket } from "./logic";

const MIN = 60_000;
const DAY = 864e5;
export const isSet = (iso: string) => !!iso && !iso.startsWith("0001");

export const aiName = (ai: string) => (ai === "codex" ? "Codex" : "Claude");
export const accountName = (ai: string) => (ai === "codex" ? "ChatGPT" : "Claude");

export const timeText = (d: Date) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const dayGap = (d: Date, now: Date) => Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY);
export const lower = (text: string) => text.replace(/^(Today|Tomorrow|Yesterday|Next|Last|Every)\b/, (w) => w.toLowerCase());

function dayText(d: Date, now: Date): string {
  const gap = dayGap(d, now);
  if (gap === 0) return "Today";
  if (gap === 1) return "Tomorrow";
  if (gap === -1) return "Yesterday";
  const week = d.toLocaleDateString([], { weekday: "long" });
  if (Math.abs(gap) < 7) return week;
  if (gap === 7) return `Next ${week}`;
  if (gap === -7) return `Last ${week}`;
  return d.toLocaleDateString([], { month: "long", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

/** "Today, 3:00 PM", "Monday, 9:00 AM" or "March 3, 9:00 AM". */
export const whenText = (iso: string, now = new Date()) => (isSet(iso) ? `${dayText(new Date(iso), now)}, ${timeText(new Date(iso))}` : "");

/** "Every weekday at 9:00 AM", or nothing for a task that does not repeat. */
export function everyText(at: string, repeat: Task["repeat"]): string {
  if (!isSet(at) || repeat === "never") return "";
  const d = new Date(at);
  const every = repeat === "week" ? d.toLocaleDateString([], { weekday: "long" }) : repeat;
  return `Every ${every} at ${timeText(d)}`;
}

/** The next time that something happens. */
export const nextAt = (t: Task) => (isSet(t.snooze) && (!isSet(t.at) || t.snooze < t.at) ? t.snooze : t.at);

export type Status = "done" | "question" | "result" | "failed" | "due" | "busy" | "waits" | "queued" | "paused" | "";

export function statusOf(t: Task): Status {
  if (t.done) return "done";
  const run = t.runs[0];
  if (run?.status === "busy") return "busy";
  if (run && !run.seen && run.status === "question") return "question";
  if (isSet(t.pending) && !t.paused) return isSet(t.until) ? "waits" : "queued";
  if (run && !run.seen && run.status === "ready") return "result";
  if (run && !run.seen && run.status === "failed") return "failed";
  if (isSet(t.due)) return "due";
  return t.paused ? "paused" : "";
}

export const needsNow = (t: Task) => ["due", "result", "question", "failed"].includes(statusOf(t));

export function chipOf(t: Task, ai: string, now = new Date()): [string, string] | undefined {
  const by = aiName(t.runs[0]?.ai || ai);
  switch (statusOf(t)) {
    case "due":
      return ["Due now", "wait"];
    case "result":
      return ["Result is ready", "good"];
    case "failed":
      return [`${by} could not finish`, "bad"];
    case "question":
      return [`${by} asks you`, "wait"];
    case "busy":
      return [`${by} is working`, "busy"];
    case "waits":
      return [`Waits until ${resetText(t.until, now)}`, "wait"];
    case "queued":
      return ["Starts soon", "busy"];
    case "paused":
      return ["Paused", "plain"];
  }
}

/** The line under a task's title. */
export function subText(t: Task, ai: string, now = new Date()): string {
  if (t.done) return "Done";
  const every = everyText(t.at, t.repeat);
  if (t.act === "claude") {
    if (statusOf(t)) return every || whenText(t.runs[0]?.start ?? t.at, now);
    return isSet(t.at) ? `${aiName(ai)} runs it, ${lower(whenText(t.at, now))}` : "No time set";
  }
  if (isSet(t.due)) return whenText(t.due, now);
  const at = nextAt(t);
  return isSet(at) ? `Reminder: ${whenText(at, now)}` : "No reminder";
}

export type Filter = "all" | "task" | "note" | "claude";

export function groupsOf(tasks: Task[], filter: Filter, now = new Date()): [string, Task[]][] {
  const kept = tasks.filter((t) => filter === "all" || (filter === "claude" ? t.act === "claude" : t.kind === filter));
  const groupOf = (t: Task) => {
    if (t.done) return "Done";
    if (needsNow(t)) return "Needs you now";
    if (["busy", "waits", "queued"].includes(statusOf(t))) return "Today";
    const at = nextAt(t);
    if (!isSet(at)) return "No reminder";
    return dayGap(new Date(at), now) <= 0 ? "Today" : "Later";
  };
  const key = (t: Task) => (isSet(nextAt(t)) ? nextAt(t) : t.created);
  return ["Needs you now", "Today", "Later", "No reminder", "Done"]
    .map((name): [string, Task[]] => {
      const list = kept.filter((t) => groupOf(t) === name);
      list.sort((a, b) => (name === "Done" ? b.doneAt.localeCompare(a.doneAt) : key(a).localeCompare(key(b))));
      return [name, list];
    })
    .filter(([, list]) => list.length);
}

export function headlines(tasks: Task[], ai: string, now = new Date()): [string, string] {
  if (!tasks.length) return ["My tasks", "Tasks, notes and reminders of your own."];
  const n = tasks.filter(needsNow).length;
  const open = tasks.filter((t) => !t.done);
  const more = open.filter((t) => t.act !== "claude" && !needsNow(t) && isSet(nextAt(t)) && dayGap(new Date(nextAt(t)), now) === 0).length;
  const runs = open.filter((t) => t.act === "claude" && !t.paused).length;
  return [
    n ? `${n} ${n === 1 ? "task needs" : "tasks need"} you now` : "Nothing needs you now",
    `${open.length} open.${more ? ` ${more} more ${more === 1 ? "reminder" : "reminders"} today.` : ""}${runs ? ` ${aiName(ai)} runs ${runs} of them for you.` : ""}`,
  ];
}

export type When = "none" | "hour" | "today" | "tomorrow" | "pick";
export type Form = Pick<Task, "id" | "kind" | "title" | "text" | "repeat" | "act" | "prompt" | "folder" | "may" | "wait"> & {
  mode: "add" | "edit" | "schedule";
  when: When;
  date: string;
  time: string;
};

const two = (n: number) => String(n).padStart(2, "0");
const dateOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const atHour = (now: Date, hour: number, days = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);

/** A good time later today, unless the day is almost over. */
export const laterToday = (now: Date) => [15, 18, 21].map((h) => atHour(now, h)).find((d) => d.getTime() - now.getTime() > 30 * MIN);

export function whens(now: Date): [When, string][] {
  const later = laterToday(now);
  return [
    ["none", "No reminder"],
    ["hour", "In 1 hour"],
    ...(later ? [["today", `Today, ${timeText(later)}`] as [When, string]] : []),
    ["tomorrow", `Tomorrow, ${timeText(atHour(now, 9, 1))}`],
    ["pick", "Pick a time"],
  ];
}

/** The time that the form stands for, or undefined for none. */
export function formTime(f: Form, now: Date): Date | undefined {
  if (f.when === "none") return;
  if (f.when === "hour") return new Date(Math.ceil((now.getTime() + 60 * MIN) / MIN) * MIN);
  if (f.when === "today") return laterToday(now);
  if (f.when === "tomorrow") return atHour(now, 9, 1);
  const d = new Date(`${f.date}T${f.time}`);
  return isNaN(d.getTime()) ? undefined : d;
}

export const blankForm = (kind: Task["kind"], settings: Settings, now = new Date()): Form => ({
  mode: "add", id: "", kind, title: "", text: "", when: "none", date: dateOf(atHour(now, 9, 1)), time: "09:00", repeat: "never",
  act: "remind", prompt: "", folder: settings.repos[0]?.path ?? "", may: "read", wait: true,
});

const promptOf = (t: { title: string; text: string }) => `${t.title.trim().replace(/[.!?]$/, "")}.${t.text.trim() ? ` ${t.text.trim()}` : ""}`;

export function formOf(t: Task, mode: "edit" | "schedule", settings: Settings, now = new Date()): Form {
  const at = nextAt(t);
  const has = isSet(at) && new Date(at) > now;
  const d = has ? new Date(at) : atHour(now, 9, 1);
  const claude = mode === "schedule" || t.act === "claude";
  return {
    mode, id: t.id, kind: t.kind, title: t.title, text: t.text, repeat: t.repeat, date: dateOf(d), time: `${two(d.getHours())}:${two(d.getMinutes())}`,
    when: has ? "pick" : mode === "schedule" || t.act === "claude" ? "tomorrow" : "none",
    act: claude ? "claude" : "remind",
    prompt: t.prompt || promptOf(t),
    // A task that Claude never did has no folder of its own yet.
    folder: t.act === "claude" || t.folder ? t.folder : (settings.repos[0]?.path ?? ""),
    may: t.may === "edit" ? "edit" : "read",
    wait: t.act === "claude" ? t.wait : true,
  };
}

/** The form after the user lets the AI do the task. */
export const letAI = (f: Form): Form => ({ ...f, act: "claude", prompt: f.prompt.trim() ? f.prompt : f.title.trim() ? promptOf(f) : "" });

/** Why the form can't be saved yet, or nothing. */
export function formProblem(f: Form, now: Date): string {
  const at = formTime(f, now);
  if (!f.title.trim()) return "Write a title first.";
  if (f.when !== "none" && !at) return "Choose a date and a time.";
  if (at && at.getTime() <= now.getTime() && f.repeat === "never") return "This time has passed. Choose a later one.";
  if (f.act === "claude" && !at) return "Choose a time first.";
  return "";
}

/** What Snow will do, in words. */
export function formSummary(f: Form, ai: string, now: Date): string {
  const at = formTime(f, now);
  if (!at || formProblem(f, now) === "This time has passed. Choose a later one.") return "";
  const iso = at.toISOString();
  const every = everyText(iso, f.repeat);
  const day = dayText(at, now);
  const on = lower(["Today", "Tomorrow"].includes(day) || day.startsWith("Next ") ? day : `on ${day}`);
  const when = every ? lower(every) : `${on} at ${timeText(at)}`;
  const name = aiName(ai);
  if (f.act !== "claude") return `Snow reminds you ${when}.`;
  return `${name} does this ${when}.${every ? ` The first run is ${on}.` : ""} If Snow is closed then, it runs when you next open Snow. ${name} never pushes code or posts messages by itself.`;
}

export const folderName = (repos: Repo[], path: string) => repos.find((r) => r.path === path)?.name ?? (path ? path.split(/[\\/]/).at(-1)! : "No project folder");

/** The line under the schedule of a task that the AI does. */
export function nextText(t: Task, repos: Repo[], now = new Date()): string {
  if (t.paused) return "Paused. It does not run until you turn it on again.";
  const where = t.folder ? `In ${folderName(repos, t.folder)}.` : "Without a project folder.";
  return `${where} ${isSet(t.at) ? `Next run: ${lower(whenText(t.at, now))}.` : "No next run."}`;
}

export function runMeta(r: TaskRun, now = new Date()): string {
  const min = Math.max(1, Math.round((Date.parse(r.end) - Date.parse(r.start)) / MIN));
  return `${whenText(r.start, now)}. Took ${min} ${min === 1 ? "minute" : "minutes"}${r.tokens ? `, ${tokens(r.tokens)} tokens` : ""}.`;
}

/** "184k", "1.2M" or "640". */
export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  return `${(n / 1e6).toFixed(n < 9_950_000 ? 1 : 0)}M`;
}

/** When a limit resets: a time today, or else a day. */
export function resetText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const gap = dayGap(d, now);
  if (gap <= 0) return timeText(d);
  // Less than a day away, the time says more than the name of the day.
  if (d.getTime() - now.getTime() < DAY) return `tomorrow, ${timeText(d)}`;
  return dayText(d, now);
}

export function limitView(l: Limit, now = new Date()): { width: number; text: string; tone: "" | "high" | "full" } {
  const used = Math.min(100, Math.round(l.used));
  const resets = isSet(l.resets) ? `, resets ${resetText(l.resets, now)}` : "";
  if (used >= 100) return { width: 100, text: `Limit reached${resets}`, tone: "full" };
  return { width: used, text: `${used}% used${resets}`, tone: used >= 80 ? "high" : "" };
}

/** The limit that stops an account now. The last to reset counts. */
export const fullLimit = (a?: Account) =>
  a?.limits.filter((l) => l.used >= 100 && isSet(l.resets)).sort((x, y) => Date.parse(y.resets) - Date.parse(x.resets))[0];

export const accountOf = (u: Usage | undefined, ai: string) => u?.accounts.find((a) => a.ai === ai);

/** Why a run waits, in words. */
export function waitText(t: Task, ai: string, now = new Date()): string {
  const which = t.limit === "Weekly limit" ? "weekly limit" : "5-hour limit";
  const name = accountName(ai);
  const why = t.used >= 100 ? `${name} reached its ${which}.` : `You have used ${t.used}% of the ${which} of ${name}.`;
  return `${why} The ${lower(whenText(t.pending, now)).replace(/^today, /, "")} run starts when the limit resets.`;
}

/** An open ticket that a task names. */
export const ticketIn = (t: Task, tickets: Ticket[]) => tickets.find((x) => namesTicket(`${t.title}\n${t.text}`, x.key))?.key;

export const placeOf = (t: { id: string }) => `task_${t.id}`;

/** What the AI is told when a talk about a task starts. */
export function talkPrompt(t: Task, about?: TaskRun): string {
  const parts = [`Help me with this ${t.kind}: ${t.title.trim()}`, t.text.trim()];
  if (t.act === "claude" && t.prompt.trim()) parts.push(`What I scheduled:\n${t.prompt.trim()}`);
  if (about?.status === "ready") parts.push(`Your last result, ${lower(whenText(about.start))}: ${about.head}\n${about.items.map((i) => `- ${[i.title, i.detail].filter(Boolean).join(": ")}`).join("\n")}`);
  if (about?.question) parts.push(`You asked me: ${about.question.text}\n${about.question.why}`);
  parts.push("Read it, and ask me what I would like to do first.");
  return parts.filter(Boolean).join("\n\n");
}
