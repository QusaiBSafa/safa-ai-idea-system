import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { api, service, type Settings, type ServiceName } from "./api";
import { closeTerminal, openTerminal, useSessions } from "./terminals";
import { Action, Choice, Dialog, Icon, Terminals, useSnow } from "./ui";

// What the first start and Settings share.

const HELP = "https://github.com/QusaiBSafa/safa-ai-idea-system/blob/main/docs/connect.md";

export type AI = Settings["ai"];
type ToolName = Exclude<ServiceName, AI>;
export const isTool = (name: ServiceName): name is ToolName => name !== "claude" && name !== "codex";
export const programName = (ai: AI) => (ai === "codex" ? "Codex" : "Claude Code");

export const scheduleOptions: [Settings["schedule"], string][] = [
  ["often", "Every 10 minutes"],
  ["hourly", "Every hour"],
  ["daily", "Every day"],
  ["manual", "Only when I ask"],
];

const scheduleText: Record<Settings["schedule"], string> = {
  often: "Snow checks every 10 minutes while it is open.",
  hourly: "Snow checks every hour while it is open.",
  daily: "Snow checks once a day at this time. If it is closed then, it checks when you open it.",
  manual: "Snow checks only when you press Check now in Catch-up.",
};

export function CheckSchedule() {
  const { settings, saveSettings } = useSnow();
  return (
    <div className="schedule">
      <div className="line">
        <Choice label="How often Snow checks" value={settings.schedule} options={scheduleOptions} onChange={(schedule) => saveSettings({ schedule })} />
        {settings.schedule === "daily" && (
          <label>
            Time
            <input type="time" value={settings.dailyAt} onChange={(e) => e.target.value && saveSettings({ dailyAt: e.target.value })} />
          </label>
        )}
      </div>
      <p className="told">{scheduleText[settings.schedule]}</p>
    </div>
  );
}

/** Signs in to an AI's program, in a terminal. */
export function SignIn({ ai, kind = "", children }: { ai: AI; kind?: string; children: string }) {
  const { run } = useSnow();
  const [login, setLogin] = useState(false);
  const sessions = useSessions().filter((s) => s.path === "login");
  const done = () => {
    sessions.forEach((s) => closeTerminal(s.key));
    setLogin(false);
  };
  return (
    <>
      <Action
        kind={kind}
        onClick={() =>
          run(async () => {
            await openTerminal("login", "login", `Sign in to ${programName(ai)}`, ai);
            setLogin(true);
          })
        }
      >
        {children}
      </Action>
      {login && (
        <Dialog title="Sign in" onClose={done}>
          <div className="login">
            <Terminals path="login" />
          </div>
          <button type="button" className="btn main" onClick={done}>
            I have signed in
          </button>
        </Dialog>
      )}
    </>
  );
}

export function KeyForm({ ai }: { ai: AI }) {
  const { connected, run, reload, say } = useSnow();
  const [key, setKey] = useState("");
  return (
    <form className="row" onSubmit={(e) => e.preventDefault()}>
      <label>
        API key
        <input type="password" autoComplete="off" placeholder={connected.includes(ai) ? "Saved. Paste a new key to replace it" : "Paste your key"} value={key} onChange={(e) => setKey(e.target.value)} />
      </label>
      <Action
        kind="main"
        disabled={!key.trim()}
        onClick={() =>
          run(async () => {
            await api.connect(ai, key);
            setKey("");
            await reload();
            say("The key is saved in your keychain.");
          })
        }
      >
        Save key
      </Action>
    </form>
  );
}

type ToolInfo = { name: ToolName; title: string; about: string; secret: string; hint: string; site?: boolean; email?: boolean };
export const toolList: ToolInfo[] = [
  { name: "jira", title: "Jira", about: "Tickets assigned to you and their comments", secret: "API token", hint: "Paste your token", site: true, email: true },
  { name: "slack", title: "Slack", about: "Mentions and direct messages", secret: "User OAuth Token", hint: "xoxp-…" },
  { name: "bitbucket", title: "Bitbucket", about: "Pull requests, builds and reviews", secret: "API token", hint: "Paste your token", email: true },
  { name: "github", title: "GitHub", about: "Pull requests, builds and reviews", secret: "Personal access token", hint: "Paste your token" },
];

/** Every tool in a row, with a form for one of them at a time. */
export function ToolRows() {
  const [open, setOpen] = useState<ToolName>();
  return (
    <div className="rows">
      {toolList.map((t) => (
        <Tool key={t.name} tool={t} open={open === t.name} setOpen={(on) => setOpen(on ? t.name : undefined)} />
      ))}
    </div>
  );
}

