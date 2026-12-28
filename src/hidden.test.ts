import { expect, test } from "vitest";
import { describe, firstScreen, mustStay, openable, sidebar, tabs, ticketTabs } from "./hidden";

const ids = (list: { id: string }[]) => list.map((t) => t.id).join(" ");

test("one screen and one tab always stay", () => {
  const s = { hidden: ["catchup", "reviews", "tasks", "changes", "files", "output", "evals"] as never[] };
  expect(mustStay(s, "tickets")).toBe(true);
  expect(mustStay(s, "work")).toBe(true);
  expect(mustStay(s, "trees")).toBe(false);
  expect(mustStay({ hidden: ["catchup"] }, "tickets")).toBe(false);
  expect(describe(s, tabs[0])).toMatch("This one stays");
});

test("a hidden screen leads to the first one that is shown", () => {
  const s = { hidden: ["catchup", "reviews"] as never[] };
  expect(firstScreen(s)).toEqual({ name: "tickets" });
  expect(openable(s, { name: "auto" })).toEqual({ name: "tickets" });
  expect(openable(s, { name: "tasks", id: "1" })).toEqual({ name: "tasks", id: "1" });
  expect(openable({ hidden: ["tickets"] }, { name: "ticket", key: "PAY-1" })).toEqual({ name: "ticket", key: "PAY-1" });
});

test("a ticket opens on the first tab that is shown", () => {
  const s = { hidden: ["work", "evals"] as never[] };
  expect(ticketTabs(s, undefined, true).tab).toBe("changes");
  expect(ids(ticketTabs(s, undefined, true).list)).toBe("changes files output");
  expect(ids(ticketTabs(s, "work", true).list)).toBe("work changes files output");
  expect(ticketTabs(s, undefined, false).tab).toBe("work");
});

test("a hidden part does not point to another hidden part", () => {
  const tickets = sidebar.find((p) => p.id === "tickets")!;
  expect(describe({ hidden: ["tickets"] }, tickets)).toMatch("Open worktrees still lead");
  expect(describe({ hidden: ["tickets", "trees"] }, tickets)).not.toMatch("Open worktrees");
});
