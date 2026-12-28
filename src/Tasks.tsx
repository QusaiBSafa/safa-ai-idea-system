import { useEffect, useState, type FormEvent } from "react";
import { api, service, type Output as Saved, type Session, type Task, type TaskRun } from "./api";
import { Output } from "./Output";
import {
  accountName, accountOf, aiName, blankForm, chipOf, everyText, folderName, formOf, formProblem, formSummary, formTime, fullLimit, groupsOf, headlines, isSet,
  letAI, lower, nextAt, nextText, placeOf, resetText, runMeta, statusOf, subText, talkPrompt, ticketIn, timeText, tokens, waitText, whens, whenText,
  type Filter, type Form,
} from "./taskLogic";
import { openTerminal, useSessions, type Session as Terminal } from "./terminals";
import { Action, Choice, Dialog, Icon, Terminals, usePoll, useSafa } from "./ui";
import { TokensPanel } from "./Usage";

type View = { name: "detail" } | { name: "talk"; folder: string } | { name: "form"; form: Form };

const inHour = () => new Date(Math.ceil((Date.now() + 36e5) / 6e4) * 6e4);
const tomorrow = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 9);
};

/** The answers to a reminder, here and in the message that pops up. */
export function useReminder() {
  const { run, say } = useSafa();
  const snooze = (t: Task, until: Date) =>
    run(async () => {
      await service("task.snooze", { id: t.id, until: until.toISOString() });
      say(`Safa reminds you again ${lower(whenText(until.toISOString())).replace(/^today,/, "at").replace(/,/, " at")}.`);
    });
  return {
    done: (t: Task) =>
      run(async () => {
        await service("task.done", { id: t.id, on: true });
        say("Marked as done.");
      }),
    hour: (t: Task) => snooze(t, inHour()),
    tomorrow: (t: Task) => snooze(t, tomorrow()),
  };
}

export function Tasks({ first }: { first?: string }) {
  const { state, settings } = useSafa();
  const ai = settings.ai;
  const tasks = state.tasks;
  const [filter, setFilter] = useState<Filter>("all");
  const groups = groupsOf(tasks, filter);
  const [picked, setPicked] = useState(first ?? "");
  const [view, setView] = useState<View>({ name: "detail" });
  useEffect(() => {
    if (first) (setPicked(first), setView({ name: "detail" }));
  }, [first]);
  // Opens at the first task, and stays at the one it opened at.
  const top = groups[0]?.[1][0]?.id ?? "";
  useEffect(() => setPicked((p) => p || top), [top]);
  const task = tasks.find((t) => t.id === picked);
  const [head, sub] = headlines(tasks, ai);
  const add = (kind: Task["kind"]) => setView({ name: "form", form: blankForm(kind, settings) });
  const show = (id: string) => {
    setPicked(id);
    setView({ name: "detail" });
  };
  const buttons = (
    <>
      <button type="button" className="btn" onClick={() => add("note")}>
        <Icon name="note" />
        Add a note
      </button>
      <button type="button" className="btn main" onClick={() => add("task")}>
        <Icon name="plus" />
        Add a task
      </button>
    </>
  );
  return (
    <>
      <header className="top">
        <div>
          <h1>{head}</h1>
          <p>{sub}</p>
        </div>
        {tasks.length > 0 && buttons}
      </header>
      <LimitBanner />
      {!tasks.length && view.name !== "form" ? (
        <Welcome ai={ai}>{buttons}</Welcome>
      ) : (
        <div className={`split tasks ${tasks.length ? "" : "alone"}`}>
          {tasks.length > 0 && (
            <section className="items" aria-label="Tasks and notes">
              <div className="show">
                <Choice label="Show" value={filter} onChange={setFilter} options={[["all", "All"], ["task", "Tasks"], ["note", "Notes"], ["claude", `${aiName(ai)} runs it`]]} />
              </div>
              {groups.map(([name, list]) => (
                <div key={name}>
                  <h2>{name}</h2>
                  {list.map((t) => (
                    <Row key={t.id} task={t} on={t.id === picked && view.name !== "form"} pick={() => show(t.id)} />
                  ))}
                </div>
              ))}
              {!groups.length && <p className="nothing">Nothing here.</p>}
            </section>
          )}
          <section className={view.name === "talk" ? "talk" : "detail"} aria-label="Details">
            {view.name === "form" && <TaskForm key={view.form.id + view.form.mode} start={view.form} close={(id) => show(id ?? picked)} />}
            {view.name === "talk" && task && <Talk key={task.id} task={task} folder={view.folder} back={() => setView({ name: "detail" })} />}
            {view.name === "detail" && task && (
              <Detail
                key={task.id}
                task={task}
                form={(mode) => setView({ name: "form", form: formOf(task, mode, settings) })}
                talk={(folder) => setView({ name: "talk", folder })}
                gone={() => setPicked("")}
              />
            )}
            {view.name !== "form" && !task && <p className="quiet">Choose a task or a note to see it here.</p>}
          </section>
        </div>
      )}
    </>
  );
}

