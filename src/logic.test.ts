import { expect, test } from "vitest";
import type { Check, Item, PullRequest, Review, Session, Ticket, Worktree } from "./api";
import { ago, branchName, changeLines, checkText, evalChip, failedChecks, headline, inOrder, namesTicket, nextFor, openTree, prFor, prLabel, reviewText, settingsSummary, skillPrompt, toReview, tellText, folderOf, readText, shortPath, worktreeFor, autoSentence } from "./logic";

const ticket: Ticket = { key: "PAY-48", title: "Warn: an API key expires soon, für alle!", status: "To do", category: "new", url: "", updated: "" };
const pr: PullRequest = {
  host: "bitbucket", repo: "a/b", number: 7, title: "", url: "", branch: "", state: "open", build: "passed", approvals: 0, reviewers: 2,
  waitingFor: [], conflicts: "no", comments: [], tickets: ["PAY-48"], mine: true, base: "main", author: "Lena", updated: "", reviewWanted: false, indirect: false, draft: false, added: 1, removed: 0, files: 1,
};
const tree: Worktree = { repo: "/r", path: "/w", branch: "feature/PAY-48-x", main: false };
const comment = { id: "1", path: "a.go", by: "Omar", at: "", text: "Add a\nlimit", mine: false };
import type { AutoReview } from "./api";

test("branch names are short and safe", () => {
  expect(branchName(ticket)).toBe("feature/PAY-48-warn-an-api-key-expires");
  expect(branchName({ ...ticket, title: "إصلاح" })).toBe("feature/PAY-48");
});

test("PAY-48 is not PAY-482", () => {
  expect(namesTicket("feature/pay-48-x", "PAY-48")).toBe(true);
  expect(namesTicket("feature/PAY-482-x", "PAY-48")).toBe(false);
  expect(worktreeFor([{ ...tree, branch: "PAY-482" }, tree], "PAY-48")).toBe(tree);
  expect(worktreeFor([{ ...tree, main: true }], "PAY-48")).toBeUndefined();
});

test("the next step for a ticket", () => {
  const reply = { ticket: "PAY-48", group: "reply", who: "Omar" } as Item;
  expect(nextFor(ticket, [])).toBe("Start");
  expect(nextFor(ticket, [reply])).toBe("Reply to Omar");
  expect(nextFor(ticket, [], undefined, tree)).toBe("Open a pull request");
  expect(nextFor(ticket, [reply], { ...pr, build: "failed" }, tree)).toBe("Fix the build");
  expect(nextFor(ticket, [], { ...pr, approvals: 2 }, tree)).toBe("Merge");
  expect(nextFor(ticket, [], pr, tree)).toBe("");
});

test("pull requests", () => {
  const merged = { ...pr, number: 1, state: "merged" as const };
  expect(prFor([merged, pr], "PAY-48")).toBe(pr);
  expect(prFor([merged], "PAY-48")).toBe(merged);
  expect(prFor([pr], "PAY-4")).toBeUndefined();
  expect(prLabel({ ...pr, comments: [comment] }).text).toBe("#7, 1 comment");
  expect(prLabel(undefined).text).toBe("No pull request");
});

test("the folder of a pull request", () => {
  const repo = (path: string, remote: string) => ({ path, name: path, base: "main", remote });
  const repos = [repo("/other", "git@bitbucket.org:a/bb.git"), repo("/https", "https://me@bitbucket.org/a/b"), repo("/alias", "git@work:a/b.git"), repo("/hub", "git@github.com:a/b.git")];
  expect(folderOf({ repos, reviewFolders: {} }, pr)).toBe("/https");
  expect(folderOf({ repos, reviewFolders: { "bitbucket:a/b": "/alias" } }, pr)).toBe("/alias");
  expect(folderOf({ repos, reviewFolders: { "bitbucket:a/b": "/removed" } }, pr)).toBe("/https");
  expect(folderOf({ repos: repos.slice(3), reviewFolders: {} }, pr)).toBe("");
});

test("what was read for a review", () => {
  const cache = { ...pr, branch: "cache" };
  const r = { head: "4f2c9d1aaaaa", folder: "/home/me/code/b" } as Review;
  expect(readText(cache, { ...r, read: "branch" })).toBe("~/code/b, cache at 4f2c9d1");
  expect(readText(cache, { ...r, read: "base" })).toContain("cache could not be fetched");
  expect(readText(cache, { ...r, folder: "", read: "" })).toContain("Only the changes");
  expect(readText(cache, {} as Review)).toBe("");
  expect(shortPath("C:\\Users\\me\\code")).toBe("~\\code");
});

test("times and headlines", () => {
  const now = Date.parse("2026-01-05T12:00:00Z");
  expect(ago("2026-01-05T11:20:00Z", now)).toBe("40 min");
  expect(ago("2026-01-04T11:00:00Z", now)).toBe("1 day");
  expect(checkText("0001-01-01T00:00:00Z", "0001-01-01T00:00:00Z")).toBe("Not checked yet. Snow checks when you press Check now.");
  expect(headline([{ group: "news" } as Item])).toBe("Nobody is waiting on you");
  expect(headline([{ group: "fix" } as Item])).toBe("1 thing needs you");
});

