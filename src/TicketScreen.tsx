import { useCallback, useEffect, useState } from "react";
import { api, service, type Against, type Changed, type GitStatus, type Output as Made, type PullRequest, type Step, type Ticket, type TicketDetail, type Session, type Worktree } from "./api";
import { Said } from "./CatchUp";
import { Changes } from "./Changes";
import { CloseDialog, ClosedNotice } from "./closing";
import { Evals } from "./Evals";
import { Files, type Spot } from "./Files";
import { Output } from "./Output";
import { Reproduce } from "./Reproduce";
import { Summary } from "./Summary";
import { Workflow } from "./Workflow";
import { isShown, ticketTabs, type Tab } from "./hidden";
import { branchName, failedChecks, openTree, prFor, repoOf } from "./logic";
import { tokens } from "./taskLogic";
import { openTerminal, useSessions, type Session as Terminal } from "./terminals";
import { TokensPanel } from "./Usage";
import { Action, Dialog, Icon, PanelButton, Terminals, usePoll, useSnow } from "./ui";

export function TicketScreen({ id }: { id: string }) {
  const { state, trees, work, go, settings, saveWork, run, reloadTrees, usage, shut } = useSnow();
  const [terminal, setTerminal] = useState<Terminal>();
  const ticket = state.tickets.find((t) => t.key === id);
  const pr = prFor(state.prs, id);
  const linked = openTree(trees, id, work[id]);
  const [repo, setRepo] = useState(settings.repos[0]?.path ?? "");
  const [path, setPath] = useState("");
  const [closing, setClosing] = useState(false);
  const here = trees.find((w) => w.path === path) ?? linked;
  const place = here?.path ?? repo;
  const [picked, setTab] = useState<Tab>();
  const { tab, list } = ticketTabs(settings, picked, !!here);
  const noWork = !isShown(settings, "work") && tab !== "work";
  const running = useSessions().filter((s) => s.place === place && !s.closed).length;
  const [against, setAgainst] = useState<Against>("base");
  const [spot, setSpot] = useState<Spot>({ file: "", line: 0 });
  const [changes, setChanges] = useState<{ of: string; files: Changed[] }>();
  const of = `${here?.path} ${against}`;
  usePoll(
    () => {
      if (here) api.changedFiles(here.path, against).then((files) => setChanges({ of, files }), () => setChanges({ of, files: [] }));
    },
    5,
    [of],
  );
  const changed = changes?.of === of ? changes.files : undefined;
  const [made, setMade] = useState<Made[]>([]);
  const tree = here?.main ? undefined : here?.path;
  usePoll(() => api.listOutputs(id, tree).then(setMade, () => setMade([])), 5, [id, tree]);
  const [shown, setShown] = useState("");
  const [sessions, setSessions] = useState<Session[]>([]);
  const loadSessions = () => api.listSessions(id).then(setSessions, () => {});
  usePoll(loadSessions, 3, [id]);
  const evals = isShown(settings, "evals");
  const failed = evals ? failedChecks(sessions, work[id]?.fixed) : 0;

  if (!ticket)
    return (
      <div className="none">
        <p>{id} is no longer in your list of open tickets.</p>
        <button type="button" className="btn" onClick={() => go({ name: "tickets" })}>
          Back
        </button>
      </div>
    );

  const stage = pr?.state === "merged" ? 4 : pr ? 2 : linked ? 1 : 0;

  /** Every prompt needs a worktree, so nothing runs in the main folder by accident. */
  const start = (step: Step) =>
    run(async () => {
      if (!here || here.main) throw new Error("Create a worktree first. Prompts run there, so your main folder stays as it is.");
      await openTerminal("step", here.path, step.name, step.prompt, id);
    });

  const ship = here && !here.main && <Ship key={here.path} tree={here} ticket={ticket} pr={pr} seeChanges={tab === "changes" ? undefined : () => setTab("changes")} />;

  return (
    <>
      <header className="ticket-top">
        <div>
          <div className="line">
            {isShown(settings, "tickets") && (
              <button type="button" className="link" onClick={() => go({ name: "tickets" })}>
                <Icon name="back" size={14} />
                Tickets
              </button>
            )}
            <code>{id}</code>
            <span className="chip plain">{ticket.status}</span>
          </div>
          <h1>{ticket.title}</h1>
        </div>
        <ol className="track" aria-label="Progress">
          {["Ticket", "Worktree", "Pull request", "Merged"].map((name, i) => (
            <li key={name} className={i < stage ? "done" : i === stage ? "now" : ""} aria-current={i === stage ? "step" : undefined}>
              <i>{i < stage && <Icon name="check" size={11} />}</i>
              {name}
            </li>
          ))}
        </ol>
      </header>
      <div className="views">
        <div className="tabs" role="group" aria-label="Ticket views">
          {list.map(({ id: name, name: label }) => (
            <button key={name} type="button" aria-pressed={tab === name} onClick={() => setTab(name)}>
              {label}
              {name === "changes" && !!changed?.length && <span className="count">{changed.length}</span>}
              {name === "output" && !!made.length && <span className="count">{made.length}</span>}
              {name === "evals" && failed > 0 && <span className="count bad">{failed}</span>}
            </button>
          ))}
        </div>
        {here && <TreeBar here={here} linked={linked} pick={setPath} close={() => setClosing(true)} />}
      </div>
      {closing && linked && <CloseDialog ticket={ticket} tree={linked} done={() => setClosing(false)} />}
      {tab === "work" && <Summary key={id} ticket={ticket} />}
      <div className={`bench ${shut.left ? "no-left" : ""} ${shut.right ? "no-right" : ""}`} hidden={tab !== "work"}>
        {shut.left ? <Strip panel="left" name="Ticket details" /> : <Info ticket={ticket} />}
        <section className="center" aria-label="Worktree and terminals">
          {!here && work[id]?.closed && <ClosedNotice ticket={id} />}
          {!here && (
            <NewWorktree
              ticket={ticket}
              repo={repo}
              setRepo={setRepo}
              created={async (w) => {
                saveWork(id, { path: w.path, closed: false });
                await run(reloadTrees);
                if (settings.autoSwitch) {
                  setPath(w.path);
                  setTab("work"); // where the terminal is, also when this tab is hidden
                  await run(() => openTerminal("shell", w.path, "Shell"));
                }
              }}
            />
          )}
          <Terminals path={place} onShow={setTerminal} />
          {here && failed > 0 && (
            <div className="errbar">
              <div>
                <b>
                  {failed} failed {failed === 1 ? "check" : "checks"} in Claude sessions of this ticket
                </b>
                <p>See why, and fix the cause so the next run goes better.</p>
              </div>
              <button type="button" className="btn small" onClick={() => setTab("evals")}>
                See evals
              </button>
            </div>
          )}
          <TokensPanel
            record={terminal?.record}
            ai={sessions.find((s) => s.id === terminal?.record)?.ai || settings.ai}
            all={
              sessions.length > 1 && (
                <div className="line">
                  <span>
                    All {sessions.length} sessions of this ticket: {tokens(usage?.tickets[id] ?? 0)}
                  </span>
                  {evals && (
                    <button type="button" className="link" onClick={() => setTab("evals")}>
                      See all
                    </button>
                  )}
                </div>
              )
            }
          >
            {!noWork && ship}
          </TokensPanel>
        </section>
        {shut.right ? <Strip panel="right" name="Suggested workflow" /> : <section className="right" aria-label="Suggested workflow">
          <PanelButton panel="right" />
          {pr && <PullPanel pr={pr} />}
          <Reproduce
            ticket={ticket}
            repo={here?.repo ?? repo}
            tree={here}
            showOutput={(session) => {
              setShown(session);
              setTab("output");
            }}
          />
          <Workflow ticket={ticket} repo={here?.repo ?? repo} tree={here} path={place} start={start} sessions={sessions} shown={tab === "work"} />
        </section>}
      </div>
      {here && tab === "changes" && (
        <Changes
          key={here.path}
          tree={here}
          changed={changed}
          against={against}
          setAgainst={setAgainst}
          openInFiles={(file) => {
            setSpot({ file, line: 0 });
            setTab("files");
          }}
        />
      )}
      {here && tab === "evals" && <Evals key={here.path} ticket={id} tree={here} sessions={sessions} reload={loadSessions} />}
      {here && tab === "output" && <Output ticket={id} items={made} first={shown} />}
      {here && tab === "files" && <Files key={here.path} tree={here} changed={changed ?? []} spot={spot} setSpot={setSpot} />}
      {here && noWork && (
        <div className="no-work">
          {ship}
          {running > 0 && (
            <div className="line running">
              <Icon name="terminal" />
              <span>{running === 1 ? "1 terminal is still running." : `${running} terminals are still running.`}</span>
              <button type="button" className="link" onClick={() => setTab("work")}>
                {running === 1 ? "Open it" : "Open them"}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** What is left of a part of the screen that was collapsed. */
const Strip = ({ panel, name }: { panel: "left" | "right"; name: string }) => (
  <section className={`strip at-${panel}`} aria-label={name}>
    <PanelButton panel={panel} />
    <span>{name}</span>
  </section>
);

function Info({ ticket }: { ticket: Ticket }) {
  const { run } = useSnow();
  const [detail, setDetail] = useState<TicketDetail>();
  const [problem, setProblem] = useState("");
  const [comment, setComment] = useState("");
  const load = useCallback(() => {
    service<TicketDetail>("ticket.get", { key: ticket.key }).then(setDetail, (e) => setProblem(String(e)));
  }, [ticket.key]);
  useEffect(load, [load]);
  return (
    <section className="info" aria-label="Ticket details">
      <PanelButton panel="left" />
      {problem && <p>{problem}</p>}
      {!detail && !problem && <p className="quiet">Loading the ticket…</p>}
      {detail && (
        <>
          <div>
            <h2>Description</h2>
            <p className="text">{detail.description || "This ticket has no description."}</p>
          </div>
          <div>
            <h2>Comments</h2>
            {detail.comments.length === 0 && <p className="quiet">No comments yet.</p>}
            {detail.comments.map((c, i) => (
              <Said key={i} by={c.mine ? "You" : c.by} at={c.at} text={c.text} />
            ))}
          </div>
          <div className="reply">
            <label htmlFor="comment">Add a comment</label>
            <textarea id="comment" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
            <Action
              kind="small"
              busy="Posting…"
              disabled={!comment.trim()}
              onClick={() =>
                run(async () => {
                  await service("ticket.comment", { key: ticket.key, text: comment });
                  setComment("");
                  load();
                })
              }
            >
              Post to Jira
            </Action>
          </div>
          {detail.transitions.length > 0 && (
            <label>
              Move ticket to
              <select
                value=""
                onChange={(e) =>
                  run(async () => {
                    await service("ticket.move", { key: ticket.key, transition: e.target.value });
                    load();
                    await service("sync");
                  })
                }
              >
                <option value="">Choose a status</option>
                {detail.transitions.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      <button type="button" className="btn small" onClick={() => run(() => api.openLink(ticket.url))}>
        <Icon name="out" size={15} />
        Open in Jira
      </button>
    </section>
  );
}

function NewWorktree({ ticket, repo, setRepo, created }: { ticket: Ticket; repo: string; setRepo: (r: string) => void; created: (w: Worktree) => Promise<void> }) {
  const { settings, saveSettings, run, go } = useSnow();
  const [branches, setBranches] = useState<string[]>([]);
  const [base, setBase] = useState("");
  const [branch, setBranch] = useState(() => branchName(ticket));
  const info = repoOf(settings.repos, repo);
  useEffect(() => {
    if (!repo) return;
    setBase(info?.base ?? "");
    void run(async () => setBranches(await api.branches(repo)));
  }, [repo]);
  if (!info)
    return (
      <div className="new-tree">
        <h2>Add a repository first</h2>
        <p>Snow creates worktrees from repositories on this computer.</p>
        <button type="button" className="btn main" onClick={() => go({ name: "settings", part: "repos" })}>
          Open Settings
        </button>
      </div>
    );
  return (
    <div className="new-tree">
      <div>
        <h2>Create a worktree for this ticket</h2>
        <p>You get a separate folder and branch, so your other work stays as it is.</p>
      </div>
      <div className="fields">
        <label>
          Repository
          <select value={repo} onChange={(e) => setRepo(e.target.value)}>
            {settings.repos.map((r) => (
              <option key={r.path} value={r.path}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Start from
          <select value={base} onChange={(e) => setBase(e.target.value)}>
            {[...new Set([info.base, ...branches])].map((b) => (
              <option key={b}>{b}</option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Branch name
        <input className="mono" value={branch} onChange={(e) => setBranch(e.target.value)} />
      </label>
      <div className="line">
        <Action
          kind="main"
          busy="Creating…"
          disabled={!branch.trim()}
          onClick={async () => {
            const w = await run(() => api.createWorktree(repo, ticket.key, base, branch.trim()));
            if (w) await created(w);
          }}
        >
          <Icon name="branch" />
          Create worktree
        </Action>
        <label className="tick">
          <input type="checkbox" checked={settings.autoSwitch} onChange={(e) => saveSettings({ autoSwitch: e.target.checked })} />
          Open a terminal in it when it is ready
        </label>
      </div>
    </div>
  );
}

function TreeBar({ here, linked, pick, close }: { here: Worktree; linked?: Worktree; pick: (path: string) => void; close: () => void }) {
  const { trees, settings } = useSnow();
  return (
    <div className="tree-bar">
      <label htmlFor="tree">
        <Icon name="branch" size={16} />
        Worktree
      </label>
      <select id="tree" className="mono" value={here.path} onChange={(e) => pick(e.target.value)}>
        {trees.map((w) => (
          <option key={w.path} value={w.path}>
            {repoOf(settings.repos, w.repo)?.name}: {w.branch || "detached"}
            {w.main ? " (main folder)" : ""}
          </option>
        ))}
      </select>
      {here === linked && (
        <button type="button" className="btn small" onClick={close}>
          Close worktree
        </button>
      )}
    </div>
  );
}

/** What is not on the server yet. Nothing leaves this computer until a button here is pressed. */
function Ship({ tree, ticket, pr, seeChanges }: { tree: Worktree; ticket: Ticket; pr?: PullRequest; seeChanges?: () => void }) {
  const { run, settings } = useSnow();
  const [status, setStatus] = useState<GitStatus>();
  const [diff, setDiff] = useState<string>();
  const [form, setForm] = useState(false);
  const refresh = useCallback(() => api.gitStatus(tree.path).then(setStatus, () => setStatus(undefined)), [tree.path]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => document.visibilityState === "visible" && void refresh(), 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  if (!status) return null;
  const commits = `${status.ahead} ${status.ahead === 1 ? "commit" : "commits"}`;
  const openPr = pr?.state === "open" ? pr : undefined;
  const base = repoOf(settings.repos, tree.repo)?.base ?? "main";
  if (status.ahead > 0)
    return (
      <div className="ship quiet-bar">
        <span>
          {commits} not pushed{openPr && ` to pull request #${openPr.number}`} yet.
          {status.changed > 0 && ` ${status.changed} changed ${status.changed === 1 ? "file" : "files"} not committed.`}
        </span>
        <Action kind="small" onClick={() => run(async () => setDiff(await api.gitDiff(tree.path)))}>See changes</Action>
        <Action
          kind="small"
          busy="Pushing…"
          onClick={() =>
            run(async () => {
              await api.gitPush(tree.path);
              await refresh();
              if (openPr) await service("sync");
            })
          }
        >
          Push {status.ahead === 1 ? "commit" : "commits"}
        </Action>
        {diff !== undefined && (
          <Dialog title={`What Snow will push: ${commits}`} onClose={() => setDiff(undefined)}>
            <Diff text={diff} />
          </Dialog>
        )}
      </div>
    );
  if (status.pushed && !openPr && pr?.state !== "merged")
    return (
      <div className="ship calm">
        <div>
          <b>Your branch is on the server.</b>
          <p>Open a pull request when it is ready for review.</p>
        </div>
        <button type="button" className="btn main" onClick={() => setForm(true)}>
          Open a pull request
        </button>
        {form && <NewPull tree={tree} ticket={ticket} branch={status.branch} base={base} close={() => setForm(false)} />}
      </div>
    );
  return (
    <div className="ship quiet-bar">
      <span>{status.changed > 0 ? `${status.changed} changed ${status.changed === 1 ? "file" : "files"}, not committed yet.` : "Nothing to push."}</span>
      {seeChanges && (
        <button type="button" className="link" onClick={seeChanges}>
          See changes
        </button>
      )}
    </div>
  );
}

const Diff = ({ text }: { text: string }) => (
  <pre className="diff" tabIndex={0}>
    {text.split("\n").map((l, i) => (
      <span key={i} className={/^\+(?!\+\+ )/.test(l) ? "add" : /^-(?!-- )/.test(l) ? "del" : l.startsWith("diff ") ? "file" : ""}>
        {l + "\n"}
      </span>
    ))}
  </pre>
);

function NewPull({ tree, ticket, branch, base, close }: { tree: Worktree; ticket: Ticket; branch: string; base: string; close: () => void }) {
  const { run } = useSnow();
  const [title, setTitle] = useState(`${ticket.key} ${ticket.title}`);
  const [text, setText] = useState(`${ticket.url}\n`);
  return (
    <Dialog title="Open a pull request" onClose={close}>
      <div className="form">
        <p>
          From <code>{branch}</code> into <code>{base}</code>
        </p>
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          Description
          <textarea rows={7} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <Action
          kind="main"
          busy="Opening…"
          disabled={!title.trim()}
          onClick={() =>
            run(async () => {
              await service("pr.create", { repo: tree.repo, title, description: text, branch, base });
              close();
              await service("sync");
            })
          }
        >
          Open pull request
        </Action>
      </div>
    </Dialog>
  );
}

const builds = { passed: ["Passed", "good"], failed: ["Failed", "bad"], running: ["Running", "busy"], none: ["No builds", "plain"] };

function PullPanel({ pr }: { pr: PullRequest }) {
  const { run } = useSnow();
  const host = pr.host === "github" ? "GitHub" : "Bitbucket";
  const [text, tone] = builds[pr.build];
  return (
    <div>
      <div className="line">
        <h2>Pull request #{pr.number}</h2>
        <span className="end quiet">{pr.state === "merged" ? "Merged" : host}</span>
      </div>
      {pr.state === "open" && (
        <dl>
          <div>
            <dt>Build</dt>
            <dd>
              <span className={`chip ${tone}`}>{text}</span>
            </dd>
          </div>
          <div>
            <dt>Approvals</dt>
            <dd>
              {pr.approvals} of {Math.max(pr.reviewers, pr.approvals)}
            </dd>
          </div>
          <div>
            <dt>Waiting for</dt>
            <dd>{pr.waitingFor.join(", ") || "Nobody"}</dd>
          </div>
          <div>
            <dt>Merge conflicts</dt>
            <dd>{{ yes: "Yes", no: "None", unknown: "Not known yet" }[pr.conflicts]}</dd>
          </div>
        </dl>
      )}
      {pr.comments
        .filter((c) => !c.mine)
        .map((c) => (
          <div key={c.id} className="why">
            <b>{c.by}</b> <small>{c.path}</small>
            <p>{c.text}</p>
          </div>
        ))}
      <button type="button" className="btn small" onClick={() => run(() => api.openLink(pr.url))}>
        <Icon name="out" size={15} />
        Open in {host}
      </button>
    </div>
  );
}
