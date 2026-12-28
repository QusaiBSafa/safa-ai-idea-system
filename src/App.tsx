import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, service, type Boot, type Settings, type State, type Usage, type Work, type Worktree } from "./api";
import { CatchUp } from "./CatchUp";
import { CloseDialog, ClosedToast, ClosedTrees } from "./closing";
import { Connect } from "./Connect";
import { needsYou, openTree, toReview } from "./logic";
import { AutoReview } from "./AutoReview";
import { Reviews } from "./Reviews";
import { accountName, needsNow, tokens } from "./taskLogic";
import { ReminderPopup, Tasks } from "./Tasks";
import { listenForExits, useSessions } from "./terminals";
import { TicketScreen } from "./TicketScreen";
import { Tickets } from "./Tickets";
import { Icon, SnowContext, usePoll, useSnow, type Panel, type Snow, type Screen } from "./ui";
import { UsageBar } from "./Usage";

/** Small choices of the window, kept on this computer. The app was called Safa before. */
const kept = {
  read<T>(name: string, other: T): T {
    try {
      return JSON.parse(localStorage.getItem(`snow.${name}`) ?? localStorage.getItem(`safa.${name}`) ?? "null") ?? other;
    } catch {
      return other;
    }
  },
  write: (name: string, value: unknown) => localStorage.setItem(`snow.${name}`, JSON.stringify(value)),
};

export function App() {
  const [boot, setBoot] = useState<Boot>();
  const [state, setState] = useState<State>();
  const [work, setWork] = useState<Record<string, Work>>({});
  const [trees, setTrees] = useState<Worktree[]>([]);
  const [screen, go] = useState<Screen>({ name: "catchup" });
  const [problem, setProblem] = useState("");
  const [toast, setToast] = useState("");
  const [said, say] = useState("");
  const [usage, setUsage] = useState<Usage>();
  const [shut, setShut] = useState<Record<Panel, boolean>>(() => ({ left: false, right: false, tokens: false, ...kept.read("shut", {}) }));
  // Slow work saves its result later, so it must add to what is saved by then.
  const latest = useRef(work);
  latest.current = work;

  const run = useCallback(async <T,>(task: () => Promise<T>) => {
    try {
      const result = await task();
      return result;
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const reloadTrees = useCallback(async () => {
    const t = await api.worktrees();
    setTrees(t);
    return t;
  }, []);

  const reload = useCallback(async () => {
    const b = await api.boot();
    setBoot(b);
    setState(b.state);
    setWork(b.work);
    await reloadTrees();
  }, [reloadTrees]);

  useEffect(() => {
    const stops = [listen<State>("state", (e) => setState(e.payload)), listen<string>("problem", (e) => setProblem(e.payload)), listenForExits()];
    void run(async () => {
      const b = await api.boot();
      setBoot(b);
      setState(b.state);
      setWork(b.work);
      if (b.problem) setProblem(b.problem);
      if (!b.connected.some((c) => c !== "ai")) go({ name: "connect" });
      await reloadTrees();
    });
    return () => stops.forEach((s) => void s.then((stop) => stop()));
  }, [run, reloadTrees]);

  const ready = !!boot;
  usePoll(
    () => {
      if (ready) service<Usage>("usage.get").then((u) => setUsage((old) => (JSON.stringify(old) === JSON.stringify(u) ? old : u)), () => {});
    },
    5,
    [ready, boot?.settings.ai],
  );
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => say(""), 6000);
    return () => clearTimeout(timer);
  }, [said]);
  // Goes back to the first AI when its limit was reset, if the user asked for that.
  const change = useRef<(s: Settings) => void>(() => {});
  usePoll(
    () => {
      const back = kept.read<{ ai: Settings["ai"]; at: string } | null>("back", null);
      if (!back || !boot || Date.now() < Date.parse(back.at)) return;
      kept.write("back", null);
      if (boot.settings.ai === back.ai) return;
      change.current({ ...boot.settings, ai: back.ai });
      say(`The limit was reset, so Snow uses ${accountName(back.ai)} again.`);
    },
    20,
    [boot],
  );

  const notice = problem && (
    <div className="problem" role="alert">
      <span>{problem}</span>
      <button type="button" className="icon" aria-label="Dismiss" onClick={() => setProblem("")}>
        <Icon name="close" />
      </button>
    </div>
  );
  if (!boot || !state) return notice || <p className="loading">Opening Snow…</p>;

  const snow: Snow = {
    ...boot,
    state,
    work,
    trees,
    go,
    run,
    reload,
    reloadTrees,
    announceClosed: setToast,
    saveWork: (key, change) => {
      const next = { ...latest.current[key], ...change };
      latest.current = { ...latest.current, [key]: next };
      setWork(latest.current);
      void run(() => api.saveWork(key, next));
    },
    saveSettings: (settings) => {
      if (settings.ai !== boot.settings.ai) kept.write("back", null); // the user chose again
      setBoot({ ...boot, settings });
      void run(() => api.setPreferences(settings));
    },
    usage,
    shut,
    toggle: (panel) => {
      const next = { ...shut, [panel]: !shut[panel] };
      setShut(next);
      kept.write("shut", next);
    },
    switchAI: (ai, until) => {
      snow.saveSettings({ ...boot.settings, ai });
      if (until) kept.write("back", { ai: boot.settings.ai, at: until });
    },
    say,
  };
  change.current = snow.saveSettings;
  return (
    <SnowContext value={snow}>
      {screen.name === "connect" ? (
        <Connect />
      ) : (
        <div className="app">
          <div className="shell">
            <Sidebar screen={screen} />
            <main>
              {screen.name === "catchup" && <CatchUp />}
              {screen.name === "tickets" && <Tickets />}
              {screen.name === "reviews" && <Reviews />}
              {screen.name === "auto" && <AutoReview />}
              {screen.name === "tasks" && <Tasks first={screen.id} />}
              {screen.name === "ticket" && <TicketScreen key={screen.key} id={screen.key} />}
            </main>
          </div>
          <UsageBar />
          <div className="corner">
            {said && (
              <div className="toast" role="status">
                <span>{said}</span>
                <button type="button" className="icon" aria-label="Dismiss" onClick={() => say("")}>
                  <Icon name="close" />
                </button>
              </div>
            )}
            <ReminderPopup open={screen.name === "tasks" ? screen.id : undefined} />
          </div>
        </div>
      )}
      {toast && screen.name !== "connect" && <ClosedToast ticket={toast} dismiss={() => setToast("")} />}
      {notice}
    </SnowContext>
  );
}

