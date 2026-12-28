import type { Hideable, Settings } from "./api";
import type { Screen } from "./ui";

export type Tab = "work" | "changes" | "files" | "output" | "evals";
type Part = { id: Hideable; name: string; about: string; off?: string };

/** What each part shows, and what happens while it is hidden. */
export const sidebar: Part[] = [
  { id: "catchup", name: "Catch-up", about: "Messages, tickets and pull requests that need you", off: "Hidden. Snow still checks your tools for the other screens, but does not notify you." },
  { id: "tickets", name: "Tickets", about: "Your Jira tickets", off: "Hidden. Open worktrees still lead to their tickets." },
  { id: "reviews", name: "Reviews", about: "Pull requests to review, and auto review", off: "Hidden. Auto review is paused, and Catch-up leaves out review requests." },
  { id: "tasks", name: "My tasks", about: "Your tasks, notes and reminders", off: "Hidden. Reminders and scheduled tasks are paused." },
  { id: "trees", name: "Open worktrees", about: "The list of tickets you are working on", off: "Hidden. Your worktrees stay open, and Tickets leads to them." },
];
export const tabs: (Part & { id: Tab })[] = [
  { id: "work", name: "Work", about: "Terminals, ticket details and suggested workflow", off: "Hidden. Terminals keep running, and tickets open on the next tab." },
  { id: "changes", name: "Changes", about: "Changed files, and what is different in them" },
  { id: "files", name: "Files", about: "Every folder and file of the worktree" },
  { id: "output", name: "Output", about: "Screenshots, plans and documents Claude made", off: "Hidden. Snow still keeps them with the ticket." },
  { id: "evals", name: "Evals", about: "Checks of each Claude session", off: "Hidden. Snow does not check sessions, which saves tokens." },
];
export const bottom: Part[] = [{ id: "bar", name: "Account usage", about: "Your limits and the tokens you used", off: "Hidden. It comes back when a limit is reached." }];

const screens = ["catchup", "tickets", "reviews", "tasks"] as const;
/** One of each group has to stay, so that there is always something to open. */
const groups: Hideable[][] = [[...screens], tabs.map((t) => t.id)];

type Choices = Pick<Settings, "hidden">;
export const isShown = (s: Choices, id: Hideable) => !s.hidden.includes(id);

export const mustStay = (s: Choices, id: Hideable) =>
  isShown(s, id) && groups.some((g) => g.includes(id) && g.filter((other) => isShown(s, other)).length === 1);

export function describe(s: Choices, p: Part): string {
  if (mustStay(s, p.id)) return "This one stays, so that there is always something to open.";
  if (isShown(s, p.id)) return p.about;
  // Each of these two leads to the other, unless both are hidden.
  if ((p.id === "tickets" && !isShown(s, "trees")) || (p.id === "trees" && !isShown(s, "tickets"))) return "Hidden. Your worktrees stay as they are.";
  return p.off ?? p.about;
}

export const firstScreen = (s: Choices): Screen => ({ name: screens.find((name) => isShown(s, name)) ?? "catchup" });

/** Leads to the first screen instead of one that is hidden. */
export function openable(s: Choices, screen: Screen): Screen {
  const id = screen.name === "auto" ? "reviews" : screen.name;
  return screens.some((name) => name === id && !isShown(s, name)) ? firstScreen(s) : screen;
}

/** The tabs of a ticket. A hidden one shows only while it is open. */
export function ticketTabs(s: Choices, picked: Tab | undefined, hasTree: boolean): { tab: Tab; list: typeof tabs } {
  if (!hasTree) return { tab: "work", list: tabs.slice(0, 1) }; // a worktree is made there
  const tab = picked ?? tabs.find((t) => isShown(s, t.id))?.id ?? "work";
  return { tab, list: tabs.filter((t) => isShown(s, t.id) || t.id === tab) };
}
