import type { Item, PullRequest, Repo, Review, ReviewOptions, Session, Settings, State, AutoReview, Ticket, Worktree } from "./api";

const never = (iso: string) => !iso || iso.startsWith("0001");

export function ago(iso: string, now = Date.now()): string {
  if (never(iso)) return "";
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  if (min < 1) return "now";
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? "1 day" : `${d} days`;
}

export function clock(iso: string, now = new Date()): string {
  if (never(iso)) return "";
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return time;
  if (days === -1) return `yesterday, ${time}`;
  if (days === 1) return `tomorrow, ${time}`;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}

export function checkText(lastSync: string, nextSync: string): string {
  const last = never(lastSync) ? "Not checked yet." : `Checked at ${clock(lastSync)}.`;
  const next = never(nextSync) ? "Snow checks when you press Check now." : Date.parse(nextSync) <= Date.now() ? "" : `Next check at ${clock(nextSync)}.`;
  return `${last} ${next}`.trim();
}

export const needsYou = (items: Item[]) => items.filter((i) => i.group !== "news").length;

export function headline(items: Item[]): string {
  const n = needsYou(items);
  return n === 0 ? "Nobody is waiting on you" : n === 1 ? "1 thing needs you" : `${n} things need you`;
}

/** The open pull request of a ticket, or else its latest merged one. */
export function prFor(prs: PullRequest[], key: string): PullRequest | undefined {
  const own = prs.filter((p) => p.tickets.includes(key));
  return own.find((p) => p.state === "open" && p.mine) ?? own.find((p) => p.state === "open") ?? own[0];
}

/** Matches PAY-48 in "feature/PAY-48-x", but not in "feature/PAY-482-x". */
export function namesTicket(text: string, key: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${key.replace(/[^a-z0-9-]/gi, "")}($|[^0-9])`, "i").test(text);
}

export function worktreeFor(trees: Worktree[], key: string, saved?: string): Worktree | undefined {
  return trees.find((w) => !w.main && w.path === saved) ?? trees.find((w) => !w.main && namesTicket(w.branch, key));
}

/** The worktree a ticket is working in. A closed one does not count. */
export function openTree(trees: Worktree[], key: string, work?: { path?: string; closed?: boolean }): Worktree | undefined {
  return work?.closed ? undefined : worktreeFor(trees, key, work?.path);
}

export function branchName(t: Ticket): string {
  const words = t.title
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .toLowerCase()
    .split(/[\s_-]+/)
    .filter(Boolean)
    .slice(0, 5)
    .join("-");
  return `feature/${t.key}${words ? "-" + words : ""}`;
}

export function nextFor(t: Ticket, items: Item[], pr?: PullRequest, tree?: Worktree): string {
  const own = items.filter((i) => i.ticket === t.key);
  if (pr?.state === "open" && pr.mine && pr.build === "failed") return "Fix the build";
  if (pr?.state === "open" && pr.conflicts === "yes") return "Resolve conflicts";
  const reply = own.find((i) => i.group === "reply");
  if (reply) return `Reply to ${reply.who}`;
  if (own.some((i) => i.group === "review")) return "Review";
  if (pr?.state === "merged") return "Close the ticket";
  if (pr && pr.reviewers > 0 && pr.approvals >= pr.reviewers && pr.build !== "running") return "Merge";
  if (pr) return "";
  return tree ? "Open a pull request" : t.category === "new" ? "Start" : "";
}

export function prLabel(pr?: PullRequest): { text: string; tone: string } {
  if (!pr) return { text: "No pull request", tone: "" };
  const n = `#${pr.number}`;
  if (pr.state === "merged") return { text: `${n}, merged`, tone: "good" };
  if (pr.build === "failed") return { text: `${n}, build failed`, tone: "bad" };
  const open = pr.comments.filter((c) => !c.mine).length;
  if (open) return { text: `${n}, ${open} ${open === 1 ? "comment" : "comments"}`, tone: "wait" };
  if (pr.reviewers > 0 && pr.approvals >= pr.reviewers) return { text: `${n}, approved`, tone: "good" };
  return { text: `${n}, in review`, tone: "plain" };
}

export const repoOf = (repos: Repo[], path: string) => repos.find((r) => r.path === path);

/**
 * Sends typed text one call at a time. Calls to the window's Rust part run side
 * by side, so without this, quick typing could reach the shell out of order.
 */
export function inOrder(send: (text: string) => Promise<unknown>) {
  let waiting = "";
  let busy = false;
  return async (text: string) => {
    waiting += text;
    if (busy) return;
    busy = true;
    while (waiting) {
      const next = waiting;
      waiting = "";
      await send(next).catch(() => {}); // the terminal has ended
    }
    busy = false;
  };
}

/** What a skill is sent until the user or the AI writes something better. */
export const skillPrompt = (t: Ticket, description: string) =>
  `For ${t.key} (${t.title})${description.trim() ? `: ${description.replace(/\s+/g, " ").trim().slice(0, 600)}` : ""}`;

/** A suggested change as lines: kept (" "), removed ("-") and added ("+"). */
export function changeLines(before: string, after: string): [" " | "-" | "+", string][] {
  const a = before ? before.replace(/\n$/, "").split("\n") : [];
  const b = after.replace(/\n$/, "").split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const same = (line: string): [" ", string] => [" ", line];
  return [
    ...a.slice(0, start).map(same),
    ...a.slice(start, a.length - end).map((l): ["-", string] => ["-", l]),
    ...b.slice(start, b.length - end).map((l): ["+", string] => ["+", l]),
    ...a.slice(a.length - end).map(same),
  ];
}

export const checkNames: Record<string, string> = {
  asked: "Did what was asked",
  tests: "Tests pass",
  scope: "Stayed in scope",
  rules: "Followed your rules",
  errors: "Ran without trouble",
};

