import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useSyncExternalStore } from "react";
import { inOrder } from "./logic";

// Terminals live here, outside React, so they keep running while the user
// looks at another ticket.
export type Session = { key: number; path: string; place: string; kind: string; label: string; id?: number; ticket?: string; record?: string; closed?: boolean; term: Terminal; fit: FitAddon; el: HTMLDivElement };

let sessions: Session[] = [];
let count = 0;
const watchers = new Set<() => void>();
const change = (next: Session[]) => {
  sessions = next;
  watchers.forEach((w) => w());
};

export const useSessions = () =>
  useSyncExternalStore(
    (w) => {
      watchers.add(w);
      return () => watchers.delete(w);
    },
    () => sessions,
  );

export function listenForExits() {
  return listen<{ id: number; code: number }>("term-exit", ({ payload }) => {
    const s = sessions.find((x) => x.id === payload.id);
    if (!s) return;
    s.term.write(`\r\n\x1b[37mThis terminal has ended${payload.code ? ` (code ${payload.code})` : ""}.\x1b[0m\r\n`);
    s.term.options.disableStdin = true;
    change(sessions.map((x) => (x === s ? { ...s, closed: true } : x)));
  });
}

/**
 * `ticket` names the ticket of a step, so its documents are kept with it.
 * `place` is where the terminal is shown: its folder, or the task it is about.
 */
export async function openTerminal(
  kind: "shell" | "step" | "reproduce" | "talk" | "login",
  path: string,
  label: string,
  prompt = "",
  ticket = "",
  { place = path, resume }: { place?: string; resume?: string } = {},
): Promise<Session> {
  const term = new Terminal({
    fontFamily: "'IBM Plex Mono', Consolas, monospace",
    fontSize: 13,
    lineHeight: 1.3,
    scrollback: 10000,
    theme: { background: "#101B24", foreground: "#D8E1E6", cursor: "#8EC5F5", selectionBackground: "#3A5468" },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const el = document.createElement("div");
  el.className = "term-host";
  const session: Session = { key: ++count, path, place, kind, label, term, fit, el };
  const output = new Channel<ArrayBuffer>();
  output.onmessage = (data) => term.write(new Uint8Array(data));
  const opened = await invoke<{ id: number; session: string | null }>("term_open", { kind, path, prompt, ticket, name: label, resume, cols: 100, rows: 30, output });
  const { id } = opened;
  Object.assign(session, { id, ticket, record: opened.session ?? undefined });
  term.onData(inOrder((text) => invoke("term_write", { id, text })));
  term.onResize(({ cols, rows }) => void invoke("term_resize", { id, cols, rows }));
  change([...sessions, session]);
  return session;
}

export function closeTerminal(key: number) {
  const s = sessions.find((x) => x.key === key);
  if (!s) return;
  if (!s.closed && s.id) void invoke("term_close", { id: s.id });
  change(sessions.filter((x) => x !== s));
  s.term.dispose();
}

/** Puts a terminal on the page. Returns a function that takes it off again. */
export function attach(s: Session, parent: HTMLElement) {
  parent.append(s.el);
  if (!s.term.element) s.term.open(s.el);
  const refit = () => parent.clientWidth > 0 && s.fit.fit();
  const watch = new ResizeObserver(refit);
  watch.observe(parent);
  refit();
  s.term.focus();
  return () => {
    watch.disconnect();
    s.el.remove();
  };
}
