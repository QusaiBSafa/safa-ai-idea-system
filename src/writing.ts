import { useEffect, useSyncExternalStore } from "react";
import { useSnow } from "./ui";

// What the AI writes for a ticket goes on while the user looks at another
// screen, and is never asked for twice at the same time.
type Writing = { busy: boolean; error: string };
const none: Writing = { busy: false, error: "" };
let all: Record<string, Writing> = {};
const watchers = new Set<() => void>();
const set = (id: string, w: Writing) => {
  all = { ...all, [id]: w };
  watchers.forEach((f) => f());
};

async function write(id: string, task: () => Promise<unknown>) {
  if (all[id]?.busy) return;
  set(id, { busy: true, error: "" });
  try {
    await task();
    set(id, none);
  } catch (e) {
    set(id, { busy: false, error: e instanceof Error ? e.message : String(e) });
  }
}

/** Runs `task` by itself when `wanted`, but not again after it failed. */
export function useWriting(id: string, wanted: boolean, task: () => Promise<unknown>) {
  const now = useSyncExternalStore(
    (f) => {
      watchers.add(f);
      return () => watchers.delete(f);
    },
    () => all[id] ?? none,
  );
  const { tools, settings } = useSnow();
  const auto = wanted && !now.busy && !now.error && tools.includes(settings.ai);
  useEffect(() => {
    if (auto) void write(id, task);
  }, [auto, id]);
  return { ...now, write: () => write(id, task) };
}
