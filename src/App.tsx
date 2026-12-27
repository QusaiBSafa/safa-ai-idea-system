import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Boot, type State, type Work, type Worktree } from "./api";
import { CatchUp } from "./CatchUp";
import { CloseDialog, ClosedToast, ClosedTrees } from "./closing";
import { Connect } from "./Connect";
import { needsYou, openTree, toReview } from "./logic";
import { AutoReview } from "./AutoReview";
import { Reviews } from "./Reviews";
import { listenForExits, useSessions } from "./terminals";
import { TicketScreen } from "./TicketScreen";
import { Tickets } from "./Tickets";
import { Icon, SafaContext, useSafa, type Safa, type Screen } from "./ui";

export function App() {
  const [boot, setBoot] = useState<Boot>();
  const [state, setState] = useState<State>();
  const [work, setWork] = useState<Record<string, Work>>({});
  const [trees, setTrees] = useState<Worktree[]>([]);
  const [screen, go] = useState<Screen>({ name: "catchup" });
  const [problem, setProblem] = useState("");
  const [toast, setToast] = useState("");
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

  const notice = problem && (
    <div className="problem" role="alert">
      <span>{problem}</span>
      <button type="button" className="icon" aria-label="Dismiss" onClick={() => setProblem("")}>
        <Icon name="close" />
      </button>
    </div>
  );
  if (!boot || !state) return notice || <p className="loading">Opening Safa…</p>;

  const safa: Safa = {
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
      setBoot({ ...boot, settings });
      void run(() => api.setPreferences(settings));
    },
  };
  return (
    <SafaContext value={safa}>
      {screen.name === "connect" ? (
        <Connect />
      ) : (
        <div className="shell">
          <Sidebar screen={screen} />
          <main>
            {screen.name === "catchup" && <CatchUp />}
            {screen.name === "tickets" && <Tickets />}
            {screen.name === "reviews" && <Reviews />}
            {screen.name === "auto" && <AutoReview />}
            {screen.name === "ticket" && <TicketScreen key={screen.key} id={screen.key} />}
          </main>
        </div>
      )}
      {toast && screen.name !== "connect" && <ClosedToast ticket={toast} dismiss={() => setToast("")} />}
      {notice}
    </SafaContext>
  );
}

function Sidebar({ screen }: { screen: Screen }) {
  const { state, trees, work, go, connected, settings, tools } = useSafa();
  const [closing, setClosing] = useState<string>();
  const sessions = useSessions();
  const open = state.tickets.flatMap((t) => {
    const w = openTree(trees, t.key, work[t.key]);
    return w ? [{ t, w, running: sessions.filter((s) => s.path === w.path && !s.closed).length }] : [];
  });
  const closingTicket = open.find((o) => o.t.key === closing);
  const count = needsYou(state.items);
  const waiting = toReview(state).filter((p) => p.reviewWanted).length;
  const ai = settings.ai === "codex" ? "Codex" : "Claude Code";
  const wanted = connected.filter((c) => c !== "ai").length;
  const broken = Object.keys(state.errors).length;
  return (
    <aside className="side">
      <div className="word">Safa</div>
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
      </nav>
      {open.length > 0 && (
        <nav aria-label="Open worktrees" className="trees">
          <h2>Open worktrees</h2>
          {open.map(({ t, running }) => (
            <div key={t.key} className="tree-row">
              <button type="button" aria-current={screen.name === "ticket" && screen.key === t.key ? "true" : undefined} onClick={() => go({ name: "ticket", key: t.key })}>
                <b>
                  <i className={running ? "live" : ""} />
                  {t.key}
                </b>
                <span>{t.title}</span>
                <small>{running ? `${running} ${running === 1 ? "terminal" : "terminals"} running` : "Idle"}</small>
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
