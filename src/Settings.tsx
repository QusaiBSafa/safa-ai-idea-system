import { useEffect, useRef, useState } from "react";
import type { Hideable } from "./api";
import { bottom, describe, isShown, mustStay, sidebar, tabs } from "./hidden";
import { CheckSchedule, isTool, KeyForm, programName, RepoRows, SignIn, toolList, ToolRows, type AI } from "./setup";
import { accountName, accountOf } from "./taskLogic";
import { Choice, useSnow, type SettingsPart } from "./ui";

export function SettingsScreen({ first = "show" }: { first?: SettingsPart }) {
  const { settings, connected, state } = useSnow();
  const [part, setPart] = useState(first);
  const broken = toolList.filter((t) => connected.includes(t.name) && state.errors[t.name]);
  const hidden = settings.hidden.length;
  const parts: [SettingsPart, string, string][] = [
    ["show", "Show and hide", hidden ? `${hidden} hidden` : "Everything is shown"],
    ["ai", "Claude and ChatGPT", `${accountName(settings.ai)} is in use`],
    ["workflow", "Suggested workflow", settings.workflow.trim() ? "Uses your text" : "The AI decides"],
    ["tools", "Jira and other tools", broken.length === 1 ? `${broken[0].title} has a problem` : broken.length ? `${broken.length} have a problem` : `${connected.filter(isTool).length} connected`],
    ["repos", "Repositories", `${settings.repos.length} added`],
    ["checks", "Catch-up", { often: "Checks every 10 minutes", hourly: "Checks every hour", daily: "Checks once a day", manual: "Checks when you ask" }[settings.schedule]],
  ];
  return (
    <>
      <header className="top">
        <h1>Settings</h1>
      </header>
      <div className="settings">
        <nav aria-label="Settings">
          {parts.map(([id, name, note]) => (
            <button key={id} type="button" aria-current={part === id ? "true" : undefined} onClick={() => setPart(id)}>
              <b>{name}</b>
              <small className={id === "tools" && broken.length ? "bad-text" : ""}>{note}</small>
            </button>
          ))}
        </nav>
        <div className="part">
          {part === "show" && <ShowAndHide />}
          {part === "ai" && (
            <>
              <Heading title="Claude and ChatGPT">Snow works with one of them at a time. Set up both if you want to switch, for example when one reaches its limit.</Heading>
              <Account ai="claude" />
              <Account ai="codex" />
              <p className="quiet small">Snow never sees your password. API keys stay in the keychain of this computer.</p>
            </>
          )}
          {part === "workflow" && <WorkflowText />}
          {part === "tools" && (
            <>
              <Heading title="Jira and other tools">Snow reads your tickets, messages and pull requests from these. Your tokens stay in the keychain of this computer.</Heading>
              <ToolRows />
            </>
          )}
          {part === "repos" && (
            <>
              <Heading title="Repositories">Snow creates worktrees beside these folders, and finds their pull requests.</Heading>
              <RepoRows />
            </>
          )}
          {part === "checks" && (
            <>
              <Heading title="Catch-up">How often Snow looks for new messages, tickets and pull requests.</Heading>
              <CheckSchedule />
            </>
          )}
        </div>
      </div>
    </>
  );
}

const Heading = ({ title, children }: { title: string; children: string }) => (
  <div className="heading">
    <h2>{title}</h2>
    <p>{children}</p>
  </div>
);

const example = "If this is a bug:\n1. Write a test that fails because of the bug.\n2. Fix the cause.\n3. Run all tests.\n\nIf this is a new feature:\n1. Show me a plan and wait for my OK.\n2. Build it with tests.";

function WorkflowText() {
  const { settings, saveSettings } = useSnow();
  const name = accountName(settings.ai);
  const [text, setText] = useState(settings.workflow);
  // Saved a moment after the last key, and when the user leaves.
  const unsaved = useRef<string>(undefined);
  const save = () => {
    if (unsaved.current !== undefined) saveSettings({ workflow: unsaved.current });
    unsaved.current = undefined;
  };
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => {
    const timer = setTimeout(() => latest.current(), 500);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => () => latest.current(), []);
  return (
    <>
      <Heading title="Suggested workflow">{`When you open a ticket's worktree, ${name} writes one prompt to finish that ticket. Say here how you like to work, and ${name} follows it in each prompt.`}</Heading>
      <label className="rules">
        What {name} should consider
        <textarea rows={13} maxLength={8000} value={text} placeholder={example} onBlur={save} onChange={(e) => {
          unsaved.current = e.target.value;
          setText(e.target.value);
        }} />
      </label>
      <p className="quiet">
        Write it in your own words. You can name kinds of tickets, projects, skills or commands. If you leave it empty, {name} decides from the ticket and the code.
      </p>
      <p className="told">Changes are saved as you type and count for new prompts. To use them on a ticket that already has a prompt, press Write again there.</p>
    </>
  );
}

