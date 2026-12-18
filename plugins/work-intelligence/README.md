# Work Intelligence plugin

Work Intelligence keeps a local, searchable record of the work your coding agent does: what changed, how it was verified, what is still open, and reports built from those records. This plugin connects Claude Code (and Codex) to it. Nothing leaves your computer: the records live in a SQLite database on your machine, and the plugin makes no network requests.

## What it adds

- **MCP server `work-intelligence`**: four tools (`work_read`, `work_write_idempotent`, `work_write_additive`, `work_write_overwrite`) for project status, task context, recall of past work, saving a finished session, and reports. Only projects you mark as tracked in the Work Intelligence Web UI are recorded.
- **Skill `work-intelligence`**: tells the agent when and how to use those tools.
- **Skill `dashboard`**: opens the Work Intelligence Web UI. It runs your checkout's `scripts/dashboard.mjs`, which starts the local server (`scripts/start.mjs`, listening on `127.0.0.1` only) in the background when it is not running and prints `http://127.0.0.1:3210`; with `--open` it also opens your default browser. In Claude Code: `/work-intelligence:dashboard`.
- **Save-reminder hooks**: `PreToolUse` (pauses a save without `startedAt` once per segment and gives the observed start, and also asks for per-file statuses when the save lists changed files without them; Codex also states the start at the first prompt), `Stop`, `PreCompact` and `SessionStart` (`compact`) hooks in Claude Code, and `PostToolUse`, `PreToolUse`, `Stop`, `UserPromptSubmit` and `SessionStart` (`compact`) hooks in Codex (`hooks/codex-hooks.json`; trust them under `/hooks`). After the agent edits files in a tracked project and has not saved a record since, it reminds the agent once. The Claude Code reminder counts only successful `Edit`, `Write`, `MultiEdit` and `NotebookEdit` calls, so file changes made through shell commands (`Bash`) are not seen by it. When a long conversation is compacted, Claude Code's `PreCompact` hook asks the summary to keep the unsaved state, the segment's start time and the changed files (paths relative to the project, never contents), and the `SessionStart` (`compact`) hook in both agents adds the unsaved reminder and start time back to the context; neither blocks compaction. To decide, it reads the current session's transcript file (the path the agent passes to the hook) and the tracked-project list from the database, read-only. It writes an empty marker file under the system temp directory so it reminds only once, and never blocks the agent if it cannot tell.

## Requirements

- Node.js 24.24.0 or later on the 24 line, or 26.15.1 and later (`node:sqlite` with FTS5 and the December 2026 security fixes; 22, 23 and 25 are not supported). The server and hooks refuse to run on an older Node.js and say why.
- A local checkout of [WorkLog.Ai](https://github.com/Ponpon55837/WorkLog.Ai), built once:

```bash
git clone https://github.com/Ponpon55837/WorkLog.Ai
cd WorkLog.Ai
pnpm install && pnpm build && pnpm plugin:link
```

## What it runs and reads

The plugin contains no copy of Work Intelligence. Its MCP server and hooks start `scripts/launch.mjs`, which finds your checkout and runs that checkout's built `apps/mcp/dist/index.js` (MCP server), `apps/mcp/dist/finalize-reminder.js` (Claude Code hook) or `apps/mcp/dist/codex-finalize-reminder.js` (Codex hooks) with the same Node.js. It looks for the checkout in this order:

1. the `WORK_INTELLIGENCE_HOME` environment variable;
2. a checkout that contains the plugin folder;
3. `~/.work-intelligence/plugin-link.json`, written by `pnpm plugin:link`.

It uses the first one that is built. The database is the checkout's `data/work-intelligence.sqlite`, or `WORK_INTELLIGENCE_DB` when set. A release build (`pnpm build:plugin`) also carries a bundled server in `server/`, used only when no built checkout is found; it then opens the linked checkout's database, or `~/.work-intelligence/data/work-intelligence.sqlite` when nothing is linked.

## Troubleshooting

Run `pnpm check` in the checkout. It reports whether the plugin is enabled and warns if a manual MCP registration duplicates it. More help: [docs/plugins.md](https://github.com/Ponpon55837/WorkLog.Ai/blob/main/docs/plugins.md).

## License

MIT