function Tool({ tool, open, setOpen }: { tool: ToolInfo; open: boolean; setOpen: (on: boolean) => void }) {
  const { connected, settings, state } = useSnow();
  const [who, setWho] = useState("");
  const { name, title } = tool;
  const on = connected.includes(name);
  const problem = on ? state.errors[name] : undefined;
  const saved = name === "jira" ? `${settings.jira.url.replace(/^https?:\/\//, "")}, as ${settings.jira.email}` : name === "bitbucket" ? `As ${settings.bitbucket.email}` : tool.about;
  return (
    <section aria-label={title}>
      <div className="line">
        <div>
          <h3>
            {title}
            {on && <span className={`chip ${problem ? "bad" : "good"}`}>{problem ? "Problem" : "Connected"}</span>}
          </h3>
          <p className={problem && "bad-text"}>{problem ?? (on ? (who ? `Connected as ${who}` : saved) : tool.about)}</p>
        </div>
        <button type="button" className="btn small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Close" : problem ? "Fix" : on ? "Change" : `Connect ${title}`}
        </button>
      </div>
      {open && <ToolForm tool={tool} on={on} setWho={setWho} close={() => setOpen(false)} />}
    </section>
  );
}

function ToolForm({ tool: { name, title, secret, hint, site, email }, on, setWho, close }: { tool: ToolInfo; on: boolean; setWho: (who: string) => void; close: () => void }) {
  const { settings, run, reload, say } = useSnow();
  const saved = name === "jira" ? settings.jira : settings.bitbucket;
  const [url, setUrl] = useState(site ? saved.url : "");
  const [mail, setMail] = useState(email ? saved.email || settings.jira.email : "");
  const [token, setToken] = useState("");
  return (
    <form className="tool-form" onSubmit={(e) => e.preventDefault()}>
      <div className="row">
        {site && (
          <label>
            Jira address
            <input placeholder="company.atlassian.net" value={url} onChange={(e) => setUrl(e.target.value)} />
          </label>
        )}
        {email && (
          <label>
            Atlassian email
            <input type="email" placeholder="you@company.com" value={mail} onChange={(e) => setMail(e.target.value)} />
          </label>
        )}
        <label>
          {secret}
          <input type="password" autoComplete="off" placeholder={hint} value={token} onChange={(e) => setToken(e.target.value)} />
        </label>
      </div>
      <div className="line">
        <Action
          kind="main"
          busy="Checking…"
          disabled={!token.trim() || (site && !url.trim())}
          onClick={() =>
            run(async () => {
              setWho(await api.connect(name, token, url, mail));
              close();
              await reload();
              void run(() => service("sync"));
            })
          }
        >
          {on ? "Save" : `Connect ${title}`}
        </Action>
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="button" className="link" onClick={() => run(() => api.openLink(`${HELP}#${name}`))}>
          How to create a token
          <Icon name="out" size={14} />
        </button>
        {on && (
          <Action
            kind="small end bad-text"
            onClick={() =>
              run(async () => {
                await api.disconnect(name);
                setWho("");
                close();
                await reload();
                say(`${title} is disconnected.`);
              })
            }
          >
            Disconnect {title}
          </Action>
        )}
      </div>
    </form>
  );
}

export function RepoRows() {
  const { settings, run, reload, say } = useSnow();
  return (
    <>
      <div className="rows">
        {settings.repos.map((r) => (
          <section key={r.path} aria-label={r.name}>
            <div className="line">
              <div>
                <h3>{r.name}</h3>
                <p className="mono">{r.path}</p>
              </div>
              <Action
                kind="small"
                onClick={() =>
                  run(async () => {
                    await api.removeRepo(r.path);
                    await reload();
                    say(`${r.name} is removed from Snow.`, () => run(() => api.addRepo(r.path).then(reload)));
                  })
                }
              >
                Remove from Snow
              </Action>
            </div>
          </section>
        ))}
      </div>
      <div className="line">
        <Action
          onClick={() =>
            run(async () => {
              const path = await pickFolder({ directory: true, title: "Choose a git repository" });
              if (!path) return;
              const added = await api.addRepo(path);
              await reload();
              say(`${added.name} is added.`);
              void run(() => service("sync"));
            })
          }
        >
          <Icon name="plus" />
          Add a repository
        </Action>
        {settings.repos.length > 0 && <span className="quiet">Removing one leaves its folder and files as they are.</span>}
      </div>
    </>
  );
}
