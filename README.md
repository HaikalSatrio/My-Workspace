# Workspace

Workspace is a Windows desktop application for running multiple coding agents on one codebase as a coordinated team — with a Coordinator that plans the work, isolated git worktrees per agent, shared memory, and human approval before anything is merged.

**Version 1.0.0** · **Apache-2.0** · [Changelog](CHANGELOG.md)

## Why Workspace

A single coding agent is limited to one conversation and one working tree. When several agents work on the same task, they overwrite each other's changes, lose shared context, and leave you without a clear view of who is doing what.

Workspace solves that:

- **Parallel execution** — independent tasks run simultaneously across different agents, models, and accounts.
- **Isolation by default** — every agent works in its own git worktree and branch. Your project files change only when you merge.
- **Active coordination** — a Coordinator splits a goal into tasks, delegates them, answers agent questions (`ASK:`), retries failures, and reports progress.
- **Shared memory** uses scoped SQLite notes, agent inboxes, file reservations and task checkpoints.
- **One control surface** — task board, agent cards, real terminals, account limits, and shared memory in one UI.

## Screenshots

Board with 3/3 tasks completed, coordinator summary, and per-task results (project name redacted):

![Workspace Board](docs/screenshots/board.png?v=2)

Agents canvas with Coordinator, QA, planner, OpenCode, Frontend, Claude Code, backend, Codex, and Command Prompt:

![Workspace Agents](docs/screenshots/agents.png?v=2)

## Quick start

**Requirements:** Windows 10/11 (x64), Node.js 24, Git, Microsoft Edge, and Codex CLI. Optional harnesses: Claude Code, OpenCode, Gemini CLI, Qwen Code.

1. Download the latest release ZIP and extract it.
2. Run **Workspace.exe** (or **Mulai Workspace.cmd**). You can pin `Workspace.exe` to the taskbar or Start and drag a Git repository onto it.
3. Click **Open Git project** and choose a trusted repository with at least one commit.
4. Open **Accounts** (gear icon) and sign in to your provider accounts.
5. Type a goal in the bottom box with target **Team** and press Enter.

For development, run `npm install` and `npm start`. The UI is in English; the text you type is not translated, and agents reply in the language you use.

## How it works

1. You send one goal to the **Team**.
2. The **Coordinator** turns it into tasks on the **Board**.
3. Ready tasks are dispatched to matching agents; independent tasks run in parallel, dependent tasks wait for their prerequisites.
4. Each agent works in its own worktree and branch (`workspace/<name>-xxxx`), sharing notes and messages through the Memory tab.
5. On a completed board, **Merge & Push** integrates the recorded task commits and pushes the current branch to the same branch name on its upstream remote (default `origin`). It includes local commits already on that branch. Requires Git 2.38+ and a clean tracked working tree. Conflicts stop before the branch moves. If push fails, retry after resolving remote access or divergence. No force push.
6. For local integration only, review changes per agent with **View changes**, then **Merge** or **Merge all into project**. A merge is aborted if it would conflict; your working tree must be clean of tracked changes.

### QA and session controls

QA cards start on demand for verification tasks or direct assignments. A QA terminal opened by the board stops when its task ends or when ten minutes pass after dispatch without a completion report. Terminals you open manually stay open until you stop them or close the workspace.

Closing the last window pauses the board after a two-second reconnect period. Reopen the project and choose **Resume unfinished tasks** to continue. Opening an already active desktop project reconnects to its existing session.

### Coordinator

- Writes a task-specific prompt and can assign a worker by name or role.
- Delegates directly from chat using `<delegate agent="NAME">prompt</delegate>` (or `DELEGATE NAME: ...`). The prompt is sent to that agent's card, logged, and removed from the visible reply.
- Receives agent questions written as `ASK: ...` and answers or reassigns work.
- Can recruit up to three extra workers per board for queued tasks. Independent tasks also trigger recruitment when all available workers are assigned in the same scheduling pass.
- Workers retry ordinary failures and explicit `FAILED:` reports up to twice with the error in their next prompt.
- Can message agents, add/retry/stop/cancel tasks, record notes, and publish a report.
- Supervises after planning, on questions or failures, on new user direction, when the board stalls, and periodically (`superviseEvery`, default 45000 ms; `maxSuperviseRounds` default 24; `maxStalledRounds` default 1).

