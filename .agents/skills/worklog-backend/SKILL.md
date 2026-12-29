---
name: worklog-backend
description: Conventions for the Work Intelligence backend — packages/storage (SQLite services, migrations, transactions, FTS search, performance), apps/server (REST routes, error codes, security), apps/mcp (tool definitions, annotations, Agent contracts), packages/schema (zod input validation), and the project-data rules every new table or column must follow (export/import, permanent deletion, search index). Use whenever writing or reviewing code under packages/ or apps/server or apps/mcp.
---

# Work Intelligence backend

Web code has its own skills (`worklog-ui`, `worklog-web-code-style`); how Agents use the MCP tools is in `work-intelligence`.

## 1. Where code goes

The folder layout is in the source (`ls packages apps`, `ls apps/server/src`). What the source does not say:

- `packages/core` holds domain types and const enums and does no I/O; every external input (REST bodies, MCP args, import bundles) is parsed by a schema in `packages/schema` first.
- New domain logic goes in its own `*-service.ts` (SQL stays in `*-repository.ts`, with no policy decisions). `packages/storage/src/store.ts` is already the largest file, so add only the wiring there; growing it makes every change conflict with every other.
- Route tables live in `apps/server/src/routes/` and `routes/index.ts` collects them; `server.ts` holds only the shared request flow (Host/Origin checks, CORS, SSE, error to status/code mapping).
- Tests live in `tests/<package>/`, never beside `src`.
- Order inside every module and class follows the [`worklog-code-layout`](../worklog-code-layout/SKILL.md) skill §5.
- Types come from the schema or core, not `as` casts.

## 2. Policy and privacy

- Default deny: every read or write that touches a project goes through the policy gate first (`checkProjectRoot` / `checkProjectById`). Untracked, paused, and ignored projects are skipped quietly, and their files, handoffs, and Git are never read.
- MCP never gets destructive powers over user data: no tool deletes projects, backups, or Sessions (void is reversible and already exists). Deletions happen only from the web UI or CLI with explicit confirmation.
- Never log or return content: errors and logs carry codes and counts, not Session text, paths from bundles, or SQLite messages. SSE events stay data-free (`changed`).
- Anything an Agent sends is untrusted input: validate size and shape, and never execute or render it unescaped.
- Paths from import bundles or Agents are never used to read or write files unless the user picked them in this session (the native folder picker) or they pass `project-policy` canonicalization.

## 3. Errors

- Storage throws typed errors with a `code` (for example `ProjectDeletionError`, `ProjectDataTransferError`, `DatabaseInitializationError`); detect SQLite busy with `isDatabaseBusyError`.
- The server maps codes to HTTP status and sends `{ error, code, details }` via `sendError`. Machine-readable codes are listed in `API_ERROR_CODES` (packages/core) and documented in `docs/rest-api.md`; adding one means updating both and the web mapping to Traditional Chinese.
- Unknown errors become a fixed 500 `internal_error` with no internal message. Check `response.headersSent` before writing any error response; after headers, destroy the connection.

## 4. SQLite

- Writes that must be atomic run inside `runImmediateTransaction(db, () => …)`. Re-check preconditions inside the transaction (the row may have changed since the pre-check).
- Schema changes are a new entry at the end of `MIGRATIONS` in `schema-migrations.ts` (never edit a shipped migration). Migrations run in one transaction after an automatic pre-migration backup. Add a test in `tests/storage/schema-migrations.test.ts` that upgrades from the previous version.
- Every new migration N+1 needs the upgrade sample of schema N, so a real shipped database is proven to upgrade: add the releasing commit to `SOURCES` in `scripts/generate-upgrade-fixtures.mjs`, run `node scripts/generate-upgrade-fixtures.mjs` by hand (it needs network), and commit the new `tests/fixtures/upgrade/schema-<N>.sqlite` and `manifest.json`. `tests/storage/upgrade-samples.test.ts` fails until you do. Copy a committed fixture to a temp dir before opening it, because opening in place makes WAL create `-wal`/`-shm` files next to it.
- Existing rows need a sensible value: give new columns a `DEFAULT` and backfill in the migration when the default is wrong for old data.

