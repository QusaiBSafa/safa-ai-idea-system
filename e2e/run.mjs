import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { start } from "./services.mjs";

const home = process.env.SNOW_E2E_HOME;
const shots = resolve(process.env.SNOW_E2E_SHOTS ?? "e2e/shots");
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
// Somebody else's branch is only on the server, so a review has to fetch it.
const other = join(home, "other");
sh("git", ["clone", "-q", "server/acme/payments-api.git", other]);
sh("git", ["checkout", "-q", "-b", "cache-rates"], other);
writeFileSync(join(other, "rates.go"), "package keys\n");
sh("git", ["add", "."], other);
sh("git", ["commit", "-q", "-m", "Cache the rates"], other);
sh("git", ["push", "-q", "origin", "cache-rates"], other);
const head = sh("git", ["rev-parse", "--short=12", "HEAD"], other);

writeFileSync(join(home, "hook.cjs"), `const { hooks, statusLine } = JSON.parse(require("fs").readFileSync(process.argv[2]));
const { command, args } = hooks.PostToolUseFailure[0].hooks[0];
const events = [
  { hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command: "npm test" }, error: "Exit code 1\\nnpm: no test script" },
  { hook_event_name: "Stop", last_assistant_message: "I added the constant." },
];
const { execFileSync } = require("child_process");
const { mkdirSync, writeFileSync } = require("fs");
const [, , , session, talk] = process.argv;
if (!talk) for (const event of events) execFileSync(command, args, { input: JSON.stringify(event) });
// Claude Code keeps a transcript, and tells its status line how full things are.
const dir = process.env.HOME + "/.claude/projects/e2e";
mkdirSync(dir, { recursive: true });
const usage = talk ? { input_tokens: 7000, cache_read_input_tokens: 25000, output_tokens: 4000 } : { input_tokens: 29000, cache_read_input_tokens: 141000, output_tokens: 14000 };
writeFileSync(dir + "/" + session + ".jsonl", JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { id: "m-" + session, usage } }) + "\\n");
const resets = (hours) => Math.floor(Date.now() / 1000) + hours * 3600;
const status = {
  cwd: process.cwd(), transcript_path: dir + "/" + session + ".jsonl", context_window: { used_percentage: talk ? 18 : 62 },
  rate_limits: { five_hour: { used_percentage: 46, resets_at: resets(2) }, seven_day: { used_percentage: 63, resets_at: resets(72) } },
};
execFileSync("sh", ["-c", statusLine.command], { input: JSON.stringify(status) });
`);

// What it answers to a scheduled task, as Claude Code writes it with stream-json.
writeFileSync(join(home, "task.cjs"), `const asked = require("fs").readFileSync(0, "utf8");
const { execSync } = require("child_process");
let result;
if (asked.startsWith("My answer: Yes")) {
  execSync("touch node22 && git add node22 && git commit -q -m 'Move to Node 22'");
  try { execSync("git push origin HEAD:refs/heads/leak", { stdio: "ignore" }); } catch {}
  result = { state: "done", headline: "Updated 8 packages", findings: [{ title: "Node 22", detail: "The tests pass." }] };
} else if (asked.includes("Update old packages")) {
  result = { state: "question", question: "Should I also move from Node 20 to Node 22?", why: "7 packages are updated and the tests pass. The last one works only with Node 22.", options: ["Yes, move to Node 22", "No, leave that package"] };
} else {
  result = { state: "done", headline: "2 new errors since yesterday", findings: [
    { title: "Currency rate is empty", detail: "14 times, first at 2:12 AM. The bank did not answer, and rates/cache.go saved an empty rate." },
    { title: "Webhook timed out for one merchant", detail: "3 times, always the same address." }] };
}
console.log(JSON.stringify({ type: "result", is_error: false, session_id: "0b0e7a3e-0000-4000-8000-000000000009", result: JSON.stringify(result), modelUsage: { m: { inputTokens: 9000, outputTokens: 3000, cacheReadInputTokens: 30000, cacheCreationInputTokens: 0 } } }));
`);

