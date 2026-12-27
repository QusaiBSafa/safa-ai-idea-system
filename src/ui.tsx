import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Boot, Settings, State, Work, Worktree } from "./api";
import { attach, closeTerminal, openTerminal, useSessions } from "./terminals";

export type Screen = { name: "catchup" } | { name: "tickets" } | { name: "ticket"; key: string } | { name: "reviews" } | { name: "auto" } | { name: "connect" };

export type Safa = Omit<Boot, "problem" | "state" | "work"> & {
  state: State;
  work: Record<string, Work>;
  trees: Worktree[];
  go: (s: Screen) => void;
  /** Runs something that can fail, and shows the reason if it does. */
  run: <T>(task: () => Promise<T>) => Promise<T | undefined>;
  reload: () => Promise<void>;
  reloadTrees: () => Promise<Worktree[]>;
  /** Shows that a worktree was closed, with a way back. */
  announceClosed: (key: string) => void;
  saveWork: (key: string, change: Work) => void;
  saveSettings: (s: Settings) => void;
};

export const SafaContext = createContext<Safa>(null!);
export const useSafa = () => useContext(SafaContext);

const paths = {
  inbox: "M4 13l3-8h10l3 8v6H4zM4 13h5l1 3h4l1-3h5",
  list: "M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1",
  plug: "M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3",
  branch: "M6 7v10M18 10c0 4-6 3-11 7M8 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM8 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM20 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0z",
  plus: "M12 5v14M5 12h14",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  refresh: "M20 11a8 8 0 1 0-2 6M20 5v6h-6",
  check: "M5 12l5 5 9-10",
  out: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  play: "M7 5l11 7-11 7z",
  back: "M15 5l-7 7 7 7",
  close: "M6 6l12 12M18 6L6 18",
};

export const Icon = ({ name, size = 16 }: { name: keyof typeof paths; size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>
);

/** A button that cannot be pressed twice while its work is running. */
export function Action({ onClick, children, busy: label, kind = "", disabled }: { onClick: () => unknown; children: ReactNode; busy?: string; kind?: string; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  return (
    <button
      type="button"
      className={`btn ${kind}`}
      disabled={disabled || busy}
      onClick={async () => {
        setBusy(true);
        try {
          await onClick();
        } finally {
          if (alive.current) setBusy(false);
        }
      }}
    >
      {busy && label ? label : children}
    </button>
  );
}

export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="choice" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** Runs `task` now, and again every `seconds` while the window is visible. */
export function usePoll(task: () => unknown, seconds: number, deps: unknown[]) {
  useEffect(() => {
    void task();
    const timer = setInterval(() => document.visibilityState === "visible" && void task(), seconds * 1000);
    return () => clearInterval(timer);
  }, deps);
}

export function Dialog({ title, onClose, children, kind = "" }: { title: string; onClose: () => void; children: ReactNode; kind?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal?.();
  }, []);
  return (
    <dialog ref={ref} className={`dialog ${kind}`} aria-label={title} onClose={onClose}>
      <header>
        <h2>{title}</h2>
        <button type="button" className="icon" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function Terminals({ path }: { path: string }) {
  const { run } = useSafa();
  const all = useSessions();
  const mine = all.filter((s) => s.path === path);
  const [picked, setPicked] = useState<number>();
  const box = useRef<HTMLDivElement>(null);
  const current = mine.find((s) => s.key === picked) ?? mine.at(-1);
  const newest = mine.at(-1)?.key;
  useEffect(() => setPicked(newest), [newest]);
  useEffect(() => {
    if (current && box.current) return attach(current, box.current);
  }, [current?.key]);
  const add = () => run(() => openTerminal("shell", path, `Shell${mine.length ? " " + (mine.length + 1) : ""}`));
  return (
    <div className="terms">
      <div className="term-tabs" role="group" aria-label="Terminals">
        {mine.map((s) => (
          <span key={s.key} className={s === current ? "on" : ""}>
            <button type="button" aria-pressed={s === current} onClick={() => setPicked(s.key)}>
              {s.label}
              {s.closed ? " (ended)" : ""}
            </button>
            <button type="button" className="icon" aria-label={`Close ${s.label}`} onClick={() => closeTerminal(s.key)}>
              <Icon name="close" size={12} />
            </button>
          </span>
        ))}
        {path !== "login" && (
          <button type="button" className="new" disabled={!path} onClick={add}>
            <Icon name="plus" size={14} />
            New terminal
          </button>
        )}
      </div>
      <div className="term-box" ref={box}>
        {!current && <p>{path ? "Open a terminal to work here, or run a workflow step." : "Add a repository in Connections to open a terminal here."}</p>}
      </div>
    </div>
  );
}
