# Snow

A desktop app for Linux, Windows and macOS that shows what needs you across Slack, Jira, Bitbucket and GitHub, and helps you ship each ticket from its own git worktree.

**This is an early version.** It has been tested with stand-in services, not yet with real accounts.

## What it does

- **Catch-up:** checks every 10 minutes, every hour or every day, and lists the messages, comments, reviews and failed builds that wait for you.
- **Replies:** Claude or ChatGPT can draft a reply. Nothing is sent until you press Send.
- **Tickets:** lists the Jira tickets assigned to you, with their pull requests and the next thing to do.
- **Worktrees and terminals:** one button makes a worktree for a ticket and switches to it. The parts around the terminal can be collapsed to give it more room. Each ticket can have several terminals. A finished worktree can be closed, and reopened later.
- **Summary:** the Work tab of a ticket starts with a summary of up to 5 lines. The AI writes it once, and Snow keeps it. When the ticket changes, Snow offers to update it.
- **Workflow:** suggests one prompt that takes a ticket from start to finish, which you can change and run in Claude Code or Codex. In Settings you say how you like to work, for example what to do first for a bug, and the AI builds the prompt on that.
- **Changes and files:** shows what a ticket changed, one file at a time, and lets you read the worktree and find a class or function.
- **Skills:** lists the skills and commands of the repository and your own, each with a prompt for the ticket.
- **Reproduce and output:** writes a prompt that reproduces a ticket's issue in the running app, and keeps the plans and screenshots that Claude makes. New Markdown files and pictures in the ticket's worktree are listed too. You can add them to the Jira ticket.
- **My tasks:** keeps tasks and notes that have no ticket. Snow can remind you once or on repeat, open a terminal where Claude already knows the task, or let Claude do the task at a time you choose. The result, or a question from Claude, waits in the list.
- **Token usage:** shows the tokens of the running session under its terminal, and of every session in Evals. A bar at the bottom shows your Claude or ChatGPT plan and how much of each limit is used.
- **Evals:** evaluates each Claude Code session that Snow starts, by itself, when the session ends or 5 minutes after Claude has finished. It checks whether Claude did what was asked, the tests pass, it stayed in scope, it followed your CLAUDE.md, and it ran without trouble. Each result has its reason and evidence. For a failed check or command, Snow can suggest a change to CLAUDE.md, a skill or settings so the next run goes better. You see it before it is saved.
- **Reviews:** lists the pull requests that wait for your review, and reviews one when you press the button, as a summary that you can ask questions about, or as comments that you choose and post. You approve or request changes yourself. The AI reads the full code of the pull request's branch, which Snow fetches with git into a temporary copy of the folder shown above the review.
- **Auto review:** off until you turn it on. It reviews pull requests that newly ask for your review, in the repositories you choose, and by default posts nothing. You can let it post comments, or also approve and request changes by rules that you set.
- **Pull requests:** shows what will be pushed, then pushes and opens the pull request when you say so.
- **Settings:** connects your tools, chooses between Claude and ChatGPT, and hides the screens and ticket tabs that you do not use. Hiding Reviews, My tasks or Evals also pauses the work they do by themselves.

## Run it

You need [Node.js](https://nodejs.org) 22 or later, [Go](https://go.dev/dl/) 1.25 or later, [Rust](https://rustup.rs) 1.88 or later, git, and [what Tauri needs](https://v2.tauri.app/start/prerequisites/) on your system.

```sh
npm install
npm run app      # run it while you change it
npm run bundle   # make an installer
```

Each push also makes installers. Open the latest run of the [Build workflow](https://github.com/QusaiBSafa/snow-ai-idea-system/actions/workflows/build.yml) and download the one for your system. They are not signed, so Windows and macOS warn you before they open. Each build has a higher version than the one before (0.2.57, then 0.2.58), so installing it upgrades Snow and keeps your settings. Quit Snow first. For a release, raise the middle number (to 0.3.0) before you tag it, or it counts as older than the builds you already have.

### If you used Safa

Snow is the new name of Safa, and it installs as a separate app. Quit Safa from its tray icon before you open Snow for the first time. Snow then copies your settings, tasks, sessions and tokens. macOS may ask you to let Snow read the tokens that Safa saved.

When everything is there, remove Safa, or both apps check your services and run your scheduled tasks. On Ubuntu and Debian, that is `sudo apt remove safa`. Safa's data stays in its folder, `io.github.qusaibsafa.safa`. Older conversations with Claude about a task without a project still open from there.

Then [connect your tools](docs/connect.md).

## Privacy and safety

- Snow has no server. It talks from your computer directly to the services you connect.
- Tokens are kept in your system's keychain. The last catch-up, your settings, and the prompts and summaries of your tickets are kept in files in the app's data folder.
- The scheduled checks follow fixed rules and use no AI, unless you turn auto review on. The AI also runs by itself once a Claude session has finished, to evaluate it, for the tasks that you schedule, for the summary of a ticket when you first open it, and for its suggested prompt when it has a worktree. Otherwise it runs only when you press a button. It gets the text that it needs, such as the conversation or the ticket.
- For an evaluation, Snow keeps what you asked, the commands that Claude ran, their errors and the end of test runs, in files in the app's data folder for 60 days. Claude gets these with the changes, the ticket and your CLAUDE.md.
- A scheduled task may only read, unless you let it change files. Then it works in a new worktree on its own branch. Claude Code is told not to push, and Snow turns off pushing in git for that run. A project that sets its own push address in git can still get around this.
- To show tokens and limits, Snow reads the token counts in the session files that Claude Code and Codex keep on your computer, and asks Claude Code which plan you have. For the sessions it starts, it also sets a status line in Claude Code that passes on the limits. Your own status line still shows. Tasks, notes and token counts stay in files in the app's data folder.
- Prompts run in your own terminal with your own access to files. Claude Code is told not to run `git push`, but read what an AI wants to run before you allow it.

## Known limits

- A pull request is matched to a ticket when its branch or title has the ticket's key.
- Slack replies are found when someone mentions you or writes to you directly. A thread that continues without a mention is not found.
- One check reads at most 40 Slack direct conversations.
- Bitbucket reviews are found in repositories of your workspaces that changed in the last 90 days. GitHub reviews are found only in connected repositories. Without a local copy of a repository, a review sees the changes only, and auto review leaves it alone. When the branch of a pull request cannot be fetched, for example from a fork on Bitbucket, a review reads the branch it goes into and the changes. On GitHub, a review asked of a team, not of you by name, is not found.
- Evaluations count toward your Claude plan or API key. An AI makes them, so they can be wrong.
- Reminders and scheduled tasks need Snow to be open. What came due while it was closed comes when you next open it.
- Limits are known only after the AI has answered once, and are as new as its last answer. With an API key there is no limit to show.
- Asking Claude about a result continues the same session. Codex starts a new one that is told the result.
- Auto review runs only while Snow is open. An AI can miss problems, and a pull request's text can try to mislead it, so think before you let it approve in your name.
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
