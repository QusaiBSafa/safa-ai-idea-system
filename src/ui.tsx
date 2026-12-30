import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Boot, Settings, State, Usage, Work, Worktree } from "./api";
import { attach, closeTerminal, openTerminal, useSessions, type Session } from "./terminals";

export type Screen = { name: "catchup" } | { name: "tickets" } | { name: "ticket"; key: string } | { name: "reviews" } | { name: "auto" } | { name: "tasks"; id?: string } | { name: "settings"; part?: SettingsPart } | { name: "connect" };
export type SettingsPart = "show" | "ai" | "workflow" | "tools" | "repos" | "checks";

/** The parts of a screen that can be collapsed to make the terminal larger. */
export type Panel = "left" | "right" | "tokens" | "summary";

export type Snow = Omit<Boot, "problem" | "state" | "work"> & {
  state: State;
  work: Record<string, Work>;
  trees: Worktree[];
  go: (s: Screen) => void;
  /** Opens the first screen that is not hidden. */
  home: () => void;
  /** Runs something that can fail, and shows the reason if it does. */
  run: <T>(task: () => Promise<T>) => Promise<T | undefined>;
  reload: () => Promise<void>;
  reloadTrees: () => Promise<Worktree[]>;
  /** Shows that a worktree was closed, with a way back. */
  announceClosed: (key: string) => void;
  saveWork: (key: string, change: Work) => void;
  /** Changes these settings only. */
  saveSettings: (change: Partial<Settings>) => void;
  /** Missing until Snow has read it. */
  usage?: Usage;
  shut: Record<Panel, boolean>;
  toggle: (p: Panel) => void;
  /** Uses the other AI, and goes back to this one at `until` if it is given. */
  switchAI: (ai: Settings["ai"], until?: string) => void;
  /** Shows a message for a while, with a way back if `undo` is given. */
  say: (text: string, undo?: () => unknown) => void;
};

export const SnowContext = createContext<Snow>(null!);
export const useSnow = () => useContext(SnowContext);

const paths = {
  inbox: "M4 13l3-8h10l3 8v6H4zM4 13h5l1 3h4l1-3h5",
  list: "M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1",
  sliders: "M4 7h10M18 7h2M4 17h2M10 17h10M18 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM10 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0z",
  branch: "M6 7v10M18 10c0 4-6 3-11 7M8 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM8 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM20 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0z",
  plus: "M12 5v14M5 12h14",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  refresh: "M20 11a8 8 0 1 0-2 6M20 5v6h-6",
  check: "M5 12l5 5 9-10",
  out: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  play: "M7 5l11 7-11 7z",
  back: "M15 5l-7 7 7 7",
  close: "M6 6l12 12M18 6L6 18",
  task: "M20 11v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h10M8 11l4 4 8-9",
  note: "M5 4h14v11l-5 5H5zM14 20v-5h5M8 9h8M8 13h4",
  repeat: "M4 11a7 7 0 0 1 7-6h8M16 2l3 3-3 3M20 13a7 7 0 0 1-7 6H5M8 22l-3-3 3-3",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  terminal: "M4 5h16v14H4zM7 9l3 3-3 3M12 15h5",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  folder: "M3 6h6l2 3h10v10H3z",
  up: "M5 15l7-7 7 7",
  leftShut: "M4 5h16v14H4zM9 5v14M16 9l-3 3 3 3",
  leftOpen: "M4 5h16v14H4zM9 5v14M13 9l3 3-3 3",
  rightShut: "M4 5h16v14H4zM15 5v14M8 9l3 3-3 3",
  rightOpen: "M4 5h16v14H4zM15 5v14M11 9l-3 3 3 3",
  tokensShut: "M4 5h16v14H4zM4 15h16M9 8l3 3 3-3",
  tokensOpen: "M4 5h16v14H4zM4 15h16M9 11l3-3 3 3",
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

/** The summary has a button with words instead. */
type ButtonPanel = Exclude<Panel, "summary">;
const panelNames: Record<ButtonPanel, string> = { left: "ticket details", right: "workflow", tokens: "token usage" };

/** Collapses or expands one part of the screen. */
export function PanelButton({ panel }: { panel: ButtonPanel }) {
  const { shut, toggle } = useSnow();
  const label = `${shut[panel] ? "Expand" : "Collapse"} ${panelNames[panel]}`;
  return (
    <button type="button" className="icon panel-button" aria-label={label} title={label} aria-expanded={!shut[panel]} onClick={() => toggle(panel)}>
      <Icon name={`${panel}${shut[panel] ? "Open" : "Shut"}`} size={18} />
    </button>
  );
}

export const Meter = ({ percent, tone = "" }: { percent: number; tone?: string }) => (
  <span className={`meter ${tone}`} aria-hidden="true">
    <i style={{ width: `${percent}%` }} />
  </span>
);

export function Terminals({ path, place = path, empty, onShow }: { path: string; place?: string; empty?: string; onShow?: (s?: Session) => void }) {
  const { run } = useSnow();
  const all = useSessions();
  const mine = all.filter((s) => s.place === place);
  const [picked, setPicked] = useState<number>();
  const box = useRef<HTMLDivElement>(null);
  const current = mine.find((s) => s.key === picked) ?? mine.at(-1);
  const newest = mine.at(-1)?.key;
  useEffect(() => setPicked(newest), [newest]);
  useEffect(() => {
    if (current && box.current) return attach(current, box.current);
  }, [current?.key]);
  useEffect(() => onShow?.(current), [current?.key, current?.closed]);
  const shells = mine.filter((s) => s.kind === "shell").length;
  const add = () => run(() => openTerminal("shell", path, `Shell${shells ? " " + (shells + 1) : ""}`, "", "", { place }));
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
        {!current && <p>{empty ?? (path ? "Open a terminal to work here, or run the suggested workflow." : "Add a repository in Settings to open a terminal here.")}</p>}
      </div>
    </div>
  );
}
