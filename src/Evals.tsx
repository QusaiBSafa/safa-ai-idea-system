import { useEffect, useState } from "react";
import { api, type Check, type Fix, type Problem, type Session, type Worktree } from "./api";
import { changeLines, checkNames, clock, evalChip, tellText } from "./logic";
import { tokens } from "./taskLogic";
import { useSessions } from "./terminals";
import { Action, useSnow } from "./ui";
import { SessionTokens } from "./Usage";

const when = (at: number) => clock(new Date(at).toISOString());
const results: Record<string, [string, string]> = { pass: ["Passed", "good"], partly: ["Partly", "wait"], fail: ["Failed", "bad"], none: ["Not judged", "plain"] };

export function Evals({ ticket, tree, sessions, reload }: { ticket: string; tree: Worktree; sessions: Session[]; reload: () => void }) {
  const { settings, run, usage } = useSnow();
  const total = usage?.tickets[ticket] ?? 0;
  const [picked, setPicked] = useState("");
  // Starts at the newest evaluation, and stays there when a new session begins.
  const newest = (sessions.find((s) => s.eval) ?? sessions[0])?.id ?? "";
  useEffect(() => setPicked((p) => p || newest), [newest]);
  if (settings.ai === "codex" && !sessions.length) return <div className="none">Snow evaluates Claude Code sessions only. Choose it in Settings.</div>;
  const current = sessions.find((s) => s.id === picked) ?? sessions[0];
  return (
    <div className="pane">
      <section className="list" aria-label="Claude sessions">
        {total > 0 && (
          <p className="total">
            <b>{tokens(total)} tokens</b> in {sessions.length} {sessions.length === 1 ? "session" : "sessions"} of this ticket
          </p>
        )}
        {sessions.map((s) => {
          const [text, tone] = evalChip(s);
          return (
            <button key={s.id} type="button" className="row-button plain" aria-pressed={s === current} onClick={() => setPicked(s.id)}>
              <b className="with-tokens">
                {s.name}
                {usage?.sessions[s.id] && <span>{tokens(usage.sessions[s.id].total)}</span>}
              </b>
              <span className="quiet">
                <span className={`chip ${tone}`}>{text}</span>
                <span>{when(s.startedAt)}</span>
                {usage?.sessions[s.id] && <span className="end">tokens</span>}
              </span>
            </button>
          );
        })}
        <p className="head quiet">
          Claude evaluates each session when it ends, or 5 minutes after it has finished. Only sessions started from Snow are recorded, not a claude typed in a shell.
        </p>
      </section>
      <section className="view problem-view" aria-label="Evaluation">
        {!current && <p className="quiet">No sessions yet. Run the suggested workflow, and its evaluation appears here.</p>}
        {current && <Result key={current.id} ticket={ticket} tree={tree} session={current} evaluate={() => run(() => api.evaluateSession(ticket, current.id).finally(reload))} />}
      </section>
    </div>
  );
}

