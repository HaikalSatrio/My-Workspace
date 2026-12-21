# Workspace

Workspace is a Windows desktop application for running multiple coding agents on one codebase as a coordinated team — with a Coordinator that plans the work, isolated git worktrees per agent, shared memory, and human approval before anything is merged.

**Version 1.0.0** · **Apache-2.0** · [Changelog](CHANGELOG.md)

## Why Workspace

A single coding agent is limited to one conversation and one working tree. When several agents work on the same task, they overwrite each other's changes, lose shared context, and leave you without a clear view of who is doing what.

Workspace solves that:

- **Parallel execution** — independent tasks run simultaneously across different agents, models, and accounts.
- **Isolation by default** — every agent works in its own git worktree and branch. Your project files change only when you merge.
- **Active coordination** — a Coordinator splits a goal into tasks, delegates them, answers agent questions (`ASK:`), retries failures, and reports progress.
- **Shared context** — all agents read and write the same `MEMORY.md` on every turn.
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
4. Each agent works in its own worktree and branch (`workspace/<name>-xxxx`), sharing notes through `MEMORY.md`.
5. Review changes per agent with **View changes**, then **Merge** or **Merge all into project**. A merge is aborted if it would conflict; your working tree must be clean of tracked changes.

### Coordinator

- Writes a task-specific prompt and can assign a worker by name or role.
- Delegates directly from chat using `<delegate agent="NAME">prompt</delegate>` (or `DELEGATE NAME: ...`). The prompt is sent to that agent's card, logged, and removed from the visible reply.
- Receives agent questions written as `ASK: ...` and answers or reassigns work.
- Can message agents, add/retry/stop/cancel tasks, record notes, and publish a report.
- Supervises after planning, on questions or failures, on new user direction, when the board stalls, and periodically (`superviseEvery`, default 45000 ms; `maxSuperviseRounds` default 24; `maxStalledRounds` default 1).

### Agents and terminals

- **Structured agents** run on Codex (`codex app-server`) or ACP harnesses (OpenCode, Gemini CLI, Qwen Code, Claude Code ACP).
- **CLI cards** run the real CLI in a PTY — Codex, Claude Code, OpenCode, PowerShell, CMD, WSL, or a custom command. Type directly in the card; board tasks are pasted into CLI cards and complete when the agent writes `DONE <key>: ...` to shared memory or you click **Mark done**.
- The canvas supports drag, resize, snapping (hold Alt to disable), maximize, and 1–4 column tiling. Layout is saved per project.
- Terminal cards require `@lydell/node-pty` and `@xterm/xterm` (included in `node_modules`; run `npm install` if the folder was copied without it).

### Shared memory and hooks

`MEMORY.md` lives in `%LOCALAPPDATA%\Astra\memory\<project-hash>\MEMORY.md` and is shown/edited in the **Memory** tab. The storage layer can be replaced without changing the file format or CLI protocol:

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

`npm test` runs 32 offline tests (`node --test tests/*.test.mjs`) using temporary Git repositories and fake Codex/ACP/PTY agents. No real models are called and nothing is published to GitHub.

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — module layout and data flow
- [docs/ORCHESTRATOR.md](docs/ORCHESTRATOR.md) — coordinator, delegation, schemas, supervision, memory adapter
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) — development, testing, launcher build, release process
- [NOTICE](NOTICE) — third-party attributions

Errors from the desktop launcher are logged to `%LOCALAPPDATA%\Astra\workspace-*.log`. Rebuild the launcher with `powershell -File launcher\build.ps1`.

## License

Copyright 2026 Haikal Satrio. Licensed under the **Apache License, Version 2.0** — see [LICENSE](LICENSE) and [NOTICE](NOTICE). Bundled third-party components include GitHub CLI (MIT, `github/LICENSE`) and npm packages in `node_modules`.
