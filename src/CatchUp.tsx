import { useState } from "react";
import { service, type Item } from "./api";
import { ago, checkText, clock, headline } from "./logic";
import { Action, Choice, Icon, useSafa } from "./ui";
import { api } from "./api";

export const scheduleOptions: ["hourly" | "daily" | "manual", string][] = [
  ["hourly", "Every hour"],
  ["daily", "Every day"],
  ["manual", "Only when I ask"],
];

const groups: [Item["group"], string][] = [
  ["reply", "Needs your reply"],
  ["fix", "Needs a fix"],
  ["review", "Needs your review"],
  ["news", "Good to know"],
];
const names = { slack: "Slack", jira: "Jira", bitbucket: "Bitbucket", github: "GitHub" };

export function CatchUp() {
  const { state, settings, saveSettings, run } = useSafa();
  const [picked, setPicked] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const ordered = groups.flatMap(([g]) => state.items.filter((i) => i.group === g));
  const item = ordered.find((i) => i.id === picked) ?? ordered[0];
  return (
    <>
      <header className="top">
        <div>
          <h1>{headline(state.items)}</h1>
          <p>{state.syncing ? "Checking now…" : checkText(state.lastSync, state.nextSync)}</p>
        </div>
        <Choice label="How often Safa checks" value={settings.schedule} options={scheduleOptions} onChange={(schedule) => saveSettings({ ...settings, schedule })} />
        <button type="button" className="btn" disabled={state.syncing} onClick={() => run(() => service("sync"))}>
          <Icon name="refresh" />
          Check now
        </button>
      </header>
      <CheckErrors />
      <div className="split">
        <div className="items">
          {groups.map(([g, title]) => {
            const list = state.items.filter((i) => i.group === g);
            return (
              list.length > 0 && (
                <section key={g}>
                  <h2>{title}</h2>
                  {list.map((i) => (
                    <button key={i.id} type="button" className="item" aria-pressed={i === item} onClick={() => setPicked(i.id)}>
                      <span>
                        <b>{i.who}</b> <small>{i.where}</small>
                        <time>{ago(i.at)}</time>
                      </span>
                      <span>{i.ask}</span>
                    </button>
                  ))}
                </section>
              )
            );
          })}
        </div>
        {item ? (
          <Detail key={item.id} item={item} draft={drafts[item.id] ?? ""} setDraft={(t) => setDrafts((d) => ({ ...d, [item.id]: t }))} />
        ) : (
          <article className="detail empty">
            <h2>You are all caught up</h2>
            <p>{state.syncing ? "Safa is checking your services." : "New items appear here after the next check."}</p>
          </article>
        )}
      </div>
    </>
  );
}

function tomorrow() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.toISOString().replace(/\.\d+Z$/, "Z");
}

function Detail({ item, draft, setDraft }: { item: Item; draft: string; setDraft: (t: string) => void }) {
  const { run, go, settings, state } = useSafa();
  const ai = settings.ai === "codex" ? "ChatGPT" : "Claude";
  const known = state.tickets.some((t) => t.key === item.ticket);
  return (
    <article className="detail">
      <div className="line">
        <span className="chip plain">{names[item.source]}</span>
        <span>{item.where.replace(/^\w+, /, "")}</span>
        {item.url && (
          <button type="button" className="btn small end" onClick={() => run(() => api.openLink(item.url))}>
            <Icon name="out" size={15} />
            Open in {names[item.source]}
          </button>
        )}
      </div>
      <h2>{item.ask}</h2>
      {item.messages.map((m, i) => (
        <Said key={i} by={m.mine ? "You" : m.by} at={m.at} text={m.text} />
      ))}
      <div className="why">
        <b>Why this is here</b>
        <p>{item.why}</p>
      </div>
      {item.canReply && (
        <div className="reply">
          <label htmlFor="draft">Your reply</label>
          <textarea id="draft" rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <div className="line">
            <Action
              kind="small"
              busy={`${ai} is writing…`}
              onClick={() => run(async () => setDraft(await service<string>("item.draft", { id: item.id })))}
            >
              Draft with {ai}
            </Action>
            <small>Safa sends nothing until you press Send.</small>
          </div>
        </div>
      )}
      <div className="line actions">
        {item.canReply && (
          <Action kind="main" busy="Sending…" disabled={!draft.trim()} onClick={() => run(() => service("item.reply", { id: item.id, text: draft }))}>
            {item.source === "slack" ? "Send to Slack" : "Send to Jira"}
          </Action>
        )}
        <Action onClick={() => run(() => service("item.done", { id: item.id }))}>Mark as done</Action>
        <Action onClick={() => run(() => service("item.snooze", { id: item.id, until: tomorrow() }))}>Snooze until tomorrow</Action>
        {known && (
          <button type="button" className="link end" onClick={() => go({ name: "ticket", key: item.ticket })}>
            Open {item.ticket}
          </button>
        )}
      </div>
    </article>
  );
}

export const Said = ({ by, at, text }: { by: string; at: string; text: string }) => (
  <div className="said">
    <b>{by}</b> <time>{clock(at)}</time>
    <p>{text}</p>
  </div>
);

/** Says which services the last check could not read, and why. */
export function CheckErrors() {
  const { state, go } = useSafa();
  const errors = Object.entries(state.errors);
  if (!errors.length) return null;
  return (
    <div className="errors" role="status">
      {errors.map(([name, text]) => (
        <p key={name}>
          <b>{names[name as keyof typeof names]} could not be checked.</b> {text}
        </p>
      ))}
      <button type="button" className="btn small" onClick={() => go({ name: "connect" })}>
        Open Connections
      </button>
    </div>
  );
}
