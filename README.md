# Safa

A desktop app for Linux, Windows and macOS that shows what needs you across Slack, Jira, Bitbucket and GitHub, and helps you ship each ticket from its own git worktree.

**This is an early version.** It has been tested with stand-in services, not yet with real accounts.

## What it does

- **Catch-up:** checks every hour or every day, and lists the messages, comments, reviews and failed builds that wait for you.
- **Replies:** Claude or ChatGPT can draft a reply. Nothing is sent until you press Send.
- **Tickets:** lists the Jira tickets assigned to you, with their pull requests and the next thing to do.
- **Worktrees and terminals:** one button makes a worktree for a ticket and switches to it. Each ticket can have several terminals. A finished worktree can be closed, and reopened later.
- **Workflows:** suggests the steps to finish a ticket, and runs each step in Claude Code or Codex.
- **Changes and files:** shows what a ticket changed, one file at a time, and lets you read the worktree and find a class or function.
- **Skills:** lists the skills and commands of the repository and your own, each with a prompt for the ticket.
- **Reproduce and output:** writes a prompt that reproduces a ticket's issue in the running app, and keeps the plans and screenshots that Claude makes. You can add them to the Jira ticket.
- **Evals:** evaluates each Claude Code session that Safa starts, by itself, when the session ends or 5 minutes after Claude has finished. It checks whether Claude did what was asked, the tests pass, it stayed in scope, it followed your CLAUDE.md, and it ran without trouble. Each result has its reason and evidence. For a failed check or command, Safa can suggest a change to CLAUDE.md, a skill or settings so the next run goes better. You see it before it is saved.
- **Reviews:** lists the pull requests that wait for your review, and reviews one when you press the button, as a summary that you can ask questions about, or as comments that you choose and post. You approve or request changes yourself.
- **Auto review:** off until you turn it on. It reviews pull requests that newly ask for your review, in the repositories you choose, and by default posts nothing. You can let it post comments, or also approve and request changes by rules that you set.
- **Pull requests:** shows what will be pushed, then pushes and opens the pull request when you say so.

## Run it

You need [Node.js](https://nodejs.org) 22 or later, [Go](https://go.dev/dl/) 1.25 or later, [Rust](https://rustup.rs) 1.88 or later, git, and [what Tauri needs](https://v2.tauri.app/start/prerequisites/) on your system.

```sh
npm install
npm run app      # run it while you change it
npm run bundle   # make an installer
```

Each push also makes installers. Open the latest run of the [Build workflow](https://github.com/QusaiBSafa/safa-ai-idea-system/actions/workflows/build.yml) and download the one for your system. They are not signed, so Windows and macOS warn you before they open. Each build has a higher version than the one before (0.2.57, then 0.2.58), so installing it upgrades Safa and keeps your settings. Quit Safa first. For a release, raise the middle number (to 0.3.0) before you tag it, or it counts as older than the builds you already have.

Then [connect your tools](docs/connect.md).

## Privacy and safety

- Safa has no server. It talks from your computer directly to the services you connect.
- Tokens are kept in your system's keychain. The last catch-up, your settings and your workflow steps are kept in files in the app's data folder.
- The scheduled checks follow fixed rules and use no AI, unless you turn auto review on. The AI also runs by itself once a Claude session has finished, to evaluate it. Otherwise it runs only when you press a button. It gets the text that it needs, such as the conversation or the ticket.
- For an evaluation, Safa keeps what you asked, the commands that Claude ran, their errors and the end of test runs, in files in the app's data folder for 60 days. Claude gets these with the changes, the ticket and your CLAUDE.md.
- Steps run in your own terminal with your own access to files. Claude Code is told not to run `git push`, but read what an AI wants to run before you allow it.

## Known limits

- A pull request is matched to a ticket when its branch or title has the ticket's key.
- Slack replies are found when someone mentions you or writes to you directly. A thread that continues without a mention is not found.
- One check reads at most 40 Slack direct conversations.
- Bitbucket reviews are found in repositories of your workspaces that changed in the last 90 days. GitHub reviews are found only in connected repositories. Without a local copy of a repository, a review sees the changes only, and auto review leaves it alone. On GitHub, a review asked of a team, not of you by name, is not found.
- Evaluations count toward your Claude plan or API key. An AI makes them, so they can be wrong.
- Auto review runs only while Safa is open. An AI can miss problems, and a pull request's text can try to mislead it, so think before you let it approve in your name.
- Only Jira Cloud, Bitbucket Cloud and github.com are supported.

## How it is built

| Folder | What it holds |
| --- | --- |
| `src` | The screens, in React and TypeScript |
| `src-tauri` | The window, terminals, git and keychain, in Rust with [Tauri](https://tauri.app) |
| `service` | The service that checks Slack, Jira, Bitbucket and GitHub, in Go |
| `e2e` | A test that drives the whole app on Linux |

The window starts the Go service and talks to it over standard input and output, so no network port is opened.

```sh
npm run service && npm run build                  # needed once before the Rust tests
npm test                                          # screens
(cd service && go test ./...)                     # service
cargo test --manifest-path src-tauri/Cargo.toml   # window
npm run tauri -- build --debug --no-bundle && npm run e2e   # whole app, Linux only
```

## License

[MIT](LICENSE)
