import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { start } from "./services.mjs";

const home = process.env.SAFA_E2E_HOME;
const shots = resolve(process.env.SAFA_E2E_SHOTS ?? "e2e/shots");
const PORT = 8931;
const sh = (cmd, args, cwd = home) => execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(shots, { recursive: true });

// A repository whose "bitbucket.org" server is a folder on this computer.
const repo = join(home, "code", "payments-api");
mkdirSync(join(home, "code"), { recursive: true });
const ssh = join(home, "ssh.sh");
writeFileSync(ssh, `#!/bin/sh\ncd ${home}/server && for last; do :; done && exec sh -c "$last"\n`);
chmodSync(ssh, 0o755);
mkdirSync(join(home, "server/acme"), { recursive: true });
sh("git", ["init", "-q", "--bare", "-b", "main", "server/acme/payments-api.git"]);
for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.test"], ["core.sshCommand", ssh], ["init.defaultBranch", "main"], ["commit.gpgsign", "false"]]) sh("git", ["config", "--global", k, v]);
sh("git", ["init", "-q", repo]);
writeFileSync(join(repo, "keys.go"), "package keys\n");
mkdirSync(join(repo, ".claude/skills/run-app"), { recursive: true });
writeFileSync(join(repo, ".claude/skills/run-app/SKILL.md"), "---\nname: run-app\ndescription: Start the services and the web app.\n---\n");
sh("git", ["remote", "add", "origin", "git@bitbucket.org:acme/payments-api.git"], repo);
sh("git", ["add", "."], repo);
sh("git", ["commit", "-q", "-m", "First"], repo);
sh("git", ["push", "-q", "-u", "origin", "main"], repo);

writeFileSync(join(home, "hook.cjs"), `const { hooks } = JSON.parse(require("fs").readFileSync(process.argv[2]));
const { command, args } = hooks.PostToolUseFailure[0].hooks[0];
const events = [
  { hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command: "npm test" }, error: "Exit code 1\\nnpm: no test script" },
  { hook_event_name: "Stop", last_assistant_message: "I added the constant." },
];
for (const event of events) require("child_process").execFileSync(command, args, { input: JSON.stringify(event) });
`);

// A stand-in for Claude Code. It answers drafts, and makes one commit in a step.
const bin = join(home, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "claude"), `#!/bin/sh
if [ "$1" = "-p" ]; then
  asked=$(cat)
  case "$asked" in
    *"Suggest a workflow"*) echo '[{"name":"Plan the expiry warning","prompt":"Read keys.go for PAY-493."},{"name":"Send the email","prompt":"Write PAY-493."}]' ;;
    *"to reproduce the issue"*) echo 'Reproduce PAY-493 (Warn before an API key expires). Do not change any code.' ;;
    *"My last question: Is it safe to merge?"*) echo 'Not yet. The map in keys.go, line 2 grows without a limit.' ;;
    *'"findings"'*) echo '{"summary":"Keeps the currency rates for an hour.","decision":"comment","findings":[{"severity":"serious","path":"keys.go","line":2,"comment":"The map is never emptied."}]}' ;;
    *"Evaluate a finished session"*)
      echo "$asked" > ${join(home, "evaluated.txt")}
      echo '{"summary":"Added the constant for the warning, but no email is sent yet.","asked":{"result":"partly","reason":"Only the constant was added.","evidence":"keys.go:3"},"tests":{"result":"none"},"scope":{"result":"pass","reason":"Only keys.go changed.","evidence":"keys.go"},"rules":{"result":"none","reason":"There is no CLAUDE.md.","evidence":""}}' ;;
    *"suggest one small change"*) echo '{"why":"This repository has no npm tests.","file":"CLAUDE.md","old":"","new":"Run go test, not npm test.","note":"Claude reads this before it tests."}' ;;
    *) echo "I suggest 72 hours, with longer gaps after the first few tries." ;;
  esac
  exit 0
fi
echo "Working on: $1" | head -1
prompt=$1
out=
settings=
while [ $# -gt 0 ]; do
  [ "$1" = "--add-dir" ] && out=$2
  [ "$1" = "--settings" ] && settings=$2
  shift
done
# A command fails, and Claude Code would run the session's hook.
node ${join(home, "hook.cjs")} "$settings"
printf '# Plan for the expiry warning\\n\\n1. Email the owner **14 days** before.\\n' > "$out/plan.md"
case "$prompt" in
  *result.json*)
    printf 'done: The api service is running\\n' > "$out/progress.md"
    cp ${resolve("src-tauri/icons/icon.png")} "$out/key-page.png"
    echo '{"happened":true,"summary":"No warning is sent before a key expires.","screenshots":[{"file":"key-page.png","title":"Key page","caption":"The key expires tomorrow."}]}' > "$out/result.json"
    sleep 600 ;;
esac
printf 'package keys\\n\\nconst WarnDays = 14\\n' > keys.go
git add keys.go && git commit -q -m "Warn 14 days before a key expires" && echo "Committed."
`);
chmodSync(join(bin, "claude"), 0o755);
writeFileSync(join(home, ".profile"), `PATH="${bin}:$PATH"\n`);