function Sidebar({ screen }: { screen: Screen }) {
  const { state, trees, work, go, connected, settings, tools, usage } = useSnow();
  const [closing, setClosing] = useState<string>();
  const sessions = useSessions();
  const open = state.tickets.flatMap((t) => {
    const w = openTree(trees, t.key, work[t.key]);
    return w ? [{ t, w, running: sessions.filter((s) => s.place === w.path && !s.closed).length, used: usage?.tickets[t.key] ?? 0 }] : [];
  });
  const closingTicket = open.find((o) => o.t.key === closing);
  const count = needsYou(state.items);
  const waiting = toReview(state).filter((p) => p.reviewWanted).length;
  const ai = settings.ai === "codex" ? "Codex" : "Claude Code";
  const wanted = connected.filter((c) => c !== "ai").length;
  const tasks = state.tasks.filter(needsNow).length;
  const broken = Object.keys(state.errors).length;
  return (
    <aside className="side">
      <div className="word">Snow</div>
      <nav aria-label="Main">
        <button type="button" aria-current={screen.name === "catchup" ? "page" : undefined} onClick={() => go({ name: "catchup" })}>
          <Icon name="inbox" size={18} />
          Catch-up
          {count > 0 && <span className="count wait">{count}</span>}
        </button>
        <button type="button" aria-current={screen.name === "tickets" || screen.name === "ticket" ? "page" : undefined} onClick={() => go({ name: "tickets" })}>
          <Icon name="list" size={18} />
          Tickets
          <span className="count">{state.tickets.length}</span>
        </button>
        <button type="button" aria-current={screen.name === "reviews" || screen.name === "auto" ? "page" : undefined} onClick={() => go({ name: "reviews" })}>
          <Icon name="eye" size={18} />
          Reviews
          {waiting > 0 && <span className="count wait">{waiting}</span>}
        </button>
        <button type="button" aria-current={screen.name === "tasks" ? "page" : undefined} onClick={() => go({ name: "tasks" })}>
          <Icon name="task" size={18} />
          My tasks
          {tasks > 0 && <span className="count wait">{tasks}</span>}
        </button>
      </nav>
      {open.length > 0 && (
        <nav aria-label="Open worktrees" className="trees">
          <h2>Open worktrees</h2>
          {open.map(({ t, running, used }) => (
            <div key={t.key} className="tree-row">
              <button type="button" aria-current={screen.name === "ticket" && screen.key === t.key ? "true" : undefined} onClick={() => go({ name: "ticket", key: t.key })}>
                <b>
                  <i className={running ? "live" : ""} />
                  {t.key}
                </b>
                <span>{t.title}</span>
                <small>
                  {running ? `${running} ${running === 1 ? "terminal" : "terminals"} running` : "Idle"}
                  {used > 0 && `, ${tokens(used)} tokens`}
                </small>
              </button>
              <button type="button" className="icon" aria-label={`Close the worktree for ${t.key}`} onClick={() => setClosing(t.key)}>
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </nav>
      )}
      <ClosedTrees />
      {closingTicket && <CloseDialog ticket={closingTicket.t} tree={closingTicket.w} done={() => setClosing(undefined)} />}
      <div className="foot">
        <button type="button" onClick={() => go({ name: "connect" })}>
          <Icon name="plug" size={18} />
          Connections
        </button>
        <p>
          {tools.includes(settings.ai) ? `${ai} was found on this computer.` : `${ai} was not found on this computer.`}{" "}
          {broken ? `${broken} of ${wanted} services could not be checked.` : `${wanted} ${wanted === 1 ? "service" : "services"} connected.`}
        </p>
      </div>
    </aside>
  );
}
