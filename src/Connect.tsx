import { open } from "@tauri-apps/plugin-dialog";
import { useState, type ReactNode } from "react";
import { api, service, type ServiceName, type Settings } from "./api";
import { scheduleOptions } from "./CatchUp";
import { closeTerminal, openTerminal, useSessions } from "./terminals";
import { Action, Choice, Dialog, Terminals, useSnow } from "./ui";

const HELP = "https://github.com/QusaiBSafa/safa-ai-idea-system/blob/main/docs/connect.md";

export function Connect() {
  const { settings, saveSettings, connected, tools, run, reload, go } = useSnow();
  const [login, setLogin] = useState(false);
  const [aiKey, setAiKey] = useState("");
  const codex = settings.ai === "codex";
  const program = codex ? "Codex" : "Claude Code";
  const found = tools.includes(settings.ai);
  const set = (change: Partial<Settings>) => saveSettings({ ...settings, ...change });
  const ready = connected.some((c) => c !== "ai");
  return (
    <div className="connect">
      <div className="pitch">
        <div className="word">Snow</div>
        <h1>Connect your work once. Ship from one window.</h1>
        <p>Snow reads your tickets, messages and pull requests, then shows what needs you.</p>
        <p>Your tokens stay in this computer's keychain. Snow never sends or pushes anything without asking you. The one exception is auto review, if you set it to post.</p>
      </div>
      <main>
        <section>
          <h2>Choose your AI</h2>
          <div className="cards" role="group" aria-label="AI provider">
            {(["claude", "codex"] as const).map((ai) => (
              <button key={ai} type="button" aria-pressed={settings.ai === ai} onClick={() => set({ ai })}>
                <b>{ai === "claude" ? "Claude" : "ChatGPT"}</b>
                Through {ai === "claude" ? "Claude Code" : "Codex"} on this computer
              </button>
            ))}
          </div>
          <div className="panel">
            <div>
              <b>{found ? `${program} is installed` : `${program} is not installed`}</b>
              <p>
                {found
                  ? `Sign in inside ${program}. Snow never sees your password. What you ask it to do counts toward your ${settings.aiAuth === "key" ? "API account" : "plan"}.`
                  : `Snow works without it, but drafts and workflow steps need it. Install it, then restart Snow.`}
              </p>
            </div>
            <Choice
              label="How to pay for AI"
              value={settings.aiAuth}
              options={[
                ["plan", "My plan"],
                ["key", "An API key"],
              ]}
              onChange={(aiAuth) => set({ aiAuth })}
            />
            {found && settings.aiAuth === "plan" && (
              <Action
                kind="main"
                onClick={() =>
                  run(async () => {
                    await openTerminal("login", "login", `Sign in to ${program}`);
                    setLogin(true);
                  })
                }
              >
                Sign in to {program}
              </Action>
            )}
            {settings.aiAuth === "key" && (
              <form className="row" onSubmit={(e) => e.preventDefault()}>
                <label>
                  API key
                  <input type="password" autoComplete="off" placeholder={connected.includes("ai") ? "Saved. Paste a new key to replace it" : "Paste your key"} value={aiKey} onChange={(e) => setAiKey(e.target.value)} />
                </label>
                <Action
                  kind="main"
                  disabled={!aiKey.trim()}
                  onClick={() =>
                    run(async () => {
                      await api.connect("ai", aiKey);
                      setAiKey("");
                      await reload();
                    })
                  }
                >
                  Save key
                </Action>
              </form>
            )}
          </div>
        </section>

        <section>
          <h2>Connect your tools</h2>
          <ul className="tools">
            <Tool name="slack" title="Slack" about="Mentions and direct messages" secret="User OAuth Token" hint="xoxp-…" />
            <Tool name="jira" title="Jira" about="Tickets assigned to you and their comments" secret="API token" hint="Paste your token" site />
            <Tool name="bitbucket" title="Bitbucket" about="Pull requests, builds and reviews" secret="API token" hint="Paste your token" email />
            <Tool name="github" title="GitHub" about="Pull requests, builds and reviews" secret="Personal access token" hint="Paste your token" />
          </ul>
          <button type="button" className="link" onClick={() => run(() => api.openLink(HELP))}>
            How to create each token
          </button>
        </section>

        <section>
          <h2>Add your repositories</h2>
          <p className="quiet">Snow creates worktrees beside them, and finds their pull requests.</p>
          <ul className="tools">
            {settings.repos.map((r) => (
              <li key={r.path}>
                <div className="line">
                  <div>
                    <b>{r.name}</b>
                    <p>{r.path}</p>
                  </div>
                  <Action
                    kind="small end"
                    onClick={() =>
                      run(async () => {
                        await api.removeRepo(r.path);
                        await reload();
                      })
                    }
                  >
                    Remove from Snow
                  </Action>
                </div>
              </li>
            ))}
          </ul>
          <Action
            onClick={() =>
              run(async () => {
                const path = await open({ directory: true, title: "Choose a git repository" });
                if (!path) return;
                await api.addRepo(path);
                await reload();
              })
            }
          >
            Add a repository
          </Action>
        </section>

        <section className="line">
          <div>
            <h2>Set your catch-up</h2>
            <p className="quiet">
              {{ hourly: "Snow checks every hour while it is running.", daily: "Snow checks once a day while it is running.", manual: "Snow checks when you press Check now." }[settings.schedule]}
            </p>
          </div>
          {settings.schedule === "daily" && (
            <label className="end">
              Time
              <input type="time" value={settings.dailyAt} onChange={(e) => e.target.value && set({ dailyAt: e.target.value })} />
            </label>
          )}
          <Choice label="How often Snow checks" value={settings.schedule} options={scheduleOptions} onChange={(schedule) => set({ schedule })} />
        </section>

        <div className="line">
          <button
            type="button"
            className="btn main big"
            disabled={!ready}
            onClick={() => {
              void run(() => service("sync"));
              go({ name: "catchup" });
            }}
          >
            See what needs me
          </button>
          {!ready && <span className="quiet">Connect at least one tool first.</span>}
        </div>
      </main>
      {login && <Login close={() => setLogin(false)} />}
    </div>
  );
}