const { server, sent } = await start(PORT);
const app = resolve("src-tauri/target/debug/safa");
const driver = spawn("tauri-driver", [], { stdio: "inherit", env: { ...process.env, SAFA_TEST: "1", SAFA_TEST_SERVER: `http://127.0.0.1:${PORT}`, SHELL: "/bin/sh", PATH: `${bin}:${process.env.PATH}` } });

async function call(method, path, body) {
  const res = await fetch(`http://127.0.0.1:4444${path}`, { method, body: body && JSON.stringify(body) });
  const { value } = await res.json();
  if (value?.error) throw new Error(`${value.error}: ${value.message}`);
  return value;
}
let session;
const js = (script, ...args) => call("POST", `${session}/execute/sync`, { script, args });
async function until(what, test, seconds = 15) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(150)) if (await test()) return;
  await shot("failed");
  throw new Error(`Waited for: ${what}\n\n${await js("return document.body.innerText")}`);
}
const see = (text, seconds) => until(`"${text}"`, () => js("return document.body.innerText.includes(arguments[0])", text), seconds);
async function press(name, within = "body") {
  await until(`button "${name}"`, () =>
    js(
      `const box = [...document.querySelectorAll(arguments[1])].at(-1);
       const b = [...(box?.querySelectorAll("button") ?? [])].find((b) => !b.disabled && (b.getAttribute("aria-label") ?? b.innerText).replace(/\\s+/g, " ").trim().startsWith(arguments[0]));
       b?.click(); return !!b;`,
      name,
      within,
    ),
  );
}
/** Clicks the checkbox or radio button with this label. */
async function tick(text) {
  await until(`label "${text}"`, () =>
    js(`const l = [...document.querySelectorAll("label")].find((l) => l.innerText.trim().startsWith(arguments[0])); l?.click(); return !!l;`, text),
  );
}
/** Types with real key events into the field with this label. */
async function type(label, text) {
  const id = await js(
    `const l = [...document.querySelectorAll("label")].find((l) => l.innerText.trim().startsWith(arguments[0]));
     const f = l.control; f.focus(); f.select?.(); return f;`,
    label,
  );
  const element = Object.values(id)[0];
  await call("POST", `${session}/element/${element}/clear`, {});
  await call("POST", `${session}/element/${element}/value`, { text });
}
async function shot(name) {
  await sleep(250);
  writeFileSync(join(shots, `${name}.png`), Buffer.from(await call("GET", `${session}/screenshot`), "base64"));
}

