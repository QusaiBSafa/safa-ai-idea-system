import { useState } from "react";
import { api, type Errors as Found, type Fix, type Problem, type Worktree } from "./api";
import { changeLines, clock, tellText } from "./logic";
import { useSessions } from "./terminals";
import { Action, usePoll, useSafa } from "./ui";

const when = (at: number) => clock(new Date(at).toISOString());

export function Errors({ ticket, tree, all }: { ticket: string; tree: Worktree; all: Found }) {
  const { settings, work, saveWork, run } = useSafa();
  const terminals = useSessions();
  const [session, setSession] = useState("");
  const [own, setOwn] = useState<Found>();
  const [picked, setPicked] = useState("");
  const [fixes, setFixes] = useState<Record<string, Fix>>({});
  const [editing, setEditing] = useState("");
  const [told, setTold] = useState<string[]>([]);
  usePoll(
    () => {
      if (session) api.sessionErrors(ticket, session).then(setOwn, () => {});
    },
    3,
    [ticket, session],
  );
  if (settings.ai === "codex") return <div className="none">Errors are recorded for Claude Code only. Choose it in Connections.</div>;
  const problems = session ? (own?.problems ?? []) : all.problems;
  const current = problems.find((p) => p.key === picked) ?? problems[0];
  const fixed = work[ticket]?.fixed ?? {};
  const fix = current && fixes[current.key];
  const done = current && fixed[current.key];
  // The newest running session can be told about it.
  const live = all.sessions.find((s) => (!session || s.id === session) && s.running);
  const terminal = terminals.find((t) => t.record === live?.id && !t.closed);
  const drop = (p: Problem) => setFixes(({ [p.key]: _, ...rest }) => rest);
  const tell = async () => {
    await api.typeInTerminal(terminal!.id!, tellText(current.log, done));
    // Enter goes on its own, or Claude Code would read it as part of pasted text.
    await new Promise((r) => setTimeout(r, 200));
    await api.typeInTerminal(terminal!.id!, "\r");
    setTold((t) => [...t, `${live!.id} ${current.key}`]);
  };
  return (
    <div className="pane">
      <section className="list" aria-label="Errors">
        <div className="head">
          <label>
            Claude session
            <select value={session} onChange={(e) => (setSession(e.target.value), setOwn(undefined))}>
              <option value="">All sessions of this ticket</option>
              {all.sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}, {when(s.startedAt)} ({s.running ? "running" : "ended"})
                </option>
              ))}
            </select>
          </label>
        </div>
        {problems.map((p) => (
          <button key={p.key} type="button" className="row-button plain" aria-pressed={p === current} onClick={() => setPicked(p.key)}>
            <b>{p.title}</b>
            <span className="quiet">
              <span className={`chip ${fixed[p.key] ? "good" : "bad"}`}>{fixed[p.key] ? "Fixed for future runs" : p.chip}</span>
              <span>{when(p.at)}</span>
            </span>
          </button>
        ))}
        <p className="head quiet">
          New errors appear here while Claude works. Only sessions started from Safa are recorded, not a claude typed in a shell.
        </p>
      </section>
      <section className="view problem-view" aria-label="Error">
        {!current && <p className="quiet">No errors.</p>}
        {current && (
          <>
            <div>
              <h2>{current.title}</h2>
              <p className="quiet">
                {current.chip} in {current.step}. Last at {when(current.at)}.
              </p>
            </div>
            <pre tabIndex={0} aria-label="What the terminal said">
              {current.log}
            </pre>
            {!fix && !done && <p>Claude can find the cause and suggest a change to your skills, CLAUDE.md or settings. You see the change before it is saved.</p>}
            {fix && !done && (
              <>
                <div>
                  <h3>Why it happened</h3>
                  <p>{fix.why}</p>
                </div>
                <div className="stack">
                  <h3>
                    Suggested change to <code>{fix.file}</code>
                  </h3>
                  {editing === current.key ? (
                    <textarea aria-label="The new text" rows={10} className="mono" value={fix.new} onChange={(e) => setFixes((f) => ({ ...f, [current.key]: { ...fix, new: e.target.value } }))} />
                  ) : (
                    <div className="code" tabIndex={0}>
                      {changeLines(fix.old, fix.new).map(([sign, text], i) => (
                        <div key={i} className={sign === "+" ? "add" : sign === "-" ? "del" : ""}>
                          <span>
                            {sign} {text}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="line">
                  <Action
                    kind="main"
                    busy="Saving…"
                    onClick={() =>
                      run(async () => {
                        await api.saveFix(tree.path, fix);
                        saveWork(ticket, { fixed: { ...fixed, [current.key]: fix.file } });
                        setEditing("");
                      })
                    }
                  >
                    Save for future runs
                  </Action>
                  <button type="button" className="btn" onClick={() => setEditing(editing === current.key ? "" : current.key)}>
                    {editing === current.key ? "Show the change" : "Edit"}
                  </button>
                  <button type="button" className="btn" onClick={() => drop(current)}>
                    Cancel
                  </button>
                </div>
              </>
            )}
            {done && (
              <div className="saved">
                <div>
                  <b>Saved in {done}</b>
                  <p>{fix?.note}</p>
                </div>
                <Action
                  kind="small"
                  onClick={() =>
                    run(async () => {
                      await api.undoFix(tree.path, done);
                      const { [current.key]: _, ...rest } = fixed;
                      saveWork(ticket, { fixed: rest });
                    })
                  }
                >
                  Undo
                </Action>
              </div>
            )}
            <div className="line">
              {!fix && !done && (
                <Action
                  kind="main"
                  busy="Claude is reading…"
                  onClick={() =>
                    run(async () => {
                      const suggested = await api.suggestFix(tree.path, `${current.title}\n${current.log}`);
                      setFixes((f) => ({ ...f, [current.key]: suggested }));
                    })
                  }
                >
                  Fix for future runs
                </Action>
              )}
              <Action disabled={!terminal || live?.asking || told.includes(`${live?.id} ${current.key}`)} onClick={() => run(tell)}>
                {told.includes(`${live?.id} ${current.key}`) ? "Sent to Claude" : "Tell the running session"}
              </Action>
              {live?.asking && <span className="quiet">Answer Claude's question in the terminal first.</span>}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