### Agents and terminals

- **Structured agents** run on Codex (`codex app-server`) or ACP harnesses (OpenCode, Gemini CLI, Qwen Code, Claude Code ACP).
- **CLI cards** run the real CLI in a PTY — Codex, Claude Code, OpenCode, PowerShell, CMD, WSL, or a custom command. Type directly in the card; board tasks are pasted into CLI cards and complete when the agent writes `DONE <key>: ...` to shared memory or you click **Mark done**.
- The canvas supports drag, resize, snapping (hold Alt to disable), maximize, and 1–4 column tiling. Layout is saved per project.
- Terminal cards require `@lydell/node-pty` and `@xterm/xterm` (included in `node_modules`; run `npm install` if the folder was copied without it).

### Shared memory and hooks

Open **Memory** to add notes, send messages or check handovers. The local SQLite database is stored at `%LOCALAPPDATA%\Astra\workspace-memory.sqlite`. Project records are separated by repository path. Keep this database private. It contains plaintext notes and previous versions, including copies of Markdown. Never store credentials.

- **Notes** supports full-text search and filters. Choose project for general context, knowledge for reusable findings, decision for rationale, or contract for interfaces. Working notes apply to the current board run. Division and agent scopes limit automatic context and MCP retrieval to matching recipients. The local operator can inspect all scopes. Only the operator can create global preferences shared across projects.
- **Messages** records the sender, recipient, priority, task and delivery status. Pending messages can be read with the inbox tool or in the next agent turn. Sending a note here does not launch a new model request. Routed items went through the existing coordinator channel. Acknowledged items were explicitly marked as read.
- **Checkpoints** shows task starts, progress, retries, handovers and completion with Git references. The next worker receives dependency results and the most recent progress. Choose **Board** and **Resume unfinished tasks** after reviewing an interrupted run.
- **History** shows revisions. Restore creates another version. Saving an out-of-date version is rejected. Use the same scope and title for each decision or interface to detect competing edits.
- **Markdown** preserves the original `MEMORY.md` and terminal completion protocol. Search and context use SQLite FTS5. Automatic retrieval is bounded. To enable optional semantic search, set `WORKSPACE_EMBED_MODEL` to a compatible locally installed Ollama model before launch. When requested, Workspace sends the query and up to 200 accessible notes to the local Ollama service and caches vectors by revision. No model is downloaded.

The planner lists paths in `files`. The scheduler sequences overlapping paths, reserves them during board tasks and checks for other active owners before committing. Reservations coordinate participating board agents. They cannot block unrelated external editors. Git worktrees remain isolated and the user decides when to merge.

The local `workspace_memory` MCP server provides roster, search, remember, send, inbox, acknowledge, reserve and checkpoint. Workspace configures it per session for Codex, ACP, OpenCode CLI and Claude Code CLI. Client support and tool permissions vary. Codex structured sessions can use these eight local memory tools automatically. Restart existing CLI sessions to pick up the new tools. Agents without MCP can still read the task context and append notes to Markdown.

When a worker explicitly calls checkpoint with `snapshot=true`, it authorizes transfer of its reviewed changes. During provider failure Workspace checks the same task base, file reservations and diff digest before creating a local checkpoint commit for the replacement worker. Only unstaged changes to existing, non-restricted text files are eligible. Changed snapshots, new files, unresolved conflicts and unverified changes require review. A checkpoint never pushes or merges into the original project.

The Markdown adapter remains available for custom integrations.

```js
new Team({
  repo,
  home,
  memoryStore: { read, write, append },
})
```

`buildDesktop` accepts `memory` plus `superviseEvery`, `superviseQuiet`, `maxSuperviseRounds`, and `maxStalledRounds`.

### Accounts and quotas

The **Accounts** panel shows Codex limits (typically 5-hour and weekly windows, or 30 days for free plans), reset times, and today's tokens. Display names are stored in `%LOCALAPPDATA%\Astra\profile-names.json` and token usage in `usage.json`. Claude accounts have separate config folders under `%LOCALAPPDATA%\Astra\claude-profiles\<id>` and are managed from **Accounts → Claude (Claude Code)**.

When quota runs out, structured Codex agents can fall back to another signed-in profile while keeping the selected model. Terminal agents use the profile that was active when the process started.

### Security and isolation

