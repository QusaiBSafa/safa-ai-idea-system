import { expect, test } from "vitest";
import type { Settings, Task, TaskRun } from "./api";
import { blankForm, everyText, formOf, formProblem, formSummary, formTime, fullLimit, groupsOf, headlines, letAI, limitView, needsNow, resetText, statusOf, subText, talkPrompt, tokens, waitText, whens, whenText } from "./taskLogic";

const never = "0001-01-01T00:00:00Z";
// A Thursday.
const now = new Date(2027, 0, 14, 11, 24);
const on = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute).toISOString();
const plain = (text: string) => text.replace(/\u202f/g, " ");
const settings = { ai: "claude", aiAuth: "plan", repos: [{ path: "/c/api", name: "api", base: "main", remote: "" }] } as unknown as Settings;
const run = (more: Partial<TaskRun> = {}): TaskRun => ({
  start: on(14, 9), end: on(14, 9, 3), status: "ready", head: "2 new errors", items: [{ title: "Rate", detail: "Is empty." }], question: null, error: "", seen: false, tokens: 42_000, ai: "claude", session: "s", path: "/c/api", branch: "", ...more,
});
const task = (more: Partial<Task> = {}): Task => ({
  id: "1", kind: "task", title: "Ask Omar", text: "", created: on(1, 9), done: false, doneAt: never, at: never, repeat: "never", act: "remind", snooze: never, due: never,
  prompt: "", folder: "", may: "read", wait: true, paused: false, pending: never, until: never, limit: "", used: 0, runs: [], ...more,
});

test("times in words", () => {
  expect(plain(whenText(on(14, 15), now))).toBe("Today, 3:00 PM");
  expect(plain(whenText(on(18, 9), now))).toBe("Monday, 9:00 AM");
  expect(plain(whenText(on(21, 10), now))).toBe("Next Thursday, 10:00 AM");
  expect(plain(whenText(on(7, 10), now))).toBe("Last Thursday, 10:00 AM");
  expect(whenText(never, now)).toBe("");
  expect(plain(everyText(on(15, 9), "weekday"))).toBe("Every weekday at 9:00 AM");
  expect(plain(everyText(on(18, 9), "week"))).toBe("Every Monday at 9:00 AM");
  expect(plain(resetText(on(14, 14, 10), now))).toBe("2:10 PM");
  expect(plain(resetText(on(15, 1), now))).toBe("tomorrow, 1:00 AM");
  expect(resetText(on(17, 9), now)).toBe("Sunday");
});

test("what a task needs", () => {
  const all = [
    task({ id: "due", due: on(14, 11, 15) }),
    task({ id: "ready", act: "claude", at: on(15, 9), repeat: "weekday", runs: [run()] }),
    task({ id: "asks", act: "claude", runs: [run({ status: "question", question: { text: "?", why: "", options: [] } })] }),
    task({ id: "today", at: on(14, 15) }),
    task({ id: "waits", act: "claude", at: on(21, 12), repeat: "week", pending: on(14, 12), until: on(14, 14, 10), used: 100, limit: "5-hour limit" }),
    task({ id: "later", at: on(18, 9) }),
    task({ id: "note", kind: "note" }),
    task({ id: "done", done: true, due: on(14, 9) }),
    task({ id: "paused", act: "claude", at: on(15, 9), paused: true, runs: [run({ seen: true })] }),
  ];
  expect(all.map(statusOf)).toEqual(["due", "result", "question", "", "waits", "", "", "done", "paused"]);
  expect(all.filter(needsNow).length).toBe(3);
  const names = groupsOf(all, "all", now).map(([name, list]) => [name, list.map((t) => t.id)]);
  expect(names).toEqual([["Needs you now", ["due", "asks", "ready"]], ["Today", ["today", "waits"]], ["Later", ["paused", "later"]], ["No reminder", ["note"]], ["Done", ["done"]]]);
  expect(groupsOf(all, "note", now).flatMap(([, l]) => l).length).toBe(1);
  expect(headlines(all, "claude", now)).toEqual(["3 tasks need you now", "8 open. 1 more reminder today. Claude runs 3 of them for you."]);
  expect(headlines([], "claude", now)[0]).toBe("My tasks");
  expect(plain(subText(all[3], "claude", now))).toBe("Reminder: Today, 3:00 PM");
  expect(plain(subText(task({ act: "claude", at: on(14, 12) }), "codex", now))).toBe("Codex runs it, today, 12:00 PM");
  expect(plain(waitText(all[4], "claude", now))).toBe("Claude reached its 5-hour limit. The 12:00 PM run starts when the limit resets.");
});

test("the form says what will happen", () => {
  let f = { ...blankForm("task", settings, now), title: "Find old flags" };
  expect(formTime(f, now)).toBeUndefined();
  expect(formSummary(f, "claude", now)).toBe("");
  f = { ...f, when: "today" };
  expect(plain(formSummary(f, "claude", now))).toBe("Snow reminds you today at 3:00 PM.");
  f = letAI({ ...f, when: "pick", date: "2027-01-18", time: "09:00", repeat: "week" });
  expect(f.prompt).toBe("Find old flags.");
  expect(plain(formSummary(f, "claude", now))).toBe(
    "Claude does this every Monday at 9:00 AM. The first run is on Monday. If Snow is closed then, it runs when you next open Snow. Claude never pushes code or posts messages by itself.",
  );
  expect(formProblem(f, now)).toBe("");
  expect(formProblem({ ...f, title: " " }, now)).not.toBe("");
  expect(formProblem({ ...f, repeat: "never", date: "2027-01-13" }, now)).toContain("has passed");
  expect(formProblem({ ...f, date: "" }, now)).not.toBe("");
  expect(whens(new Date(2027, 0, 14, 22)).map(([w]) => w)).toEqual(["none", "hour", "tomorrow", "pick"]);
  const again = formOf(task({ at: on(18, 9), text: "All of them" }), "schedule", settings, now);
  expect(again).toMatchObject({ when: "pick", date: "2027-01-18", time: "09:00", act: "claude", prompt: "Ask Omar. All of them", folder: "/c/api" });
});

test("tokens and limits", () => {
  expect([640, 184_300, 999_700, 1_240_000, 12_400_000].map(tokens)).toEqual(["640", "184k", "1.0M", "1.2M", "12M"]);
  const limit = (used: number) => ({ name: "5-hour limit", used, resets: on(14, 14, 10) });
  expect(limitView(limit(46), now)).toMatchObject({ width: 46, tone: "" });
  expect(plain(limitView(limit(46), now).text)).toBe("46% used, resets 2:10 PM");
  expect(limitView(limit(84), now).tone).toBe("high");
  expect(plain(limitView(limit(100), now).text)).toBe("Limit reached, resets 2:10 PM");
  expect(limitView({ name: "x", used: 0, resets: never }, now).text).toBe("0% used");
  const week = { name: "Weekly limit", used: 100, resets: on(17, 9) };
  expect(fullLimit({ ai: "claude", plan: "", at: "", signedIn: true, limits: [limit(100), week] })).toBe(week);
  expect(fullLimit({ ai: "claude", plan: "", at: "", signedIn: true, limits: [limit(99)] })).toBeUndefined();
});

test("a talk starts with what the task says", () => {
  const text = talkPrompt(task({ text: "In writing", act: "claude", prompt: "Read the log" }), run());
  for (const part of ["Ask Omar", "In writing", "Read the log", "2 new errors", "- Rate: Is empty."]) expect(text).toContain(part);
});