function Welcome({ ai, children }: { ai: string; children: React.ReactNode }) {
  const name = aiName(ai);
  return (
    <div className="welcome">
      <div>
        <h2>Keep the work that has no ticket here</h2>
        <p>Write a task or a note, and choose what happens next.</p>
      </div>
      <ul>
        <li>
          <Icon name="bell" size={22} />
          <b>Get a reminder</b>
          <span className="quiet">At a time you choose, once or on repeat.</span>
        </li>
        <li>
          <Icon name="terminal" size={22} />
          <b>Talk to {name}</b>
          <span className="quiet">In a terminal of its own, about this one task.</span>
        </li>
        <li>
          <Icon name="repeat" size={22} />
          <b>Let {name} do it</b>
          <span className="quiet">On a schedule, with the result waiting here.</span>
        </li>
      </ul>
      <div className="line">{children}</div>
    </div>
  );
}

/** Shown while the plan has nothing left, because scheduled tasks wait then. */
function LimitBanner() {
  const { usage, settings, tools, state, switchAI } = useSafa();
  const full = settings.aiAuth === "key" ? undefined : fullLimit(accountOf(usage, settings.ai));
  if (!full) return null;
  const other = settings.ai === "codex" ? "claude" : "codex";
  const waiting = state.tasks.filter((t) => statusOf(t) === "waits").length;
  const again = resetText(full.resets);
  return (
    <div className="errors" role="status">
      <span>
        <b>
          {accountName(settings.ai)} reached its {full.name === "Weekly limit" ? "weekly" : "5-hour"} limit.
        </b>{" "}
        It can work again {again.startsWith("tomorrow") ? "" : /\d/.test(again) ? "at " : "on "}{again}.
        {waiting > 0 && ` ${waiting} scheduled ${waiting === 1 ? "task waits" : "tasks wait"} until then.`}
      </span>
      {tools.includes(other) && (
        <button type="button" className="btn small" onClick={() => switchAI(other, full.resets)}>
          Use {accountName(other)} until then
        </button>
      )}
    </div>
  );
}

function Row({ task: t, on, pick }: { task: Task; on: boolean; pick: () => void }) {
  const { settings, run } = useSafa();
  const chip = chipOf(t, settings.ai);
  return (
    <div className={`task-row ${t.done ? "done" : ""} ${on ? "on" : ""}`}>
      <span>
        {t.act === "claude" ? (
          <Icon name="repeat" size={18} />
        ) : t.kind === "note" ? (
          <Icon name="note" size={18} />
        ) : (
          <input type="checkbox" checked={t.done} aria-label={`Done: ${t.title}`} onChange={() => run(() => service("task.done", { id: t.id, on: !t.done }))} />
        )}
      </span>
      <button type="button" aria-pressed={on} onClick={pick}>
        <b>{t.title}</b>
        <span>
          {chip && <span className={`chip ${chip[1]}`}>{chip[0]}</span>}
          {subText(t, settings.ai)}
        </span>
      </button>
    </div>
  );
}

