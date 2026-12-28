import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Session, SessionUse } from "./api";
import { accountName, accountOf, aiName, fullLimit, isSet, limitView, timeText, tokens } from "./taskLogic";
import { Icon, Meter, PanelButton, useSnow } from "./ui";

/** The account that Snow uses, along the bottom of every screen. */
export function UsageBar() {
  const { usage, settings } = useSnow();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("mousedown", away);
    addEventListener("keydown", key);
    return () => {
      removeEventListener("mousedown", away);
      removeEventListener("keydown", key);
    };
  }, [open]);
  const byKey = settings.aiAuth === "key";
  const account = accountOf(usage, settings.ai);
  const limits = byKey ? [] : (account?.limits ?? []);
  const plan = byKey ? "API key" : account?.plan;
  return (
    <div className="usage" ref={box}>
      {open && <Accounts close={() => setOpen(false)} />}
      <button type="button" className={`bar ${!byKey && fullLimit(account) ? "full" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <b>
          {accountName(settings.ai)}
          {plan && `, ${plan}`}
        </b>
        {limits.map((l) => {
          const v = limitView(l);
          return (
            <span key={l.name} className={`limit ${v.tone}`}>
              <b>{l.name}</b>
              <Meter percent={v.width} tone={v.tone} />
              <span>{v.text}</span>
            </span>
          );
        })}
        {!limits.length && <span className="quiet">{byKey ? "You pay by use, so there is no limit to show." : `The limits appear after the next answer from ${aiName(settings.ai)}.`}</span>}
        <span className="end">
          {tokens(usage?.today ?? 0)} tokens in Snow today
          <Icon name="up" size={14} />
        </span>
      </button>
    </div>
  );
}

function Accounts({ close }: { close: () => void }) {
  const { usage, settings, tools, switchAI } = useSnow();
  const account = accountOf(usage, settings.ai);
  return (
    <section className="accounts" aria-label="Account usage">
      <header>
        <h2>Account usage</h2>
        <button type="button" className="icon" aria-label="Close" onClick={close}>
          <Icon name="close" size={18} />
        </button>
      </header>
      {(["claude", "codex"] as const).map((ai) => {
        const a = accountOf(usage, ai);
        const used = settings.ai === ai;
        const byKey = used && settings.aiAuth === "key";
        return (
          <div key={ai} className="account">
            <div className="line">
              <b>{accountName(ai)}</b>
              <span className="quiet">{byKey ? "API key" : a?.plan}</span>
              <span className="end">
                {used ? (
                  <span className="chip busy">Snow uses this</span>
                ) : tools.includes(ai) ? (
                  <button type="button" className="btn small" onClick={() => switchAI(ai)}>
                    Use this one
                  </button>
                ) : (
                  <span className="quiet">{ai === "codex" ? "Codex" : "Claude Code"} is not installed</span>
                )}
              </span>
            </div>
            {!byKey &&
              a?.limits.map((l) => {
                const v = limitView(l);
                return (
                  <div key={l.name} className={`limit ${v.tone}`}>
                    <div>
                      <span>{l.name}</span>
                      <span>{v.text}</span>
                    </div>
                    <Meter percent={v.width} tone={v.tone} />
                  </div>
                );
              })}
            {(byKey || !a?.limits.length) && (
              <p className="quiet">{byKey ? "You pay by use, so there is no limit to show." : `Snow learns the limits from the answers of ${aiName(ai)}. There was none yet.`}</p>
            )}
          </div>
        );
      })}
      <div className="today">
        <h3>
          Tokens used in Snow today <span>{tokens(usage?.today ?? 0)}</span>
        </h3>
        <ul>
          {usage?.groups.map((g) => (
            <li key={`${g.name} ${g.unit}`}>
              <span>
                {g.name}, {g.count} {g.count === 1 ? g.unit : `${g.unit}s`}
              </span>
              <span>{tokens(g.tokens)}</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="quiet small">
        {account && isSet(account.at) && `Updated at ${timeText(new Date(account.at))}. `}The limits also count what you use outside Snow.
      </p>
    </section>
  );
}

const parts = (u: SessionUse, ai: string): [string, number][] => [
  ["New text read", u.input],
  ["Read again from cache", u.cache],
  [`Written by ${aiName(ai)}`, u.output],
];
const nothing: SessionUse = { input: 0, cache: 0, output: 0, total: 0, memory: 0 };

/**
 * The tokens of the session in the terminal above. `record` is missing for a
 * plain shell, and then only `children` are shown, which come below.
 */
export function TokensPanel({ record, ai, all, children }: { record?: string; ai: string; all?: ReactNode; children?: ReactNode }) {
  const { usage, shut } = useSnow();
  if (!record) return children;
  const u = usage?.sessions[record] ?? nothing;
  if (shut.tokens)
    return (
      <section className="tokens shut" aria-label="Token usage">
        <b>{tokens(u.total)} tokens</b>
        <div>{children}</div>
        <PanelButton panel="tokens" />
      </section>
    );
  return (
    <section className="tokens" aria-label="Token usage">
      <div className="now">
        <div className="line">
          <span>
            <b>{tokens(u.total)} tokens</b> in this session so far
          </span>
          {u.memory > 0 && (
            <span className="memory" title={`How much of what ${aiName(ai)} can keep in mind at once is in use`}>
              Memory {u.memory}% full <Meter percent={u.memory} tone={u.memory >= 80 ? "high" : ""} />
            </span>
          )}
        </div>
        <PanelButton panel="tokens" />
        <dl>
          {parts(u, ai).map(([name, n]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{tokens(n)}</dd>
            </div>
          ))}
        </dl>
        {all}
      </div>
      {children}
    </section>
  );
}

/** The tokens of one session, in Evals. */
export function SessionTokens({ session }: { session: Session }) {
  const u = useSnow().usage?.sessions[session.id];
  if (!u) return null;
  const list: [string, number][] = [[session.running ? "Total so far" : "Total", u.total], ...parts(u, session.ai)];
  return (
    <div className="stack">
      <h3>Token usage</h3>
      <dl className="session-tokens">
        {list.map(([name, n]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{tokens(n)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