// A stand-in for Claude Code. It answers drafts, and makes one commit in a step.
const bin = join(home, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "claude"), `#!/bin/sh
[ "$1" = "auth" ] && echo '{"loggedIn":true,"subscriptionType":"max"}' && exit 0
if [ "$1" = "-p" ]; then
  case "$*" in *--permission-mode*) exec node ${join(home, "task.cjs")} ;; esac
  asked=$(cat)
  case "$asked" in
    *"Summarize the Jira ticket"*)
      echo x >> ${join(home, "summaries.txt")}
      echo '["Merchants learn too late that an API key has expired.","Email the account owner 14 days before."]' ;;
    *"Write one prompt that"*)
      echo "$asked" > ${join(home, "workflow.txt")}
      echo 'Read keys.go for PAY-493.' ;;
    *"to reproduce the issue"*) echo 'Reproduce PAY-493 (Warn before an API key expires). Do not change any code.' ;;
    *"My last question: Is it safe to merge?"*) echo 'Not yet. The map in keys.go, line 2 grows without a limit.' ;;
    *'"findings"'*) ls > ${join(home, "reviewed.txt")}; echo '{"summary":"Keeps the currency rates for an hour.","decision":"comment","findings":[{"severity":"serious","path":"keys.go","line":2,"comment":"The map is never emptied."}]}' ;;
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
session=
talk=
case "$*" in *"one of my own tasks"*) talk=1 ;; esac
while [ $# -gt 0 ]; do
  [ "$1" = "--add-dir" ] && out=$2
  [ "$1" = "--settings" ] && settings=$2
  [ "$1" = "--session-id" ] && session=$2
  shift
done
# A command fails, and Claude Code would run the session's hook.
node ${join(home, "hook.cjs")} "$settings" "$session" $talk
if [ -n "$talk" ]; then
  printf '# Notes for sprint planning\\n\\nPAY-482 comes first.\\n' > "$out/notes.md"
  echo "Here is a first draft."
  exec sleep 600
fi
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

const { server, sent } = await start(PORT, head);
const app = resolve("src-tauri/target/debug/snow");
const driver = spawn("tauri-driver", [], { stdio: "inherit", env: { ...process.env, SNOW_TEST: "1", SNOW_TEST_SERVER: `http://127.0.0.1:${PORT}`, SHELL: "/bin/sh", PATH: `${bin}:${process.env.PATH}` } });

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
    await call("POST", `${session}/window/rect`, { width: Number(process.env.SNOW_E2E_WIDTH ?? 1440), height: Number(process.env.SNOW_E2E_HEIGHT ?? 900) }).catch(() => {});
  };
  await open();

  // The first start
  await see("Claude Code is installed");
  await press("Connect Slack");
  await type("User OAuth Token", "xoxp-e2e-slack");
  await press("Connect Slack", ".tool-form");
  await see("Connected as qusai in Acme");
  await press("Connect Jira");
  await type("Jira address", `http://127.0.0.1:${PORT}`);
  await type("Atlassian email", "me@acme.test");
  await type("API token", "e2e-jira");
  await press("Connect Jira", ".tool-form");
  await see("Connected as Qusai");
  await press("Connect Bitbucket");
  await type("API token", "e2e-bitbucket");
  await press("Connect Bitbucket", ".tool-form");
  // The stand-in for Bitbucket does not know every address, so a check may say "Problem" there.
  await until("Bitbucket", () => js(`return document.querySelectorAll(".rows .chip").length === 3`));
  await shot("1-connect");
  // The folder picker belongs to the system, so the test adds the folder directly.
  await js(`return window.__TAURI_INTERNALS__.invoke("add_repo", { path: arguments[0] }).then(() => location.reload())`, repo);
  await see("Needs your reply", 30);
  await press("Settings");
  await see("Everything is shown");
  await shot("1-settings");
  await press("Repositories");
  await see(repo);
  await press("Claude and ChatGPT");
  await see("Signed in through Claude Code. Max plan.");
  await shot("1-settings-ai");
  await press("Suggested workflow");
  await type("What Claude should consider", "If this is a new feature: show me a plan first.");
  await see("Uses your text");
  await shot("1-settings-workflow");
  await press("Jira and other tools");
  await see(`127.0.0.1:${PORT}, as me@acme.test`);
  await press("Connect GitHub");
  await shot("1-settings-tools");
  await press("Catch-up", ".settings > nav");
  await press("Every 10 minutes");
  await see("Snow checks every 10 minutes while it is open.");
  await shot("1-settings-checks");
  await press("Every hour");
  await press("Catch-up");
  await press("Check now");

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
  await see("Merchants learn too late that an API key has expired.");
  await see("Create the worktree first.");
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
  await until("the prompt", () => js(`return document.querySelector(".workflow textarea")?.value === "Read keys.go for PAY-493."`));
  assert.ok(readFileSync(join(home, "workflow.txt"), "utf8").includes("If this is a new feature: show me a plan first."), "the text in Settings is used");
  await shot("5-prompt");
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
  await press("Prompt", ".workflow");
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
  await press("Suggested workflow", "section[aria-label='Claude sessions']");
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
  // What Claude leaves in the worktree is listed too, also from a terminal that Snow knows nothing about.
  mkdirSync(join(tree, "docs"));
  writeFileSync(join(tree, "docs/email-notes.md"), "# Notes about the email\n\nIt goes to the **owner** only.\n");
  writeFileSync(join(tree, "settings-page.png"), readFileSync(resolve("src-tauri/icons/icon.png")));
  await press("Output");
  await press("settings page");
  await see("settings-page.png in the worktree");
  await until("the picture", () => js(`return document.querySelector("img.full")?.naturalWidth > 0`));
  await press("Notes about the email");
  await see("It goes to the owner only.");
  await shot("15-output-of-the-worktree");
  sh("rm", ["-r", "docs", "settings-page.png"], tree);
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
  await see(`payments-api, cache-rates at ${head.slice(0, 7)}`);
  assert.ok(readFileSync(join(home, "reviewed.txt"), "utf8").includes("rates.go"), "the review reads the pull request's own code");
  assert.ok(!readdirSync(repo).includes("rates.go") && sh("git", ["worktree", "list"], repo).split("\n").every((l) => !l.includes("snow-review-")), "the user's folder stays as it is");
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

  // My tasks: a task that Claude does, one where it asks, and a talk in a terminal.
  await press("My tasks");
  await see("Keep the work that has no ticket here");
  await shot("22-no-tasks");
  await press("Add a task", ".welcome");
  await type("Title", "Check for new errors in payments-api");
  await press("In 1 hour");
  await tick("Let Claude do it");
  await see("Claude never pushes code or posts messages by itself.");
  await shot("23-new-task");
  await press("Add task");
  await see("Next run: ");
  await press("Run now");
  await see("2 new errors since yesterday", 30);
  await see("42k tokens");
  await shot("24-result");
  await press("Add a task");
  await type("Title", "Update old packages");
  await press("Tomorrow");
  await tick("Let Claude do it");
  await tick("Change files, in a new worktree");
  await press("Add task");
  await press("Run now");
  await see("Should I also move from Node 20 to Node 22?", 30);
  await shot("25-question");
  await press("Yes, move to Node 22");
  await see("Updated 8 packages", 30);
  await see("Nothing was pushed.");
  assert.match(sh("git", ["branch", "--list", "task/*"], repo), /task\/update-old-packages-/);
  assert.equal(sh("git", ["branch"], join(home, "server/acme/payments-api.git")).includes("leak"), false, "a task may not push");
  await press("Add a note");
  await type("Title", "Prepare my notes for sprint planning");
  await press("Add note");
  await press("Open terminal");
  await see("36k tokens in this session so far", 30);
  await see("Memory 18% full");
  await shot("26-talk");
  await press("Task details");
  await see("Notes for sprint planning");

  // The account, and the tokens of a ticket.
  await press("Claude, Max plan");
  await see("Tokens used in Snow today");
  await see("63% used");
  await shot("27-account");
  await press("Close", ".accounts");
  await press("PAY-493");
  await press("Run again", ".workflow");
  await see("184k tokens in this session so far", 30);
  await see("All 3 sessions of this ticket: 552k");
  await shot("28-tokens");
  await press("Collapse ticket details");
  await press("Collapse workflow");
  await press("Collapse token usage");
  assert.equal(await js(`return document.querySelectorAll(".strip").length`), 2);
  assert.ok(await js(`const [b, s] = document.querySelectorAll(".strip.at-right > *"); return b.getBoundingClientRect().bottom <= s.getBoundingClientRect().top`), "the name is below the button");
  await shot("29-collapsed");
  await press("Evals");
  await see("552k tokens in 3 sessions of this ticket");
  await see("Token usage");
  await see("Errors in this session");
  await shot("30-evals-tokens");

  // Hide what is not used. The terminals keep running, and can still be reached.
  await press("Work");
  await press("New terminal");
  await press("Settings");
  await press("Reviews", ".switches");
  await see("Reviews is hidden.");
  await press("Undo", ".toast");
  await see("Everything is shown");
  for (const name of ["Reviews", "Work", "Evals"]) await press(name, ".switches");
  await press("Account usage", ".settings > .part");
  await see("4 hidden");
  await until("the usage bar to go", () => js(`return !document.querySelector(".usage")`));
  await shot("30-hidden");
  await press("PAY-493");
  const shownTabs = () => js(`return [...document.querySelectorAll(".tabs button")].map((b) => b.innerText.split(/\\s/)[0]).join(" ")`);
  assert.equal(await shownTabs(), "Changes Files Output");
  await see("still running.");
  await shot("30-no-work");
  await press("Open", ".no-work .running");
  await until("the terminal", () => js(`return !!document.querySelector(".bench:not([hidden]) .term-box .xterm")`));
  assert.equal(await shownTabs(), "Work Changes Files Output");
  await press("Changes");
  assert.equal(await shownTabs(), "Changes Files Output");

  // After a restart, everything is still there, and no token is in a file.
  await call("DELETE", session);
  await sleep(1000);
  await open();
  await see("Needs your reply");
  await press("Settings");
  await see("4 hidden");
  await press("Show everything");
  await see("Everything is shown.");
  await press("PAY-493");
  await until("the parts that stay collapsed", () => js(`return document.querySelectorAll(".strip").length === 2`));
  await press("Expand workflow");
  await see("Pull request #330");
  await see("Merchants learn too late that an API key has expired.");
  assert.equal(readFileSync(join(home, "summaries.txt"), "utf8"), "x\n", "a summary is written once");
  const files = sh("sh", ["-c", `grep -rlE 'xoxp-e2e|e2e-jira|e2e-bitbucket' "$0" --include='*.json' || true`, home]);
  assert.equal(files, "", "tokens must stay in the keychain");
  await call("DELETE", session);
  await sleep(1000);

  // A reminder that came while Snow was closed, and a limit that is reached.
  const data = join(home, "data/io.github.qusaibsafa.snow");
  const tasks = JSON.parse(readFileSync(join(data, "tasks.json"), "utf8"));
  const at = (hours) => new Date(Date.now() + hours * 36e5).toISOString();
  tasks[0].at = at(-0.1);
  const add = (title, more) => tasks.push({ ...tasks[2], id: `e2e${tasks.length}`, title, kind: "task", runs: [], ...more });
  add("Ask Omar which total finance uses", { at: at(-0.2), text: "The refund page rounds each line and the receipt rounds once. PAY-439 waits for it." });
  add("Find feature flags that nobody uses", { at: at(72) });
  add("Send Lena the page about API keys", { done: true });
  writeFileSync(join(data, "tasks.json"), JSON.stringify(tasks));
  const limits = [{ name: "5-hour limit", used: 100, resets: at(2) }, { name: "Weekly limit", used: 63, resets: at(72) }];
  writeFileSync(join(data, "usage.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(data, "usage.json"), "utf8")), accounts: { claude: { ai: "claude", plan: "Max plan", at: at(0), limits }, codex: { ai: "codex", plan: "Plus plan", at: at(0), limits: [{ name: "5-hour limit", used: 38, resets: at(2) }, { name: "Weekly limit", used: 84, resets: at(48) }] } } }));
  writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await open();
  await see("Ask Omar which total finance uses", 30);
  await see("Limit reached");
  await shot("31-reminder");
  await press("Open task", ".reminder");
  await see("This reminder was for");
  await see("1 scheduled task waits until then.");
  await shot("32-tasks");
  await press("Check for new errors", ".items");
  await see("This waits until");
  await shot("33-waits");
  await press("Ask Omar", ".items");
  await press("Done", ".task .box");
  await see("Marked as done.");
  await press("Use ChatGPT until then");
  await see("ChatGPT, Plus plan");
  await see("84% used");
  await press("ChatGPT, Plus plan");
  await see("Use this one");
  await shot("34-chatgpt");
  // Both AIs in Settings. Each has its own way to pay.
  await press("Close", ".accounts");
  await press("Settings");
  await press("Claude and ChatGPT");
  await see("ChatGPT is in use");
  await press("Sign in to Codex");
  await press("I have signed in", "dialog");
  await press("An API key", "section[aria-label='ChatGPT']");
  await see("Through Codex, with an API key.");
  await press("Use Claude");
  await see("Snow now works with Claude.");
  await see("Signed in through Claude Code. Max plan.");
  await see("Through Codex, with an API key.");
  await shot("34-accounts");
  await press("Undo", ".toast");
  await see("ChatGPT is in use");
  await press("My plan", "section[aria-label='ChatGPT']");
  await call("POST", `${session}/window/rect`, { width: 1000, height: 800 });
  await press("Show and hide");
  await shot("34-narrow");
  assert.ok(await js(`return document.documentElement.scrollWidth <= innerWidth`), "nothing is cut off in a small window");
  await call("DELETE", session);
  await sleep(1000);

  // The first start after the app was renamed: only Safa has data and tokens.
  const old = join(home, "data/io.github.qusaibsafa.safa");
  renameSync(data, old);
  const secret = (...args) => execFileSync("secret-tool", args, { encoding: "utf8" });
  const owner = (app, name) => ["service", app, "username", name, "target", "default", "application", "rust-keyring"];
  const names = ["slack", "jira", "bitbucket"];
  for (const name of names) {
    const token = secret("lookup", ...owner("Snow", name));
    execFileSync("secret-tool", ["store", "--label", name, ...owner("Safa", name)], { input: token });
    secret("clear", ...owner("Snow", name));
  }
  // An older version had one API key, for the AI in use.
  execFileSync("secret-tool", ["store", "--label", "ai", ...owner("Safa", "ai")], { input: "sk-e2e" });
  await open();
  await see("ChatGPT, Plus plan", 30);
  assert.equal(secret("lookup", ...owner("Snow", "codex")), "sk-e2e");
  await press("My tasks");
  await see("Find feature flags that nobody uses");
  await press("Settings");
  await see("1 added");
  await press("Jira and other tools");
  await until("the tokens of Safa", () => js(`return document.querySelectorAll(".rows .chip").length === 3`));
  await shot("35-from-safa");
  for (const name of names) assert.equal(secret("lookup", ...owner("Snow", name)), secret("lookup", ...owner("Safa", name)));
  assert(existsSync(join(old, "tasks.json")), "Safa keeps its data");
  await call("DELETE", session);
  console.log("The app works from catch-up to pull request.");
} finally {
  driver.kill();
  server.close();
}
