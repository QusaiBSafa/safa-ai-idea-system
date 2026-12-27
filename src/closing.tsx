import { useEffect, useState } from "react";
import { api, type Ticket, type Worktree } from "./api";
import { repoOf } from "./logic";
import { closeTerminal, useSessions } from "./terminals";
import { Action, Dialog, Icon, useSafa } from "./ui";

/** Asks before a worktree moves to Closed. */
export function CloseDialog({ ticket, tree, done }: { ticket: Ticket; tree: Worktree; done: () => void }) {
  const { run, saveWork, go, reloadTrees, announceClosed } = useSafa();
  const sessions = useSessions().filter((s) => s.path === tree.path);
  const [changed, setChanged] = useState<number>();
  const [remove, setRemove] = useState(false);
  useEffect(() => {
    void run(async () => setChanged((await api.gitStatus(tree.path)).changed));
  }, [tree.path]);
  const running = sessions.some((s) => !s.closed);
  return (
    <Dialog title={`Close the worktree for ${ticket.key}?`} kind="confirm" onClose={done}>
      <div className="form">
        <p>
          {running && "The running terminal will stop. "}
          The worktree moves to Closed. Its folder and branch stay on this computer, so you can reopen it at any time.
        </p>
        <label className="tick">
          <input type="checkbox" checked={remove} disabled={changed !== 0} onChange={(e) => setRemove(e.target.checked)} />
          Also delete the folder to free disk space. The branch stays.
        </label>
        {!!changed && (
          <p className="quiet">
            Commit your {changed} changed {changed === 1 ? "file" : "files"} first, or they would be lost.
          </p>
        )}
        <div className="line">
          <button type="button" className="btn" onClick={done}>
            Cancel
          </button>
          <Action
            kind="main"
            busy="Closing…"
            onClick={() =>
              run(async () => {
                // Git goes first: if it refuses, nothing else has changed.
                if (remove) await api.removeWorktree(tree.path);
                sessions.forEach((s) => closeTerminal(s.key));
                saveWork(ticket.key, { closed: true, repo: tree.repo, branch: tree.branch, path: tree.path, title: ticket.title });
                if (remove) await reloadTrees();
                done();
                go({ name: "tickets" });
                announceClosed(ticket.key);
              })
            }
          >
            Close worktree
          </Action>
        </div>
      </div>
    </Dialog>
  );
}

/** Opens a closed worktree again, and makes its folder again if it was deleted. */
export function useReopen() {
  const { work, trees, settings, run, saveWork, reloadTrees, go } = useSafa();
  return (key: string) =>
    run(async () => {
      const w = work[key];
      let path = trees.find((t) => !t.main && t.path === w?.path)?.path;
      if (!path) {
        const repo = repoOf(settings.repos, w?.repo ?? "");
        if (!repo || !w?.branch) throw new Error("The repository of this worktree is no longer connected.");
        path = (await api.createWorktree(repo.path, key, repo.base, w.branch)).path;
        await reloadTrees();
      }
      saveWork(key, { closed: false, path });
      go({ name: "ticket", key });
    });
}

export function ClosedTrees() {
  const { work } = useSafa();
  const reopen = useReopen();
  const [show, setShow] = useState(true);
  const closed = Object.entries(work).filter(([, w]) => w.closed);
  if (!closed.length) return null;
  return (
    <nav aria-label="Closed worktrees" className="closed">
      <button type="button" aria-expanded={show} onClick={() => setShow(!show)}>
        <span aria-hidden="true">›</span>
        Closed {closed.length}
      </button>
      {show &&
        closed.map(([key, w]) => (
          <div key={key}>
            <div>
              <b>{key}</b>
              <button type="button" className="link" aria-label={`Reopen ${key}`} onClick={() => reopen(key)}>
                Reopen
              </button>
            </div>
            <small>{w.title}</small>
          </div>
        ))}
    </nav>
  );
}

export function ClosedNotice({ ticket }: { ticket: string }) {
  const reopen = useReopen();
  return (
    <div className="notice">
      <span>The worktree for this ticket is closed.</span>
      <Action kind="small" busy="Opening…" onClick={() => reopen(ticket)}>
        Reopen
      </Action>
    </div>
  );
}

export function ClosedToast({ ticket, dismiss }: { ticket: string; dismiss: () => void }) {
  const { work } = useSafa();
  const reopen = useReopen();
  // Reopening by another button makes this message untrue.
  if (!work[ticket]?.closed) return null;
  return (
    <div className="toast" role="status">
      <span>The worktree for {ticket} is closed.</span>
      <button
        type="button"
        className="link"
        onClick={() => {
          dismiss();
          void reopen(ticket);
        }}
      >
        Reopen
      </button>
      <button type="button" className="icon" aria-label="Dismiss" onClick={dismiss}>
        <Icon name="close" />
      </button>
    </div>
  );
}