- Codex agents run inside the Windows Codex sandbox (`workspace-write`), writing only to their own worktree and shared memory, without network access.
- ACP harnesses have no Codex sandbox; Workspace auto-approves tool calls but blocks paths outside the agent's worktree and shared memory.
- Protected files (including `AGENTS.md`, `.github`, certain sensitive configs, and lockfiles) are not writable by CLI Workspace agents.
- The local server listens on `127.0.0.1` with a random port and session token. Do not share the session URL.
- Session data under `%LOCALAPPDATA%\Astra` is not encrypted. Avoid secrets in tracked files, and expect model token usage and costs to apply.

## CLI Workspace

The same orchestration engine is available from a Windows terminal for a single-goal, PR-oriented workflow. It uses Node.js built-ins and needs no `npm install`:

```powershell
Astra.cmd
# or
node astra.mjs
```

Example session:

```text
/cd D:\Projects\shop
/accounts
/agents 2
/check node tests/check.mjs
Add CSV export for the order filter. Include tests for an empty filter.
```

Key commands and behavior:

- `/demo` runs an offline self-test with fake agents and a local Git remote; it makes no model calls and publishes nothing.
- `/team default,default,studio` assigns worker slots across profiles; `/log` and `/tasks` inspect progress; `/pause`, `/resume`, `/list`, and `/open <id>` manage sessions.
- Agents edit a clean copy of `HEAD`; your working tree and index stay untouched. A write manager enforces ownership, versions, and file locks. Nothing is copied to your project or merged automatically.
- `/status` shows the working folder, `/diff` and `/diff <path>` show changes, `/notes` shows reports, and `/publish` pushes a candidate branch (no force push, no automatic merge).
- `/check` registers mandatory checks. Use a project script (`node tests/check.mjs`) or a trusted Docker image (`/check docker <image> sh ci/verify.sh`, no network, 3-minute limit). Commands are split on spaces without shell expansion.
- `/github login` and `/github on main` enable automatic branch push and PR creation; `/ci` shows GitHub checks. Head must match the target branch and the origin must be `github.com` over HTTPS or SSH.
- Optional paid API fallback: set `ASTRA_MODEL`, `ASTRA_KEY`, and optionally `ASTRA_URL` before starting. `/api` grants one-time permission for a task after ChatGPT failure.
- Limits: up to 30 tasks and 32 proposed files per response, each file under 512,000 bytes, and 128 MiB per Git revision. Symlinks, submodules, and binary file edits are unsupported. CLI data in `%LOCALAPPDATA%\Astra\factory` is unencrypted and can grow over time.

Do not run the desktop app and CLI on the same repository at the same time.

## Development and tests

```powershell
npm install
npm start
npm test
```

`npm test` runs offline tests (`node --test tests/*.test.mjs`) using temporary Git repositories and fake Codex/ACP/PTY agents. No real models are called and nothing is published to GitHub.

- [NOTICE](NOTICE) — third-party attributions

Errors from the desktop launcher are logged to `%LOCALAPPDATA%\Astra\workspace-*.log`. Rebuild the launcher with `powershell -File launcher\build.ps1`.

## Token settings

Open **Project settings** in the sidebar and select **Token mode**. Each project starts with Balanced. Eco, Balanced, and Maximum target approximately 500, 1,500, and 4,000 additional context tokens, using an estimate of three characters per token. Prompts, skills, priority messages, checkpoints, and tool output can increase usage. Structured sessions skip context they have already received successfully. Workspace refreshes context periodically and when the session changes.

Eco and Balanced can send a simple request like “Change the login button color to blue” directly to one available Frontend agent if you have not explicitly selected the Coordinator. Maximum uses the standard planning workflow. Merging still requires your approval.

You can set optional limits per team goal, per agent per day, or per project per day. Set a limit to 0 for unlimited usage. Tracking begins when the feature is enabled and uses provider-reported usage, including cached input. While a team run is active, other activity in the same project also counts toward the project limit. Workspace checks limits before the next request. Concurrent requests can exceed a limit. Usage tracking requires provider reports and is unavailable for CLI terminals.

## License

Copyright 2026 Haikal Satrio. Licensed under the **Apache License, Version 2.0**. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Bundled third-party components include GitHub CLI (MIT, `github/LICENSE`) and npm packages in `node_modules`.