function ShowAndHide() {
  const { settings, saveSettings, say } = useSnow();
  const before = settings.hidden;
  const undo = () => saveSettings({ hidden: before });
  const flip = (id: Hideable, name: string) => {
    if (isShown(settings, id)) {
      saveSettings({ hidden: [...before, id] });
      say(`${name} is hidden.`, undo);
    } else {
      saveSettings({ hidden: before.filter((h) => h !== id) });
      say("");
    }
  };
  const group = (title: string, list: typeof sidebar) => (
    <section aria-label={title}>
      <h3>{title}</h3>
      {list.map((p) => (
        <button key={p.id} type="button" role="switch" className="switch" aria-checked={isShown(settings, p.id)} disabled={mustStay(settings, p.id)} onClick={() => flip(p.id, p.name)}>
          <span>
            <b>{p.name}</b>
            <small>{describe(settings, p)}</small>
          </span>
          <i aria-hidden="true" />
        </button>
      ))}
    </section>
  );
  return (
    <>
      <div className="line">
        <Heading title="Show and hide">Switch off what you do not use. Nothing is deleted, and it all comes back when you switch it on again.</Heading>
        {before.length > 0 && (
          <button
            type="button"
            className="btn small"
            onClick={() => {
              saveSettings({ hidden: [] });
              say("Everything is shown.", undo);
            }}
          >
            Show everything
          </button>
        )}
      </div>
      <div className="switches">
        {group("In the sidebar", sidebar)}
        {group("Tabs of a ticket", tabs)}
      </div>
      {group("At the bottom of the window", bottom)}
    </>
  );
}

function Account({ ai }: { ai: AI }) {
  const { settings, saveSettings, switchAI, tools, usage, connected, say } = useSnow();
  const used = settings.ai === ai;
  const pays = used ? "aiAuth" : "otherAuth";
  const byKey = settings[pays] === "key";
  const name = accountName(ai);
  const program = programName(ai);
  const installed = tools.includes(ai);
  const account = accountOf(usage, ai);
  const signedIn = installed && !!account?.signedIn;
  const ready = installed && (signedIn || (byKey && connected.includes(ai)));
  const [text, tone] = used ? ["In use", "busy"] : ready ? ["Ready", "good"] : ["Not set up", "plain"];
  const status = !installed
    ? `Works through ${program}, which is not installed on this computer. Install it, then restart Snow.`
    : byKey
      ? `Through ${program}, with an API key.`
      : signedIn
        ? `Signed in through ${program}.${account?.plan ? ` ${account.plan}.` : ""}`
        : `Works through ${program}, which is installed on this computer.`;
  return (
    <section className="ai-card" aria-label={name}>
      <div className="line">
        <div>
          <h3>
            {name}
            <span className={`chip ${tone}`}>{text}</span>
          </h3>
          <p>{status}</p>
        </div>
        {installed && !used && (
          <button
            type="button"
            className="btn small"
            onClick={() => {
              const before = settings.ai;
              switchAI(ai);
              say(`Snow now works with ${name}.`, () => switchAI(before));
            }}
          >
            Use {name}
          </button>
        )}
        {signedIn && !byKey && (
          <SignIn ai={ai} kind="small">
            Change account
          </SignIn>
        )}
      </div>
      {installed && !signedIn && !byKey && (
        <div className="stack">
          <ol>
            <li>Press the button. Snow opens a terminal with {program}.</li>
            <li>Sign in with your {name} account in the browser, then come back here.</li>
          </ol>
          <SignIn ai={ai} kind="main">
            {`Sign in to ${program}`}
          </SignIn>
        </div>
      )}
      {installed && (
        <div className="line">
          <div>
            <b>Pay with</b>
            <p>{byKey ? "Billed by use, separately from your plan." : "What you ask counts toward the limits of your plan."}</p>
          </div>
          <Choice
            label={`Pay for ${name} with`}
            value={settings[pays]}
            options={[
              ["plan", "My plan"],
              ["key", "An API key"],
            ]}
            onChange={(way) => saveSettings({ [pays]: way })}
          />
          {byKey && <KeyForm ai={ai} />}
        </div>
      )}
    </section>
  );
}