function Detail({ task: t, form, talk, gone }: { task: Task; form: (mode: "edit" | "schedule") => void; talk: (folder: string) => void; gone: () => void }) {
  const { settings, state, tasksDir, run, go } = useSafa();
  const remind = useReminder();
  const live = useSessions().find((s) => s.place === placeOf(t) && s.kind === "talk" && !s.closed);
  const [talks, setTalks] = useState<Session[]>([]);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [reading, setReading] = useState("");
  const [deleting, setDeleting] = useState(false);
  usePoll(() => api.listSessions(placeOf(t)).then(setTalks, () => {}), 5, [t.id]);
  usePoll(() => api.listOutputs(placeOf(t)).then(setSaved, () => {}), 5, [t.id]);
  const ai = settings.ai;
  const name = aiName(ai);
  const status = statusOf(t);
  const claude = t.act === "claude";
  const last = t.runs[0];
  // While something new runs, the result before it stays readable.
  const report = last && last.status !== "question" ? (last.status === "busy" ? undefined : last) : undefined;
  const earlier = t.runs.slice(1);
  const ticket = ticketIn(t, state.tickets);
  const earlierTalk = talks.find((s) => s.ai !== "codex" && !s.running);
  const start = (folder: string, prompt: string, resume?: string) =>
    run(async () => {
      await openTerminal("talk", folder || tasksDir, name, prompt, placeOf(t), { place: placeOf(t), resume });
      talk(folder || tasksDir);
    });
  /** Goes on in the session of a run, which knows everything it did. */
  const aboutRun = async (r: TaskRun, prompt = "") => {
    const same = r.ai === "claude" && ai === "claude" && r.session && r.path;
    return same ? start(r.path, prompt, r.session) : start(r.path || t.folder, talkPrompt(t, r));
  };
  const openTalk = () => (live ? talk(live.path) : start(t.folder || (claude ? "" : (settings.repos[0]?.path ?? "")), talkPrompt(t)));
  const every = everyText(t.at, t.repeat);

  return (
    <div className="task">
      <div>
        <div className="line">
          <span className="chip plain">{t.kind === "note" ? "Note" : claude ? `Task for ${name}` : "Task"}</span>
          {ticket && (
            <button type="button" className="link mono" onClick={() => go({ name: "ticket", key: ticket })}>
              {ticket}
            </button>
          )}
          <span className="end line">
            <button type="button" className="btn small" onClick={() => form("edit")}>
              Edit
            </button>
            <button type="button" className="icon quiet" aria-label="Delete" title="Delete" onClick={() => setDeleting(true)}>
              <Icon name="trash" size={18} />
            </button>
          </span>
        </div>
        <h2>{t.title}</h2>
      </div>
      {status === "due" && (
        <div className="box wait line">
          <b>This reminder was for {lower(whenText(t.due))}.</b>
          <Action kind="small" onClick={() => remind.done(t)}>
            Done
          </Action>
          <Action kind="small" onClick={() => remind.hour(t)}>
            In 1 hour
          </Action>
          <Action kind="small" onClick={() => remind.tomorrow(t)}>
            Tomorrow
          </Action>
        </div>
      )}
      {t.text && <p className="words">{t.text}</p>}
      {!claude && status !== "due" && (
        <div className="when">
          <Icon name="bell" size={18} />
          <span>
            {t.done ? "Done" : isSet(nextAt(t)) ? `Reminder: ${whenText(nextAt(t))}` : "No reminder"}
            {!t.done && every && `. ${every}`}
          </span>
          <button type="button" className="link" onClick={() => form("edit")}>
            {isSet(nextAt(t)) ? "Change" : "Add a reminder"}
          </button>
        </div>
      )}
      {claude && (
        <div className="when">
          <Icon name="clock" size={18} />
          <span>
            <b>{every || (isSet(t.at) ? whenText(t.at).replace(",", " at") : "Runs once")}</b>
            <small>{nextText(t, settings.repos)}</small>
          </span>
          <Action kind="small" disabled={["busy", "queued"].includes(status)} onClick={() => run(() => service("task.run", { id: t.id }))}>
            <Icon name="play" size={14} />
            Run now
          </Action>
          <Action kind="small" onClick={() => run(() => service("task.pause", { id: t.id, on: !t.paused }))}>
            {t.paused ? "Turn on" : "Pause"}
          </Action>
          <button type="button" className="btn small" onClick={() => form("schedule")}>
            Change
          </button>
        </div>
      )}
      {status === "busy" && (
        <div className="box busy" role="status">
          <b>{aiName(last.ai)} is working on this</b>
          <p>Safa tells you when the result is ready.</p>
        </div>
      )}
      {status === "queued" && (
        <div className="box busy" role="status">
          <b>This starts soon</b>
          <p>Scheduled tasks run one after another.</p>
        </div>
      )}
      {status === "waits" && (
        <div className="box wait">
          <b>This waits until {resetText(t.until)}</b>
          <p>{waitText(t, ai)}</p>
        </div>
      )}
      {status === "question" && last.question && <Ask task={t} run={last} terminal={() => run(async () => {
        await aboutRun(last, "I am at the computer now. Ask me your question again in plain words, not as JSON, and wait for my answer.");
        await service("task.read", { id: t.id });
      })} />}
      {report && report.status !== "moved" && (
        <div className="report">
          <div className="line">
            <h3>{report.status === "failed" ? `${aiName(report.ai)} could not finish` : report.head}</h3>
            <small>{runMeta(report)}</small>
          </div>
          <div className="card">
            {report.status === "failed" && <p>{report.error}</p>}
            {report.items.map((p, i) => (
              <div key={i}>
                {p.title && <b>{p.title}</b>}
                {p.detail && <p>{p.detail}</p>}
              </div>
            ))}
            {report.status === "ready" && !report.items.length && <p>There is nothing more to say.</p>}
            {report.branch && (
              <p>
                The changes are in the branch <code>{report.branch}</code>. Nothing was pushed.
              </p>
            )}
          </div>
          <div className="line">
            {report.status === "ready" && (
              <Action kind="small main" busy="Opening…" onClick={() => aboutRun(report)}>
                <Icon name="terminal" size={15} />
                Ask {name} about it
              </Action>
            )}
            {!report.seen && !t.done && (
              <Action kind="small" onClick={() => run(() => service("task.read", { id: t.id }))}>
                Mark as read
              </Action>
            )}
          </div>
        </div>
      )}
      {!claude && earlierTalk && !live && (
        <div>
          <h3>Earlier talk with Claude</h3>
          <div className="card line">
            <span>
              {earlierTalk.about || "About this " + t.kind}
              <TalkMeta session={earlierTalk} />
            </span>
            {ai === "claude" && (
              <Action kind="small" busy="Opening…" onClick={() => start(earlierTalk.path, "", earlierTalk.id)}>
                <Icon name="terminal" size={15} />
                Continue
              </Action>
            )}
          </div>
        </div>
      )}
      {saved.length > 0 && (
        <div>
          <h3>Saved with this {t.kind}</h3>
          <ul className="saved-list">
            {saved.map((o) => (
              <li key={`${o.session}/${o.file}`}>
                <button type="button" className="link" onClick={() => setReading(o.session)}>
                  {o.title}
                </button>
                <small>{whenText(new Date(o.at).toISOString())}</small>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!claude && !t.done && (
        <div>
          <h3>Get help from {name}</h3>
          <div className="help">
            <div className="card">
              <b>Talk about it now</b>
              <p>
                Opens a terminal here. {name} already knows what this {t.kind} says.
              </p>
              <Action kind="small main" busy="Opening…" onClick={openTalk}>
                <Icon name="terminal" size={15} />
                Open terminal
              </Action>
            </div>
            <div className="card">
              <b>Do it for me later</b>
              <p>{name} does it at the time you choose, once or on repeat, and shows you the result.</p>
              <button type="button" className="btn small" onClick={() => form("schedule")}>
                <Icon name="clock" size={15} />
                Schedule
              </button>
            </div>
          </div>
        </div>
      )}
      {claude && live && (
        <div>
          <button type="button" className="btn small" onClick={() => talk(live.path)}>
            <Icon name="terminal" size={15} />
            Back to the terminal
          </button>
        </div>
      )}
      {earlier.length > 0 && (
        <div>
          <h3>Earlier runs</h3>
          <ul className="runs">
            {earlier.map((r) => (
              <li key={r.start}>
                <details>
                  <summary>
                    <span>{whenText(r.start)}</span>
                    <span>{r.status === "failed" ? "Could not finish" : r.status === "question" ? r.question?.text : r.head}</span>
                    <small>{r.tokens ? `${tokens(r.tokens)} tokens` : ""}</small>
                  </summary>
                  {r.error && <p>{r.error}</p>}
                  {r.items.map((p, i) => (
                    <p key={i}>
                      {p.title && <b>{p.title}. </b>}
                      {p.detail}
                    </p>
                  ))}
                  {r.branch && (
                    <p>
                      Branch <code>{r.branch}</code>
                    </p>
                  )}
                </details>
              </li>
            ))}
          </ul>
        </div>
      )}
      {t.kind === "task" && !claude && status !== "due" && (
        <div>
          <Action onClick={() => run(() => service("task.done", { id: t.id, on: !t.done }))}>
            <Icon name="check" />
            {t.done ? "Not done yet" : "Mark as done"}
          </Action>
        </div>
      )}
      {reading && (
        <Dialog title={`Saved with this ${t.kind}`} onClose={() => setReading("")}>
          <Output ticket={placeOf(t)} items={saved} first={reading} jira={false} />
        </Dialog>
      )}
      {deleting && (
        <Dialog title={`Delete this ${t.kind}?`} kind="confirm" onClose={() => setDeleting(false)}>
          <div className="form">
            <p>
              “{t.title}” goes away for good{t.runs.length > 0 && ", with its results"}.{status === "busy" && ` ${name} stops working on it.`}
            </p>
            <div className="line">
              <button type="button" className="btn" onClick={() => setDeleting(false)}>
                Cancel
              </button>
              <Action
                kind="main"
                onClick={() =>
                  run(async () => {
                    await service("task.delete", { id: t.id });
                    gone();
                  })
                }
              >
                Delete
              </Action>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function TalkMeta({ session }: { session: Session }) {
  const used = useSafa().usage?.sessions[session.id];
  return (
    <small>
      {whenText(new Date(session.startedAt).toISOString())}
      {used && `, ${tokens(used.total)} tokens`}
    </small>
  );
}

function Ask({ task: t, run: r, terminal }: { task: Task; run: TaskRun; terminal: () => unknown }) {
  const { run } = useSafa();
  const [own, setOwn] = useState("");
  const q = r.question!;
  const answer = (text: string) => run(() => service("task.answer", { id: t.id, text }));
  return (
    <div className="box wait ask">
      <div>
        <b>{q.text}</b>
        {q.why && <p>{q.why}</p>}
      </div>
      <div className="line">
        {q.options.map((o) => (
          <Action key={o} kind="small" onClick={() => answer(o)}>
            {o}
          </Action>
        ))}
        <Action kind="small" busy="Opening…" onClick={terminal}>
          <Icon name="terminal" size={15} />
          Answer in the terminal
        </Action>
      </div>
      {!q.options.length && (
        <form
          className="line"
          onSubmit={(e) => {
            e.preventDefault();
            if (own.trim()) void answer(own);
          }}
        >
          <input aria-label="Your answer" value={own} onChange={(e) => setOwn(e.target.value)} />
          <button type="submit" className="btn small" disabled={!own.trim()}>
            Send
          </button>
        </form>
      )}
      <small>
        Asked at {timeText(new Date(r.end))}. {aiName(r.ai)} has used {tokens(r.tokens)} tokens so far and waits for you.
      </small>
    </div>
  );
}

function Talk({ task: t, folder, back }: { task: Task; folder: string; back: () => void }) {
  const { settings, tasksDir, trees, run } = useSafa();
  const [path, setPath] = useState(folder);
  const [shown, setShown] = useState<Terminal>();
  const name = aiName(settings.ai);
  const tree = trees.find((w) => w.path === path && !w.main);
  return (
    <>
      <header>
        <button type="button" className="link" onClick={back}>
          <Icon name="back" size={14} />
          Task details
        </button>
        <div className="line">
          <h2>{t.title}</h2>
          <label>
            Folder
            <select
              value={path}
              onChange={(e) => {
                const next = e.target.value;
                setPath(next);
                // The one that runs stays in its folder, so another one starts in the new folder.
                void run(() => openTerminal("talk", next, name, talkPrompt(t), placeOf(t), { place: placeOf(t) }));
              }}
            >
              {settings.repos.map((r) => (
                <option key={r.path} value={r.path}>
                  {r.name}
                </option>
              ))}
              {(tree || !settings.repos.some((r) => r.path === path)) && path !== tasksDir && <option value={path}>{tree?.branch || folderName(settings.repos, path)}</option>}
              <option value={tasksDir}>No project folder</option>
            </select>
          </label>
          {t.kind === "task" && t.act !== "claude" && (
            <Action
              kind="small"
              onClick={() =>
                run(async () => {
                  await service("task.done", { id: t.id, on: true });
                  back();
                })
              }
            >
              Mark as done
            </Action>
          )}
        </div>
      </header>
      <Terminals path={path} place={placeOf(t)} onShow={setShown} empty="Open a terminal to work on this task." />
      <TokensPanel record={shown?.record} ai={settings.ai} />
    </>
  );
}

function TaskForm({ start, close }: { start: Form; close: (id?: string) => void }) {
  const { settings, run } = useSafa();
  const [f, setForm] = useState(start);
  const [now, setNow] = useState(() => new Date());
  usePoll(() => setNow(new Date()), 30, []);
  const set = (change: Partial<Form>) => setForm((f) => ({ ...f, ...change }));
  const ai = settings.ai;
  const name = aiName(ai);
  const at = formTime(f, now);
  const byAI = f.act === "claude";
  const problem = formProblem(f, now);
  const summary = formSummary(f, ai, now);
  const schedule = f.mode === "schedule";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (problem) return;
    void run(async () => {
      const { mode: _, when: _w, date: _d, time: _t, ...task } = f;
      const id = await service<string>("task.save", { task: { ...task, at: at?.toISOString() ?? "0001-01-01T00:00:00Z", act: at ? f.act : "remind" } });
      close(id);
    });
  };
  return (
    <form className="task-form" onSubmit={submit}>
      <div>
        <h2>{schedule ? `Schedule with ${name}` : f.mode === "edit" ? `Edit ${f.kind}` : f.kind === "note" ? "New note" : "New task"}</h2>
        {schedule && <p className="quiet">{f.title}</p>}
      </div>
      {!schedule && (
        <>
          <Choice label="What to add" value={f.kind} onChange={(kind) => set({ kind })} options={[["task", "Task"], ["note", "Note"]]} />
          <label>
            Title
            <input autoFocus value={f.title} onChange={(e) => set({ title: e.target.value })} />
          </label>
          <label>
            {f.kind === "note" ? "Note" : "Details, if you need them"}
            <textarea rows={3} value={f.text} onChange={(e) => set({ text: e.target.value })} />
          </label>
        </>
      )}
      <fieldset>
        <legend>{byAI ? "When" : "Reminder"}</legend>
        <div className="pills">
          {whens(now)
            .filter(([w]) => w !== "none" || !schedule)
            .map(([w, text]) => (
              <button key={w} type="button" className="btn small" aria-pressed={f.when === w} onClick={() => set({ when: w, ...(w === "none" && { act: "remind", repeat: "never" }) })}>
                {text}
              </button>
            ))}
        </div>
        {f.when !== "none" && (
          <div className="fields-row">
            {f.when === "pick" && (
              <>
                <label>
                  Date
                  <input type="date" value={f.date} onChange={(e) => set({ date: e.target.value })} />
                </label>
                <label>
                  Time
                  <input type="time" value={f.time} onChange={(e) => set({ time: e.target.value })} />
                </label>
              </>
            )}
            <label>
              Repeat
              <select value={f.repeat} onChange={(e) => set({ repeat: e.target.value as Form["repeat"] })}>
                <option value="never">Never</option>
                <option value="day">Every day</option>
                <option value="weekday">Every weekday</option>
                <option value="week">Every week</option>
              </select>
            </label>
          </div>
        )}
      </fieldset>
      {!schedule && f.when !== "none" && (
        <fieldset>
          <legend>When the time comes</legend>
          <label className="radio">
            <input type="radio" name="act" checked={!byAI} onChange={() => set({ act: "remind" })} />
            <span>
              <b>Remind me</b>
              <small>Safa shows a reminder, and you do the rest.</small>
            </span>
          </label>
          <label className="radio">
            <input type="radio" name="act" checked={byAI} onChange={() => setForm(letAI)} />
            <span>
              <b>Let {name} do it</b>
              <small>{name} works on it by itself, and Safa shows you the result.</small>
            </span>
          </label>
        </fieldset>
      )}
      {byAI && f.when !== "none" && (
        <>
          <label>
            What {name} should do
            <textarea rows={5} value={f.prompt} onChange={(e) => set({ prompt: e.target.value })} />
          </label>
          <div className="where">
            <label>
              Where
              <select value={f.folder} onChange={(e) => set({ folder: e.target.value, ...(!e.target.value && { may: "read" }) })}>
                {settings.repos.map((r) => (
                  <option key={r.path} value={r.path}>
                    {r.name}
                  </option>
                ))}
                <option value="">No project folder</option>
              </select>
            </label>
            <fieldset>
              <legend>{name} may</legend>
              <label className="radio">
                <input type="radio" name="may" checked={f.may === "read"} onChange={() => set({ may: "read" })} />
                Only read, and write a report
              </label>
              <label className="radio">
                <input type="radio" name="may" checked={f.may === "edit"} disabled={!f.folder} onChange={() => set({ may: "edit" })} />
                Change files, in a new worktree
              </label>
            </fieldset>
          </div>
          <label className="radio">
            <input type="checkbox" checked={f.wait} onChange={(e) => set({ wait: e.target.checked })} />
            <span>
              Wait when I have used more than 80% of a limit
              <small>The task then runs after the limit resets, so it does not stop your own work.</small>
            </span>
          </label>
        </>
      )}
      {summary && <p className="box busy">{summary}</p>}
      {problem.startsWith("This time") && <p className="box wait">{problem}</p>}
      <div className="line">
        <button type="submit" className="btn main" disabled={!!problem}>
          {schedule ? "Schedule" : f.mode === "edit" ? "Save" : f.kind === "note" ? "Add note" : "Add task"}
        </button>
        <button type="button" className="btn" onClick={() => close()}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** The newest reminder that has no answer yet, on top of any screen. */
export function ReminderPopup({ open }: { open?: string }) {
  const { state, go } = useSafa();
  const remind = useReminder();
  const [hidden, setHidden] = useState<string[]>([]);
  const keyOf = (t: Task) => t.id + t.due;
  const due = state.tasks.filter((t) => statusOf(t) === "due" && t.id !== open && !hidden.includes(keyOf(t))).sort((a, b) => b.due.localeCompare(a.due))[0];
  if (!due) return null;
  const hide = () => setHidden((h) => [...h, keyOf(due)]);
  return (
    <div className="reminder" role="alertdialog" aria-label="Reminder">
      <div>
        <Icon name="bell" size={18} />
        <div>
          <small>Reminder, {lower(whenText(due.due)).replace(/^today, /, "")}</small>
          <b>{due.title}</b>
        </div>
        <button type="button" className="icon" aria-label="Dismiss" onClick={hide}>
          <Icon name="close" />
        </button>
      </div>
      <div className="line">
        <Action kind="small" onClick={() => remind.done(due)}>
          Done
        </Action>
        <Action kind="small" onClick={() => remind.hour(due)}>
          In 1 hour
        </Action>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            hide();
            go({ name: "tasks", id: due.id });
          }}
        >
          Open task
        </button>
      </div>
    </div>
  );
}