### Every new table or column is project data unless proven otherwise

`tests/storage/project-data-coverage.test.ts` fails until you decide:

- **New table holding project data** → add it to `PROJECT_DATA_TABLES` (core), `projectDataExportTableColumns` and required/numeric/status rules (schema), `TABLE_ORDER` and unique-field rules in `project-data-transfer.ts`, and delete its rows in `project-deletion-service.ts` inside the deletion transaction (including rows in other projects that point at the deleted one: a project-data row points at it when one of its text columns holds the ID of a project-data row this deletion removes). The project-data tables that keep such rows are a closed list, `KEEPS_ROWS_NAMING_REMOVED_DATA` in `tests/storage/project-data-coverage.test.ts`, each with its reason. Today it has one entry, `report_summary_replacements`. Audit tables are not project data and are outside this rule. Extend `tests/storage/project-deletion.test.ts` and the transfer round-trip test.
- Every table in `PROJECT_DATA_TABLES` also needs INSERT, UPDATE, and DELETE triggers that increment `change_revisions.data_revision` in the migration that introduces it. `search_*` is derived index state and must not get these triggers. A stamped table (`walk_seq`, and `change_seq` where a write precondition needs it) gets its insert and update triggers from `stampedTableSql` in `schema-migrations.ts`, generated from the table's columns and triggers: an update writes stamp columns only or none (a guard refuses a mix), and every AFTER UPDATE trigger on it carries the business-write condition `NEW.<stamp> IS OLD.<stamp>`. A later migration that adds a column to a stamped table or an AFTER UPDATE trigger on it runs the generator again; `tests/storage/stamp-events.test.ts` fails otherwise.
- **New table that is not project data** (index, audit, bookkeeping) → add it to `NOT_PROJECT_DATA` in that test with a reason.
- **New column on an exported table** → add it to `projectDataExportTableColumns`. If older export files will not have it, add a default to `projectDataColumnDefaults` so they stay importable, and test both formats (see the `changed_files_confirmed` test).
- If the data is searchable, mark the document dirty (`search_dirty`) on every write so the index stays in sync, and make sure deletion removes its search rows.

## 5. Performance rules (measured, not guessed)

