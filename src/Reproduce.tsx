import { useState } from "react";
import { api, service, type Report, type Ticket, type Worktree } from "./api";
import { closeTerminal, openTerminal, useSessions } from "./terminals";
import { Action, Icon, usePoll, useSnow } from "./ui";

export function Reproduce({ ticket, repo, tree, showOutput }: { ticket: Ticket; repo: string; tree?: Worktree; showOutput: (session: string) => void }) {
  const { work, saveWork, run, settings } = useSnow();
  const terminals = useSessions();
  const [show, setShow] = useState(false);
  const [writing, setWriting] = useState(false);
  const [report, setReport] = useState<{ of: string; value: Report }>();
  const prompt = work[ticket.key]?.reproduce ?? "";
  const session = work[ticket.key]?.reproduceSession ?? "";
  usePoll(
    () => {
      if (session) api.sessionReport(ticket.key, session).then((value) => setReport({ of: session, value }), () => setReport(undefined));
    },
    2,
    [ticket.key, session],
  );
  const title = (
    <div className="line">
      <h2>Reproduce the issue</h2>
      {settings.ai !== "codex" && (
        <button
          type="button"
          className="link"
          onClick={() => {
            setShow(!show);
            if (!show && !prompt) void write();
          }}
        >
          {show ? "Hide prompt" : "Show prompt"}
        </button>
      )}
    </div>
  );
  /** The AI writes the prompt once. After that it is the user's to edit. */
  async function write() {
    if (writing) return undefined;
    setWriting(true);
    const text = await run(async () => {
      if (!repo) throw new Error("Add a repository in Connections first.");
      return service<string>("reproduce.prompt", { key: ticket.key, repo });
    });
    if (text) saveWork(ticket.key, { reproduce: text });
    setWriting(false);
    return text;
  }
  const start = () =>
    run(async () => {
      if (!tree || tree.main) throw new Error("Create a worktree first. Steps run there, so your main folder stays as it is.");
      const text = prompt.trim() || (await write());
      if (!text) return;
      const terminal = await openTerminal("reproduce", tree.path, "Reproduce", text, ticket.key);
      saveWork(ticket.key, { reproduceSession: terminal.record });
    });
  if (settings.ai === "codex")
    return (
      <div className="stack reproduce">
        {title}
        <p className="quiet">Reproducing needs Claude Code. Choose it in Connections.</p>
      </div>
    );
  const now = report?.of === session ? report.value : undefined;
  const state = now?.result ? "done" : now?.running ? "busy" : now ? "ended" : "idle";
  return (
    <div className="stack reproduce">
      {title}
      {state === "idle" && !writing && <p className="quiet">Claude starts the app, repeats the problem in a browser and takes screenshots.</p>}
      {writing && <p className="quiet" aria-live="polite">Claude is writing the prompt from this ticket…</p>}
      {show && !writing && (
        <label>
          Prompt, written from this ticket
          <textarea rows={12} value={prompt} placeholder="Press Reproduce the issue to write a new one." onChange={(e) => saveWork(ticket.key, { reproduce: e.target.value })} />
        </label>
      )}
      {(state === "idle" || state === "ended") && (
        <>
          {state === "ended" && <p>The session ended without a result.</p>}
          <Action kind="main" busy="Starting…" disabled={writing} onClick={start}>
            <Icon name="play" size={15} />
            {state === "ended" ? "Run again" : "Reproduce the issue"}
          </Action>
        </>
      )}
      {state === "busy" && (
        <div className="panel-box busy" aria-live="polite">
          <b>Claude is reproducing the issue</b>
          <ul>
            {now!.progress.map((p, i) => (
              <li key={i}>
                {p.done ? <Icon name="check" size={14} /> : <i />}
                {p.text}
              </li>
            ))}
            {!now!.progress.length && <li>Watch the terminal. It may ask you a question.</li>}
          </ul>
          <div className="line">
            <button
              type="button"
              className="btn small"
              onClick={() => {
                const own = terminals.find((t) => t.record === session);
                if (own) closeTerminal(own.key);
                saveWork(ticket.key, { reproduceSession: "" });
              }}
            >
              Stop
            </button>
          </div>
        </div>
      )}
      {state === "done" && (
        <div className="panel-box">
          <b>{now!.result!.happened ? "The issue happened" : "The issue did not happen"}</b>
          <p>{now!.result!.summary}</p>
          <div className="line">
            <button type="button" className="btn small main" onClick={() => showOutput(session)}>
              {now!.result!.screenshots ? `See ${now!.result!.screenshots} ${now!.result!.screenshots === 1 ? "screenshot" : "screenshots"}` : "See the output"}
            </button>
            <Action kind="small" busy="Starting…" onClick={start}>
              Run again
            </Action>
          </div>
        </div>
      )}
    </div>
  );
}