function Login({ close }: { close: () => void }) {
  const sessions = useSessions().filter((s) => s.path === "login");
  const done = () => {
    sessions.forEach((s) => closeTerminal(s.key));
    close();
  };
  return (
    <Dialog title="Sign in" onClose={done}>
      <div className="login">
        <Terminals path="login" />
      </div>
      <button type="button" className="btn main" onClick={done}>
        I have signed in
      </button>
    </Dialog>
  );
}

function Tool({ name, title, about, secret, hint, site, email }: { name: ServiceName; title: string; about: string; secret: string; hint: string; site?: boolean; email?: boolean }): ReactNode {
  const { connected, settings, state, run, reload } = useSnow();
  const saved = name === "jira" ? settings.jira : settings.bitbucket;
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState(site ? saved.url : "");
  const [typedMail, setMail] = useState<string>();
  const mail = typedMail ?? (site || email ? saved.email || settings.jira.email : "");
  const [token, setToken] = useState("");
  const [who, setWho] = useState("");
  const on = connected.includes(name);
  return (
    <li>
      <div className="line">
        <div>
          <b>{title}</b>
          <p>{who ? `Connected as ${who}` : (state.errors[name] ?? about)}</p>
        </div>
        <span className="end line">
          {on && <span className={`chip ${state.errors[name] ? "bad" : "good"}`}>{state.errors[name] ? "Problem" : "Connected"}</span>}
          {on && (
            <Action
              kind="small"
              onClick={() =>
                run(async () => {
                  await api.disconnect(name);
                  setWho("");
                  await reload();
                })
              }
            >
              Disconnect
            </Action>
          )}
          <button type="button" className="btn small" aria-expanded={open} onClick={() => setOpen(!open)}>
            {on ? "Change token" : `Connect ${title}`}
          </button>
        </span>
      </div>
      {open && (
        <form className="row" onSubmit={(e) => e.preventDefault()}>
          {site && (
            <label>
              Jira address
              <input placeholder="company.atlassian.net" value={url} onChange={(e) => setUrl(e.target.value)} />
            </label>
          )}
          {(site || email) && (
            <label>
              Atlassian email
              <input type="email" value={mail} onChange={(e) => setMail(e.target.value)} />
            </label>
          )}
          <label>
            {secret}
            <input type="password" autoComplete="off" placeholder={hint} value={token} onChange={(e) => setToken(e.target.value)} />
          </label>
          <Action
            kind="main"
            busy="Checking…"
            disabled={!token.trim()}
            onClick={() =>
              run(async () => {
                setWho(await api.connect(name, token, url, mail));
                setToken("");
                setOpen(false);
                await reload();
              })
            }
          >
            Save
          </Action>
        </form>
      )}
    </li>
  );
}