- Measure on the synthetic 5,000-Session database from `packages/storage/bench/read-paths.bench.mjs`; check SQL with `EXPLAIN QUERY PLAN`.
- **FTS must drive the join.** Join `search_fts` to other tables with `CROSS JOIN` (`FROM search_fts CROSS JOIN search_documents d ON d.walk_seq = search_fts.rowid >> 12`). With a plain `JOIN` and an indexed filter such as `doc_type IN (…)`, SQLite chose the documents as the outer loop and re-ran the full-text scan per chunk: 1,800 ms instead of 5 ms. Confirm the plan starts with `SCAN search_fts VIRTUAL TABLE`.
- **Name the columns of every read of Sessions, Knowledge, and outstanding items; never `*`.** The select list is the columns the mapper uses plus the reader's own key (`sessionColumns("s", ["walk_seq"])`, `knowledgeColumns("k", ["change_seq"])`, `ITEM_ROW_COLUMNS`), so a column a migration adds later (a stamp, a counter) widens no read until a reader asks for it; `tests/storage/read-columns.test.ts` adds a probe column to each table and fails when a read returns it.
- **Read project names apart from the list statement.** Across projects: read the page, then one statement for the names of its projects, driven by their ids (`readProjectNames`). With an answer budget the weight says what it needs: `listByCursor` gives `weigh` the row without its name and a function to ask for it; ask only when the weight holds the name (`work_list_sessions` does, by the user's choice; `work_get_report` does not, and its names are read in one statement before `exact`). One project asked for as tracked: its project read is the tracked check and its name, kept as a constant; one project not asked for as tracked reads nothing before its page. A list that is one answer (`listSessionsForAgent`, `getReportSources`, `listSessionsByCursor`, `listSessions`, `listSessionsPage`) reads its rows and names in one `runReadTransaction`, not by the order of its statements. Do not join `projects` or select the name per row in a list statement (measured: `12R − (11 + 8d)` VM steps more).
- **A Session's lists are one value each.** `listItems` (`outstanding-item-membership.ts`) is the only definition of an outstanding list; `membership` places rows on it and `applyMembership` is the only writer of `position` and `retired_at` outside the migration. `retired_at` never appears in a `WHERE` that filters by status, and the ID of a row added for an item that has none (`missingItemId`) hashes the Session and place only, never the user's words.
- **No per-row queries in loops (N+1).** When a list needs derived data, batch it: group by project, run one query per group, then compute in memory (see `KnowledgeService.withKnowledgeTrustMany`).
- **Do work once, not per pair.** Group with a `Map` in one pass instead of filtering the whole list per bucket (`buildReportTrends`); normalize each path once; compile globs/regexes once (`compileAppliesTo`).
- **Every new read path gets a benchmark case and a p90 limit** in `read-paths.bench.mjs` (`pnpm test:performance`, runs in CI). Limits are loose enough for slow CI machines but must fail an order-of-magnitude regression. Document them in `docs/testing.md`.
- Changes to recall ranking must keep `pnpm test:retrieval-quality` (synthetic hit@5 / MRR gates) passing; add synthetic cases for new behavior, never real user data.

### The event loop is shared

The API runs on one thread and `node:sqlite` is synchronous, so anything slow in a request freezes every other request and the SSE stream.

- **Do not spawn synchronously on a request path**, because the API runs on one thread. `execFileSync` is for code no request reaches (CLI, doctor); before adding or keeping one elsewhere, trace its callers (`git grep -n "execFileSync" -- apps packages`). One `execFileSync` of PowerShell blocked `/api/system/status` and `/api/health` for 6 seconds. Host probes in the API use async `execFile` with a timeout and `windowsHide: true`, a short TTL cache, one query in flight, and no caching of failures. Keep the runner injectable so tests never query the real service manager.
- **Do not parse localized command output.** `schtasks` and `tasklist` output changes with the system language; use a structured form such as `ConvertTo-Json`.
- **Treat long synchronous work as blocking.** Backup (`VACUUM INTO` plus `quick_check`), export, and import preview take seconds. Do not start them on a timer right after the server starts listening, and do not add more of them to the main thread.
- **Keep write transactions short.** `withCompatibleSchema` only compares the schema version; the storage method opens the `IMMEDIATE` transaction itself, before its first read of what it decides on, because nothing outside makes several statements atomic. A projection catch-up (`catchUpForRead`) throws inside a transaction, so the entry of a read or write catches up before it, and read-only work such as reminders and hints after the commit: other processes wait on this lock, and audit writes are dropped while it is held.

### Change notifications wake the UI

The single-row `change_revisions` table holds `database_id`, `data_revision` and `audit_revision`; `getChangeToken()` reads them across SQLite connections. A different database id or data revision (including a lower one after the database file is replaced) sends the data-free `changed` event and invalidates active Web queries. A changed audit revision sends only `agent-reads-changed`, which invalidates only the `queryKeys.agentReads` prefix.

- Agent audit writes must not change `data_revision`, and writes to `search_*` must not send either event.
- Before adding a write on a read path or bookkeeping table, check which revision it changes, and test it across two store connections (read plus audit, finalize, `syncIndex`, rollback).
- `db:restore` must refuse an in-use database, migrate the staging snapshot, assign a fresh database id, and set both revisions above the maximum of the replaced and restored values. `db:maintain`, `db:redact` and `db:restore` run while the API is stopped; online project imports rely on the project-data triggers to send `changed`.

### How to measure

- Compare variants in separate processes on fresh copies of the same synthetic database, rotate their order across at least 3 rounds, and report the median. Running every variant in one process made the first one look several times worse than it really was.
- Note what else the machine is running. Do not change a p90 limit because of a run on a busy machine.
- To find where a path spends its time, wrap `store.db.prepare` in a local probe (never committed) that records time, calls, and rows per SQL text, plus prepare time. Separate SQL, prepare, JS, and `JSON.stringify` before choosing a fix.
- A per-connection setting multiplies by the number of processes: every Agent session has its own MCP process and connection. Report RSS next to latency for anything that trades memory for speed.
- Measure a setting on the synthetic database before adopting it; a setting that helps one path can slow another.
- The database has no planner statistics (docs/architecture.md, "資料庫沒有規劃器統計"): opening a file that has statistics runs `DROP TABLE sqlite_stat1` (the schema cookie changes, so every other open connection reads the schema again before its next statement) then `ANALYZE sqlite_schema` (the opening connection reads it again), and `db:maintain` does not run `ANALYZE`. Never add an `ANALYZE` to product code; the test guard fails any product connection that wrote and closes with statistics. Still give a read one candidate plan (`throughIndex`, `query/single-candidate.ts`): without statistics the planner chooses by fixed default estimates, which change with the SQLite version.

## 6. REST routes

- JSON bodies only for writes (`readJsonBody` requires `application/json`, which keeps cross-site forms out); destructive requests also require a JSON confirmation body.
- Host allowlist and Origin checks apply to every request; do not add routes that bypass `createApiHandler`.
- Add a route to the table of its domain in `apps/server/src/routes/` (`pattern` segments: literal, `:name`, or a final `:name*`), not to `server.ts`. Use `validatedRoute(schema, message, input, run)` for the usual "validate → 400 or call the store" shape. Split a domain's route file when it grows, and keep `server.ts` to the shared request flow.
- Add the new `METHOD /path` to `EXPECTED_ROUTES` in `tests/server/routes.test.ts`; it fails on missing, extra, or duplicate routes. Path parameters arrive un-decoded, as they always have.
- Add server tests for success, validation failure, policy skip, and internal-error masking. `tests/server/rest-docs-parity.test.ts` compares routes with `docs/rest-api.md`.

## 7. MCP tools

- Define tools with `StoreToolDefinition`: a zod `schema` (full validation) plus `inputShape` (advertised), an `invalidMessage`, and one of the annotation constants (`READ_ONLY`, `ADDITIVE_IDEMPOTENT`, `ADDITIVE`, `OVERWRITE_IDEMPOTENT`). Writing tools take an `idempotencyKey` so retries are safe.
- Descriptions say when to use the tool and what it will not do. Attach the governing contract from `contracts.ts` only to the tools that write that data; route natural-language requests in `serverInstructions`.
- Agent-produced content (reports, candidates, pages) follows the request → context → submit pattern and must cite `sourceSessionIds`; the user accepts it in the web UI when it becomes durable knowledge.
- Update `tests/mcp/server.test.ts` (`tests/mcp/docs-parity.test.ts` compares tools with `docs/mcp-tools.md`); remind the user that Agents must reconnect to see new tools.

## 8. Tests

- Fictional fixtures only; never real user data, paths, or the private evaluation questions.
- Use `new WorkIntelligenceStore(":memory:")` for logic, a temp directory for anything touching files or backups, and fake timers when ordering by time matters.
- Cover the boundary cases a batch or index can get wrong (several records with different start times, empty input, the first/last element).
- Comments in source and tests follow `worklog-code-layout` §7: none by default; test names carry the meaning.

## 9. Before opening a PR

CI (`.github/workflows/ci.yml`) runs the full gates on every PR; run locally only the checks that match your change. Update `CHANGELOG.md`, the affected docs and `docs/status.md` when behavior changes. Use pnpm for package commands, because the lockfile is pnpm's.