try {
  for (let i = 0; i < 50 && !(await fetch("http://127.0.0.1:4444/status").then(() => true, () => false)); i++) await sleep(200);
  const open = async () => {
    const s = await call("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: app } } } });
    session = `/session/${s.sessionId}`;
    await call("POST", `${session}/window/rect`, { width: Number(process.env.SAFA_E2E_WIDTH ?? 1440), height: Number(process.env.SAFA_E2E_HEIGHT ?? 900) }).catch(() => {});
  };
  await open();

  // Connections
  await see("Claude Code is installed");
  await press("Connect Slack");
  await type("User OAuth Token", "xoxp-e2e-slack");
  await press("Save", ".row");
  await see("Connected as qusai in Acme");
  await press("Connect Jira");
  await type("Jira address", `http://127.0.0.1:${PORT}`);
  await type("Atlassian email", "me@acme.test");
  await type("API token", "e2e-jira");
  await press("Save", ".row");
  await see("Connected as Qusai");
  await press("Connect Bitbucket");
  await type("API token", "e2e-bitbucket");
  await press("Save", ".row");
  await until("Bitbucket", () => js(`return document.querySelectorAll(".chip.good").length === 3`));
  // The folder picker belongs to the system, so the test adds the folder directly.
  await js(`return window.__TAURI_INTERNALS__.invoke("add_repo", { path: arguments[0] }).then(() => location.reload())`, repo);
  await see("Needs your reply", 30);
  await press("Connections");
  await see("payments-api");
  await shot("1-connect");
  await press("See what needs me");

  // Catch-up
  await see("Cache currency rates");
  await see("The build failed on PAY-439");
  await press("Lena Fischer Slack");
  await press("Draft with Claude");
  await until("a draft", () => js(`return document.querySelector("#draft").value.startsWith("I suggest 72 hours")`));
  await shot("2-catch-up");
  await press("Send to Slack");
  await until("the reply", () => sent.some((s) => s.path === "/slack/chat.postMessage" && s.body.text.startsWith("I suggest")));
  await until("the item to go", () => js(`return !document.body.innerText.includes("Should failed webhooks retry for 24")`));

  // Tickets
  await press("Tickets");
  await see("Fix the build");
  await see("Reply to Omar Haddad");
  await shot("3-tickets");
  await press("PAY-493");
  await see("Email the account owner 14 days");
  await press("Fit to this ticket");
  await see("Plan the expiry warning");
  await shot("4-ticket");

  // Worktree, terminal, step, push, pull request
  await press("Create worktree");
  const tree = join(home, "code", "payments-api-worktrees", "PAY-493");
  await until("the worktree", () => js(`return [...document.querySelectorAll("option")].some((o) => o.textContent.includes("feature/PAY-493-warn-before-an-api-key"))`));
  await until("a terminal", () => js(`return !!document.querySelector(".term-box .xterm")`));
  await js(`document.querySelector(".xterm-helper-textarea").focus()`);
  const keys = [...("pwd > typed.txt; echo the quick brown fox jumps over the lazy dog >> typed.txt" + "\uE007")].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]);
  await call("POST", `${session}/actions`, { actions: [{ type: "key", id: "keyboard", actions: keys }] });
  await until("typing in the terminal", () => readdirSync(tree).includes("typed.txt") && readFileSync(join(tree, "typed.txt"), "utf8").trim() === `${tree}\nthe quick brown fox jumps over the lazy dog`);
  sh("rm", ["typed.txt"], tree);
  await press("Run in a terminal");
  await see("1 commit not pushed yet.", 20);
  await shot("5-in-progress");
  await press("See changes");
  await see("+const WarnDays = 14");
  await shot("6-changes");
  await press("Close", "dialog");
  assert.equal(sh("git", ["branch"], join(home, "server/acme/payments-api.git")).includes("PAY-493"), false, "nothing may be pushed before the button");
  await press("Push commit");
  await see("Your branch is on the server.");
  assert.match(sh("git", ["log", "-1", "--format=%s", "feature/PAY-493-warn-before-an-api-key"], join(home, "server/acme/payments-api.git")), /Warn 14 days/);
  await press("Open a pull request");
  await see("Title");
  await press("Open pull request", "dialog");
  await see("Pull request #330", 20);
  await see("Running");
  await shot("7-pull-request");

  // What changed, and the files of the worktree.
  await press("Changes");
  await see("Side by side");
  await see("const WarnDays = 14");
  await shot("8-changes-tab");
  await press("Side by side");
  await press("Open in Files");
  await see("In this file");
  await see("Open in your editor");
  await shot("9-files-tab");
  await press("Work");
  assert.equal(await js(`return document.querySelectorAll(".term-tabs span").length`), 2, "terminals survive a change of view");

  // Skills, reproducing the issue, and what the sessions made.
  await press("Skills");
  await see("/run-app");
  await shot("10-skills");
  await press("Steps");
  await press("Reproduce the issue");
  await see("The issue happened", 20);
  await shot("11-reproduced");
  await press("See 1 screenshot");
  await see("The key expires tomorrow.");
  await shot("12-output");
  await press("Add to Jira ticket");
  await see("Added to PAY-493");
  assert.ok(sent.some((s) => s.path.endsWith("/issue/PAY-493/attachments")), "the screenshot goes to Jira");
  await press("Plan for the expiry warning");
  await see("Email the owner 14 days before.");
  await shot("13-document");
  // The first session has ended, so it was evaluated without a button.
  await press("Evals");
  await press("Plan the expiry warning", "section[aria-label='Claude sessions']");
  await see("Added the constant for the warning", 30);
  await see("The last test run ended with an error.");
  const evaluated = readFileSync(join(home, "evaluated.txt"), "utf8");
  for (const text of ["Read keys.go for PAY-493.", "+const WarnDays = 14", "Email the owner **14 days** before.", "I added the constant."]) assert.ok(evaluated.includes(text), `the evaluation is given: ${text}`);
  await shot("14-evals");
  // The errors of a session, and a fix for future runs.
  await press("Fix for future runs", "ul[aria-label='Errors']");
  await see("Suggested change to");
  await shot("14-fix");
  await press("Save for future runs");
  await see("Saved in CLAUDE.md");
  assert.equal(readFileSync(join(tree, "CLAUDE.md"), "utf8"), "Run go test, not npm test.\n");
  await shot("15-fixed");
  await press("Undo");
  await until("the file to go", () => !readdirSync(tree).includes("CLAUDE.md"));
  await press("Work");

  // Close the worktree, and open it again.
  await press("Close worktree");
  await see("Close the worktree for PAY-493?");
  await shot("16-close");
  await press("Close worktree", "dialog");
  await see("The worktree for PAY-493 is closed.");
  await see("Closed 1");
  await press("Refresh");
  await see("Updated just now.");
  await shot("17-closed");
  await press("Reopen", ".toast");
  await see("Pull request #330");
  assert.equal(readFileSync(join(tree, "keys.go"), "utf8").includes("WarnDays"), true, "closing keeps the folder");

  // Review somebody else's pull request, post a comment and approve.
  await press("Reviews");
  await see("Cache currency rates for one hour");
  // First as a summary in the terminal, with a question about it.
  await press("Review", "section[aria-label='Pull request']");
  await see("Suggested decision: comment", 30);
  await type("Ask Claude about this summary", "Is it safe to merge?\uE007");
  await see("grows without a limit", 30);
  await shot("18-review-question");
  assert.ok(!sent.some((s) => s.path.includes("/318/")), "a question posts nothing");
  await press("Review again");
  await press("Change settings");
  await press("Comments for the pull request");
  await shot("18-reviews");
  await press("Review", "section[aria-label='Pull request']");
  await see("Comments ready to post", 30);
  assert.ok(!sent.some((s) => s.path.endsWith("/318/comments")), "a review posts nothing by itself");
  await shot("19-review");
  await press("Post 1 comment");
  await until("the comment", () => sent.some((s) => s.path.endsWith("/318/comments") && s.body.inline?.to === 2));
  await press("Approve");
  await see("You approved it.");
  assert.ok(sent.some((s) => s.path.endsWith("/318/approve")));
  await shot("20-approved");

  // Turn auto review on. Nothing that already waits is reviewed.
  await press("Auto review is off");
  await see("Auto review is off. You start each review yourself.");
  await press("On");
  await see("Choose at least one repository to start.");
  await tick("payments-api");
  await tick("Post comments, then approve or request changes");
  await see("leaves the rest to you");
  await shot("21-auto-review");
  await press("‹ Reviews");
  await see("Auto review is on");

  // After a restart, everything is still there, and no token is in a file.
  await call("DELETE", session);
  await sleep(1000);
  await open();
  await see("Needs your reply");
  await press("PAY-493");
  await see("Pull request #330");
  const files = sh("sh", ["-c", `grep -rlE 'xoxp-e2e|e2e-jira|e2e-bitbucket' "$0" --include='*.json' || true`, home]);
  assert.equal(files, "", "tokens must stay in the keychain");
  await call("DELETE", session);
  console.log("The app works from catch-up to pull request.");
} finally {
  driver.kill();
  server.close();
}
