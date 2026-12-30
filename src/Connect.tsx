import { service } from "./api";
import { CheckSchedule, isTool, KeyForm, programName, RepoRows, SignIn, ToolRows } from "./setup";
import { Choice, useSnow } from "./ui";

/** The first start. Later, everything here is in Settings. */
export function Connect() {
  const { settings, saveSettings, connected, tools, run, home } = useSnow();
  const program = programName(settings.ai);
  const found = tools.includes(settings.ai);
  const ready = connected.some(isTool);
  return (
    <div className="connect">
      <div className="pitch">
        <div className="word">Snow</div>
        <h1>Connect your work once. Ship from one window.</h1>
        <p>Snow reads your tickets, messages and pull requests, then shows what needs you.</p>
        <p>Your tokens stay in this computer's keychain. Snow never sends or pushes anything without asking you. The one exception is auto review, if you set it to post.</p>
      </div>
      <main>
        <div className="part">
          <h2>Choose your AI</h2>
          <div className="cards" role="group" aria-label="AI provider">
            {(["claude", "codex"] as const).map((ai) => (
              <button key={ai} type="button" aria-pressed={settings.ai === ai} onClick={() => saveSettings({ ai })}>
                <b>{ai === "claude" ? "Claude" : "ChatGPT"}</b>
                Through {programName(ai)} on this computer
              </button>
            ))}
          </div>
          <div className="panel">
            <div>
              <b>{found ? `${program} is installed` : `${program} is not installed`}</b>
              <p>
                {found
                  ? `Sign in inside ${program}. Snow never sees your password. What you ask it to do counts toward your ${settings.aiAuth === "key" ? "API account" : "plan"}.`
                  : `Snow works without it, but drafts, summaries and suggested workflows need it. Install it, then restart Snow.`}
              </p>
            </div>
            <Choice
              label="How to pay for AI"
              value={settings.aiAuth}
              options={[
                ["plan", "My plan"],
                ["key", "An API key"],
              ]}
              onChange={(aiAuth) => saveSettings({ aiAuth })}
            />
            {found && settings.aiAuth === "plan" && (
              <SignIn ai={settings.ai} kind="main">
                {`Sign in to ${program}`}
              </SignIn>
            )}
            {settings.aiAuth === "key" && <KeyForm key={settings.ai} ai={settings.ai} />}
          </div>
        </div>

        <div className="part">
          <h2>Connect your tools</h2>
          <ToolRows />
        </div>

        <div className="part">
          <h2>Add your repositories</h2>
          <p className="quiet">Snow creates worktrees beside them, and finds their pull requests.</p>
          <RepoRows />
        </div>

        <div className="part">
          <h2>Set your catch-up</h2>
          <CheckSchedule />
        </div>

        <div className="line">
          <button
            type="button"
            className="btn main big"
            disabled={!ready}
            onClick={() => {
              void run(() => service("sync"));
              home();
            }}
          >
            See what needs me
          </button>
          <span className="quiet">{ready ? "You can change all of this later in Settings." : "Connect at least one tool first."}</span>
        </div>
      </main>
    </div>
  );
}