test("typed text is sent in order, one call at a time", async () => {
  const sent: string[] = [];
  let running = 0;
  const type = inOrder(async (text) => {
    expect(++running).toBe(1);
    await new Promise((r) => setTimeout(r, sent.length ? 1 : 10));
    running--;
    sent.push(text);
    if (sent.length === 1) throw new Error("one failure must not stop the rest");
  });
  await Promise.all(["a", "b", "c"].map(type));
  await type("d");
  expect(sent.join("")).toBe("abcd");
});

test("a closed worktree is not an open one", () => {
  expect(openTree([tree], "PAY-48", { path: "/w" })).toBe(tree);
  expect(openTree([tree], "PAY-48", { path: "/w", closed: true })).toBeUndefined();
  expect(openTree([tree], "PAY-48", { path: "/w", closed: false })).toBe(tree);
  // The folder was deleted when it was closed.
  expect(openTree([], "PAY-48", { path: "/w" })).toBeUndefined();
});

test("the first text for a skill names the ticket", () => {
  expect(skillPrompt(ticket, "Email\nthe owner.")).toBe(`For PAY-48 (${ticket.title}): Email the owner.`);
  expect(skillPrompt(ticket, "")).toBe(`For PAY-48 (${ticket.title})`);
});

test("a suggested change is shown line by line", () => {
  expect(changeLines("a\nb\nc", "a\nB\nc")).toEqual([[" ", "a"], ["-", "b"], ["+", "B"], [" ", "c"]]);
  expect(changeLines("", "new\n")).toEqual([["+", "new"]]);
});

test("a session's evaluation in a few words", () => {
  const session = (results: Check["result"][], more: Partial<Session> = {}): Session => ({
    id: "s", name: "Test it", startedAt: 0, running: false, asking: false, stale: false, ready: true, problems: [], ai: "claude", path: "/w", about: "", ...more,
    eval: { status: "ready", at: 0, summary: "", error: "", checks: results.map((result, i) => ({ id: `c${i}`, result, reason: "", evidence: "" })) },
  });
  expect(evalChip(session(["pass", "none"]))[0]).toBe("Passed");
  expect(evalChip(session(["pass", "partly"]))[0]).toBe("Needs a look");
  expect(evalChip(session(["fail", "partly"]))).toEqual(["1 check failed", "bad"]);
  expect(evalChip({ ...session([]), eval: null, running: true })[0]).toBe("Running");
  expect(evalChip({ ...session([]), eval: null })[0]).toBe("Not evaluated");
  const both = [session(["fail", "pass", "fail"]), session(["partly"])];
  expect([failedChecks(both), failedChecks(both, { "s c0": "CLAUDE.md" })]).toEqual([2, 1]);
});

test("what is typed into a session cannot press keys", () => {
  const text = tellText("$ rm x\r\n\u001b[2Jboom");
  expect(text).not.toMatch(/[\u0000-\u001f]/);
  expect(text).toContain("$ rm x [2Jboom");
});

test("pull requests to review, and their review as text", () => {
  const review = { status: "ready", auto: false, as: "terminal", summary: "Caches rates.", decision: "request_changes", cut: false, verdict: "", error: "", at: "", findings: [{ severity: "serious", path: "a.go", line: 4, comment: "Keep the last rate.", posted: false }] } as const;
  const state = { prs: [{ ...pr, reviewWanted: true }, { ...pr, number: 8 }], reviews: {} } as never;
  expect(toReview(state)).toHaveLength(1);
  expect(reviewText(pr, { ...review, findings: [...review.findings] })).toBe(
    "Review of #7: \n\nCaches rates.\n\n- Serious: a.go, line 4\n  Keep the last rate.\n\nSuggested decision: request changes",
  );
  const options = { model: "sonnet", effort: "medium", show: "terminal", prompt: "" };
  expect(settingsSummary(options, false)).toBe("Sonnet, medium effort, high level review, summary in the terminal.");
  expect(settingsSummary({ ...options, show: "comments" }, true)).toBe("High level review, comments for the pull request.");
});

test("the auto review sentence says what will and will not be posted", () => {
  const repos = [{ path: "/a", name: "payments-api", base: "main", remote: "" }, { path: "/b", name: "web", base: "main", remote: "" }];
  const auto: AutoReview = { on: false, after: "wait", maxLines: 200, requestWhen: "serious", rules: [], prompt: "", model: "sonnet", effort: "medium", repos: [], skipDrafts: true };
  expect(autoSentence(auto, repos)).toBe("Auto review is off. You start each review yourself.");
  expect(autoSentence({ ...auto, on: true }, repos)).toBe("Choose at least one repository to start.");
  const on = { ...auto, on: true, repos: ["/a", "/b"] };
  expect(autoSentence(on, repos)).toBe("When someone adds you to a pull request in payments-api or web, Sonnet reviews it at the next check. It then waits for you, and nothing is posted.");
  expect(autoSentence({ ...on, after: "comment" }, repos)).toContain("You still approve or request changes yourself.");
  expect(autoSentence({ ...on, after: "decide" }, repos)).toContain("approves clean changes of up to 200 lines, requests changes for serious problems");
});