/** A session's evaluation in a few words, and the colour for it. */
export function evalChip(s: Session): [string, string] {
  if (s.eval?.status === "busy") return ["Evaluating…", "busy"];
  if (s.eval?.status === "failed") return ["Evaluation failed", "bad"];
  if (!s.eval) return s.running ? ["Running", "busy"] : ["Not evaluated", "plain"];
  const failed = s.eval.checks.filter((c) => c.result === "fail").length;
  if (failed) return [`${failed} ${failed === 1 ? "check" : "checks"} failed`, "bad"];
  return s.eval.checks.some((c) => c.result === "partly") ? ["Needs a look", "wait"] : ["Passed", "good"];
}

/** Failed checks that were not fixed for future runs yet. */
export const failedChecks = (sessions: Session[], fixed: Record<string, string> = {}) =>
  sessions.flatMap((s) => (s.eval?.status === "ready" ? s.eval.checks.filter((c) => c.result === "fail" && !fixed[`${s.id} ${c.id}`]) : [])).length;

/** One line for a running session, with nothing in it that could press a key. */
export function tellText(log: string, savedIn?: string): string {
  const what = log.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, 300);
  return savedIn
    ? `This went wrong earlier: ${what}. I saved a note about it in ${savedIn}. Read it, and follow it from now on.`
    : `This went wrong earlier: ${what}. Find the cause and do not repeat it.`;
}

export const prKey = (p: PullRequest) => `${p.host}:${p.repo}#${p.number}`;

/** Pull requests that wait for your review, and open ones that were reviewed. */
export const toReview = (state: State) => state.prs.filter((p) => p.state === "open" && (p.reviewWanted || state.reviews[prKey(p)]));

export const verdictText = { approve: "You approved it", request_changes: "You requested changes" };

export function reviewChip(review?: Review): string {
  if (!review) return "";
  if (review.verdict) return verdictText[review.verdict];
  if (review.status === "busy") return "Being reviewed";
  if (review.status === "failed") return "The review failed";
  return review.auto ? "Auto review is ready" : "Review is ready";
}

export function settingsSummary(o: ReviewOptions, codex: boolean): string {
  const model = codex ? "" : `${o.model[0].toUpperCase()}${o.model.slice(1)}, ${o.effort} effort, `;
  const text = `${model}high level review, ${o.show === "comments" ? "comments for the pull request" : "summary in the terminal"}.`;
  return text[0].toUpperCase() + text.slice(1);
}

/** The review as the text of a terminal. */
export function reviewText(p: PullRequest, r: Review): string {
  const found = r.findings.map((f) => {
    const at = f.path ? `${f.path}${f.line ? `, line ${f.line}` : ""}\n  ` : "";
    return `- ${f.severity === "serious" ? "Serious" : "Small"}: ${at}${f.comment}`;
  });
  const advice = { approve: "approve", request_changes: "request changes", comment: "comment" }[r.decision] ?? "comment";
  return [
    `Review of #${p.number}: ${p.title}`,
    r.cut ? "The change was too long to read in full." : "",
    r.summary,
    found.length ? found.join("\n\n") : "No problems found.",
    `Suggested decision: ${advice}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const remote = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/:]+@)(github|bitbucket)\.(?:com|org)(?::\d+\/|[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

/** The folder of a pull request on this computer: the one that was chosen, or the one with its remote. */
export function folderOf({ repos, reviewFolders }: Pick<Settings, "repos" | "reviewFolders">, p: PullRequest): string {
  const chosen = reviewFolders[repoKey(p)];
  if (repos.some((r) => r.path === chosen)) return chosen;
  return repos.find((r) => {
    const m = remote.exec(r.remote.trim());
    return m?.[1] === p.host && m[2] === p.repo;
  })?.path ?? "";
}

/** A pull request's repository, as the settings and the service name it. */
export const repoKey = (p: PullRequest) => `${p.host}:${p.repo}`;

/** What the AI could read for a review, in one line. */
export function readText(p: PullRequest, r: Review): string {
  const at = r.folder ? `${shortPath(r.folder)}, ` : "";
  if (r.read === "branch") return `${at}${p.branch} at ${(r.head ?? "").slice(0, 7)}`;
  if (r.read === "base") return `${at}${p.base}. ${p.branch} could not be fetched, so the code was read without its changes. The changes were read as a list.`;
  return r.read === "" ? "Only the changes were read, not the full code." : "";
}

/** A path with "~" for the home folder. */
export const shortPath = (path: string) => path.replace(/^(\/home\/|\/Users\/|[A-Za-z]:[\\/]Users[\\/])[^\\/]+/, "~");

/** What auto review will do, in words. */
export function autoSentence(a: AutoReview, repos: Repo[]): string {
  if (!a.on) return "Auto review is off. You start each review yourself.";
  const names = repos.filter((r) => a.repos.includes(r.path)).map((r) => r.name);
  if (!names.length) return "Choose at least one repository to start.";
  const where = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
  const then = {
    wait: "It then waits for you, and nothing is posted.",
    comment: "It then posts its comments. You still approve or request changes yourself.",
    decide: {
      serious: `It then posts its comments. It approves clean changes of up to ${a.maxLines} lines, requests changes for serious problems, and leaves the rest to you.`,
      any: `It then posts its comments. It approves clean changes of up to ${a.maxLines} lines, requests changes for any problem, and leaves the rest to you.`,
      never: `It then posts its comments. It approves clean changes of up to ${a.maxLines} lines, and leaves the rest to you.`,
    }[a.requestWhen],
  }[a.after];
  const model = a.model[0].toUpperCase() + a.model.slice(1);
  return `When someone adds you to a pull request in ${where}, ${model} reviews it at the next check. ${then}`;
}
