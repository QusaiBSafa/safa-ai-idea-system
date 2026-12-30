import { useState } from "react";
import { service, type Session, type Step, type Ticket, type Worktree } from "./api";
import { Skills } from "./Skills";
import { accountName, tokens } from "./taskLogic";
import { Action, Choice, Icon, useSnow } from "./ui";
import { useWriting } from "./writing";

const title = "Suggested workflow";

/** One prompt that takes the ticket from start to finish. The AI writes it, and the user can change it. */
export function Workflow({ ticket, repo, tree, path, start, sessions, shown }: { ticket: Ticket; repo: string; tree?: Worktree; path: string; start: (s: Step) => Promise<unknown> | void; sessions: Session[]; shown: boolean }) {
  const { work, saveWork, settings, usage, go, say } = useSnow();
  const [view, setView] = useState<"prompt" | "skills">("prompt");
  const ai = accountName(settings.ai);
  const { prompt, promptEdited } = work[ticket.key] ?? {};
  const ready = !!tree && !tree.main;
  const { busy, error, write } = useWriting(`prompt ${ticket.key}`, ready && shown && prompt === undefined, async () => {
    const text = await service<string>("workflow.suggest", { key: ticket.key, repo });
    saveWork(ticket.key, { prompt: text, promptEdited: false });
    if (promptEdited) say(`${ai} wrote a new prompt.`, () => saveWork(ticket.key, { prompt, promptEdited }));
  });
  const own = sessions.filter((s) => s.name === title);
  const used = own.reduce((n, s) => n + (usage?.sessions[s.id]?.total ?? 0), 0);
  const guided = !!settings.workflow.trim();
  const toSettings = (text: string) => (
    <button type="button" className="link" onClick={() => go({ name: "settings", part: "workflow" })}>
      {text}
    </button>
  );
  return (
    <div className="workflow">
      <div className="line">
        <h2>{title}</h2>
        <Choice label="Show" value={view} onChange={setView} options={[["prompt", "Prompt"], ["skills", "Skills"]]} />
      </div>
      {view === "skills" ? (
        <Skills ticket={ticket} repo={repo} path={path} start={start} />
      ) : !ready ? (
        <p className="quiet">Create the worktree first. {ai} then writes one prompt here that takes this ticket from start to finish. You can change it before you run it.</p>
      ) : busy ? (
        <div className="writing" aria-live="polite">
          <b>{ai} is writing the prompt…</b>
          <p>It reads this ticket{guided ? ", the code, and your text in Settings" : " and the code"}.</p>
        </div>
      ) : (
        <>
          {error && <p role="alert">{error}</p>}
          <p className="quiet from">
            {promptEdited || prompt === undefined ? (
              <>{promptEdited ? "You changed this prompt." : "Write a prompt here, or let the AI write it."}</>
            ) : guided ? (
              <>Written by AI from this ticket and {toSettings("your text in Settings")}.</>
            ) : (
              <>Written by AI from this ticket. {toSettings("Say how you like to work")}</>
            )}
          </p>
          <textarea aria-label="Prompt for this ticket" rows={10} value={prompt ?? ""} onChange={(e) => saveWork(ticket.key, { prompt: e.target.value, promptEdited: true })} />
          <div className="line">
            <Action kind="small main" disabled={!prompt?.trim()} onClick={() => start({ name: title, prompt: prompt ?? "" })}>
              <Icon name="play" size={14} />
              {own.length ? "Run again" : "Run in a terminal"}
            </Action>
            <button type="button" className="btn small" onClick={write}>
              {prompt === undefined ? "Write it" : "Write again"}
            </button>
            {used > 0 && <span className="end quiet">{own.some((s) => s.running) ? `Running, ${tokens(used)}` : `${tokens(used)} tokens`}</span>}
          </div>
        </>
      )}
      <p className="quiet">Snow pushes code and opens pull requests only when you press the button.</p>
    </div>
  );
}