function Result({ ticket, tree, session, evaluate }: { ticket: string; tree: Worktree; session: Session; evaluate: () => unknown }) {
  const { eval: found } = session;
  const button = (text: string) => (
    <Action busy="Claude is evaluating…" onClick={evaluate}>
      {text}
    </Action>
  );
  return (
    <>
      <div>
        <h2>{session.name}</h2>
        <p className="quiet">
          Started at {when(session.startedAt)}.{found?.status === "ready" && ` Evaluated at ${when(found.at)}.`}
        </p>
      </div>
      <SessionTokens session={session} />
      {found?.status === "busy" && <p>Claude is reading what this session did. This can take a few minutes.</p>}
      {found?.status === "failed" && (
        <>
          <p>The evaluation did not work. {found.error}</p>
          <div className="line">{button("Try again")}</div>
        </>
      )}
      {!found && (
        <>
          <p>
            {session.running
              ? "This session is still running. Claude evaluates it when it ends."
              : session.ready
                ? "This session was not evaluated, because Snow was closed when it ended."
                : "This session has no record that Claude can evaluate."}
          </p>
          {!session.running && session.ready && <div className="line">{button("Evaluate now")}</div>}
        </>
      )}
      {found?.status === "ready" && (
        <>
          <p>{found.summary}</p>
          {session.stale && (
            <div className="line">
              <span className="quiet">Claude did more after this evaluation.{session.running && " It is evaluated again when Claude has finished."}</span>
              {!session.running && button("Evaluate again")}
            </div>
          )}
          <ul className="checks" aria-label="Checks">
            {found.checks.map((c) => (
              <CheckRow key={c.id} check={c} ticket={ticket} tree={tree} session={session} />
            ))}
          </ul>
        </>
      )}
      {session.problems.length > 0 && (
        <div className="stack">
          <h3>Errors in this session</h3>
          <ul className="checks" aria-label="Errors">
            {session.problems.map((p) => (
              <ProblemRow key={p.key} problem={p} ticket={ticket} tree={tree} session={session} />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function CheckRow({ check, ...rest }: { check: Check; ticket: string; tree: Worktree; session: Session }) {
  const [text, tone] = results[check.result] ?? results.none;
  const name = checkNames[check.id] ?? check.id;
  return (
    <li>
      <div className="line">
        <b>{name}</b>
        <span className={`chip ${tone}`}>{text}</span>
      </div>
      <p>{check.reason}</p>
      {check.evidence && <pre>{check.evidence}</pre>}
      {/* Errors have their own list below, each with its own fix. */}
      {(check.result === "partly" || check.result === "fail") && check.id !== "errors" && (
        <Improve {...rest} id={`${rest.session.id} ${check.id}`} log={`${name}: ${text.toLowerCase()}. ${check.reason}\n${check.evidence}`} />
      )}
    </li>
  );
}

function ProblemRow({ problem, ...rest }: { problem: Problem; ticket: string; tree: Worktree; session: Session }) {
  return (
    <li>
      <div className="line">
        <b>{problem.title}</b>
        <span className="chip plain">{problem.chip}</span>
        <span className="quiet">{when(problem.at)}</span>
      </div>
      <pre tabIndex={0} aria-label="What the terminal said">
        {problem.log}
      </pre>
      <Improve {...rest} id={problem.key} log={`${problem.title}\n${problem.log}`} />
    </li>
  );
}

/** Suggests a change that stops this from happening again, or tells the session about it. */
function Improve({ ticket, tree, session, id, log }: { ticket: string; tree: Worktree; session: Session; id: string; log: string }) {
  const { work, saveWork, run } = useSnow();
  const terminals = useSessions();
  const [fix, setFix] = useState<Fix>();
  const [editing, setEditing] = useState(false);
  const [told, setTold] = useState(false);
  const fixed = work[ticket]?.fixed ?? {};
  const done = fixed[id];
  const terminal = session.running ? terminals.find((t) => t.record === session.id && !t.closed) : undefined;
  const tell = async () => {
    await api.typeInTerminal(terminal!.id!, tellText(log, done));
    // Enter goes on its own, or Claude Code would read it as part of pasted text.
    await new Promise((r) => setTimeout(r, 200));
    await api.typeInTerminal(terminal!.id!, "\r");
    setTold(true);
  };
  return (
    <>
      {fix && !done && (
        <div className="stack">
          <p>{fix.why}</p>
          <h3>
            Suggested change to <code>{fix.file}</code>
          </h3>
          {editing ? (
            <textarea aria-label="The new text" rows={10} className="mono" value={fix.new} onChange={(e) => setFix({ ...fix, new: e.target.value })} />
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
          <div className="line">
            <Action
              kind="main"
              busy="Saving…"
              onClick={() =>
                run(async () => {
                  await api.saveFix(tree.path, fix);
                  saveWork(ticket, { fixed: { ...fixed, [id]: fix.file } });
                  setEditing(false);
                })
              }
            >
              Save for future runs
            </Action>
            <button type="button" className="btn" onClick={() => setEditing(!editing)}>
              {editing ? "Show the change" : "Edit"}
            </button>
            <button type="button" className="btn" onClick={() => (setFix(undefined), setEditing(false))}>
              Cancel
            </button>
          </div>
        </div>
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
                const { [id]: _, ...rest } = fixed;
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
          <Action kind="small" busy="Claude is reading…" onClick={() => run(async () => setFix(await api.suggestFix(tree.path, log)))}>
            Fix for future runs
          </Action>
        )}
        {terminal && (
          <Action kind="small" disabled={session.asking || told} onClick={() => run(tell)}>
            {told ? "Sent to Claude" : "Tell the running session"}
          </Action>
        )}
        {terminal && session.asking && <span className="quiet">Answer Claude's question in the terminal first.</span>}
      </div>
    </>
  );
}
