---
name: worklog-backend
description: Conventions for the Work Intelligence backend — packages/storage (SQLite services, migrations, transactions, FTS search, performance), apps/server (REST routes, error codes, security), apps/mcp (tool definitions, annotations, Agent contracts), packages/schema (zod input validation), and the project-data rules every new table or column must follow (export/import, permanent deletion, search index). Use whenever writing or reviewing code under packages/ or apps/server or apps/mcp.
---

# Work Intelligence backend

These rules describe how the backend is already written and the mistakes that have already cost time. Follow them for new code and apply them in reviews. Web code has its own skills (`worklog-ui`, `worklog-web-code-style`); how Agents use the MCP tools is in `work-intelligence`.

## 1. Where code goes

```
packages/
  core/            domain types, const enums (PROJECT_DATA_TABLES, API_ERROR_CODES…); no I/O
  schema/          zod schemas for every external input (REST bodies, MCP args, import bundles)
  project-policy/  default-deny gate: which roots are tracked; path canonicalization
  shared/          time zone / calendar helpers, app version
  storage/src/
    store.ts             WorkIntelligenceStore: a thin facade that wires services and delegates
    *-service.ts         one domain each (knowledge, report, report-synthesis, metadata-backfill,
                         session-record, project-deletion, context-recall, project-data-transfer…)
    *-repository.ts      SQL for one table family; no policy decisions
    schema-migrations.ts append-only MIGRATIONS list; LATEST_SCHEMA_VERSION is derived from it
    search-repository.ts FTS5 index + ranking (work_recall / work_search)
apps/server/src/
  server.ts        shared request flow only: Host/Origin checks, CORS, SSE, route dispatch, error → status/code
  http.ts          readJsonBody, sendJson/sendError, query-param helpers
  routes/*.ts      one route table per domain ({ method, pattern, handler }); routes/index.ts lists them
  cli.ts           pnpm db:* commands; doctor.ts is read-only diagnostics
apps/mcp/src/
  server.ts        tool definitions (StoreToolDefinition) and annotations
  contracts.ts     serverInstructions + per-tool contracts attached to writing tools
tests/<package>/   all tests live here, never beside src
```

- New domain logic goes in a service; `store.ts` only constructs services and forwards calls. Do not let `store.ts` grow again.
- Order inside every module and class follows the [`worklog-code-layout`](../worklog-code-layout/SKILL.md) skill §5 (imports → types → constants → private helpers → exported functions → classes → entry point; fields → constructor → public → private methods). Declare `const`/`let` before use; `pnpm lint` enforces it.
- Every external input is parsed with a schema from `packages/schema` before it reaches storage. Types come from the schema or core, not `as` casts.

## 2. Policy and privacy (non-negotiable)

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
- Every new migration N+1 needs the upgrade sample of schema N: add the releasing commit to `SOURCES` in `scripts/generate-upgrade-fixtures.mjs`, run `node scripts/generate-upgrade-fixtures.mjs` (by hand, needs network), and commit the new `tests/fixtures/upgrade/schema-<N>.sqlite` and `manifest.json`. The guard in `tests/storage/upgrade-samples.test.ts` fails while the newest sample is older than `LATEST_SCHEMA_VERSION`. Never open a committed fixture in place (WAL creates `-wal`/`-shm`); copy it to a temp dir first.
- Existing rows need a sensible value: give new columns a `DEFAULT` and backfill in the migration when the default is wrong for old data.

### Every new table or column is project data unless proven otherwise

`tests/storage/project-data-coverage.test.ts` fails until you decide:

- **New table holding project data** → add it to `PROJECT_DATA_TABLES` (core), `projectDataExportTableColumns` and required/numeric/status rules (schema), `TABLE_ORDER` and unique-field rules in `project-data-transfer.ts`, and delete its rows in `project-deletion-service.ts` inside the deletion transaction (including rows in other projects that point at the deleted one: a project-data row points at it when one of its text columns holds the ID of a project-data row this deletion removes). The project-data tables that keep such rows are a closed list, `KEEPS_ROWS_NAMING_REMOVED_DATA` in `tests/storage/project-data-coverage.test.ts`, each with its reason. Today it has one entry, `report_summary_replacements`. Audit tables are not project data and are outside this rule. Extend `tests/storage/project-deletion.test.ts` and the transfer round-trip test.
- Every table in `PROJECT_DATA_TABLES` also needs INSERT, UPDATE, and DELETE triggers that increment `change_revisions.data_revision` in the migration that introduces it. `tests/storage/project-data-coverage.test.ts` checks all three operations for every listed table so a future table cannot silently miss notifications. `search_*` is derived index state and must not get these triggers. A stamped table (`walk_seq`, and `change_seq` where a write precondition needs it) gets its insert and update triggers from `stampedTableSql` in `schema-migrations.ts`, generated from the table's columns and triggers: an update writes stamp columns only or none (a guard refuses a mix), and every AFTER UPDATE trigger on it carries the business-write condition `NEW.<stamp> IS OLD.<stamp>`. A later migration that adds a column to a stamped table or an AFTER UPDATE trigger on it runs the generator again; `tests/storage/stamp-events.test.ts` fails otherwise.
- **New table that is not project data** (index, audit, bookkeeping) → add it to `NOT_PROJECT_DATA` in that test with a reason.
- **New column on an exported table** → add it to `projectDataExportTableColumns`. If older export files will not have it, add a default to `projectDataColumnDefaults` so they stay importable, and test both formats (see the `changed_files_confirmed` test).
- If the data is searchable, mark the document dirty (`search_dirty`) on every write so the index stays in sync, and make sure deletion removes its search rows.

## 5. Performance rules (measured, not guessed)

- **Profile before optimizing.** Use `node --cpu-prof` or `inspector` on the synthetic 5,000-Session database from `packages/storage/bench/read-paths.bench.mjs`; check SQL with `EXPLAIN QUERY PLAN`.
- **FTS must drive the join.** Join `search_fts` to other tables with `CROSS JOIN` (`FROM search_fts CROSS JOIN search_chunks c ON c.id = search_fts.rowid`). With a plain `JOIN` and an indexed filter such as `doc_type IN (…)`, SQLite chose `search_chunks` as the outer loop and re-ran the full-text scan per chunk: 1,800 ms instead of 5 ms. Confirm the plan starts with `SCAN search_fts VIRTUAL TABLE`.
- **Name the columns of every read of Sessions, Knowledge, and outstanding items; never `*`.** The select list is the columns the mapper uses plus the reader's own key (`sessionColumns("s", ["walk_seq"])`, `knowledgeColumns("k", ["change_seq"])`, `ITEM_ROW_COLUMNS`), so a column a migration adds later (a stamp, a counter) widens no read until a reader asks for it; `tests/storage/read-columns.test.ts` adds a probe column to each table and fails when a read returns it.
- **Read project names apart from the list statement.** Across projects: read the page, then one statement for the names of its projects, driven by their ids (`readProjectNames`). With an answer budget the weight says what it needs: `listByCursor` gives `weigh` the row without its name and a function to ask for it; ask only when the weight holds the name (`work_list_sessions` does, by the user's choice; `work_get_report` does not, and its names are read in one statement before `exact`). One project asked for as tracked: its project read is the tracked check and its name, kept as a constant; one project not asked for as tracked reads nothing before its page. A list that is one answer (`listSessionsForAgent`, `getReportSources`, `listSessionsByCursor`, `listSessions`, `listSessionsPage`) reads its rows and names in one `runReadTransaction`, not by the order of its statements. Do not join `projects` or select the name per row in a list statement (measured: `12R − (11 + 8d)` VM steps more).
- **No per-row queries in loops (N+1).** When a list needs derived data, batch it: group by project, run one query per group, then compute in memory (see `KnowledgeService.withKnowledgeTrustMany`).
- **Do work once, not per pair.** Group with a `Map` in one pass instead of filtering the whole list per bucket (`buildReportTrends`); normalize each path once; compile globs/regexes once (`compileAppliesTo`); use binary search on sorted arrays (`firstSessionAfter`).
- **Every new read path gets a benchmark case and a p90 limit** in `read-paths.bench.mjs` (`pnpm test:performance`, runs in CI). Limits are loose enough for slow CI machines but must fail an order-of-magnitude regression. Document them in `docs/testing.md`.
- Changes to recall ranking must keep `pnpm test:retrieval-quality` (synthetic hit@5 / MRR gates) passing; add synthetic cases for new behavior, never real user data.

### The event loop is shared

The API runs on one thread and `node:sqlite` is synchronous, so anything slow in a request freezes every other request and the SSE stream.

- **Never spawn synchronously on a request path.** `execFileSync` is for the CLI and doctor only. One `execFileSync` of PowerShell blocked `/api/system/status` and `/api/health` for 6 seconds. Host probes in the API use async `execFile` with a timeout and `windowsHide: true`, a short TTL cache, one query in flight, and no caching of failures. Keep the runner injectable so tests never query the real service manager.
- **Do not parse localized command output.** `schtasks` and `tasklist` output changes with the system language; use a structured form such as `ConvertTo-Json`.
- **Treat long synchronous work as blocking.** Backup (`VACUUM INTO` plus `quick_check`), export, and import preview take seconds. Do not start them on a timer right after the server starts listening, and do not add more of them to the main thread.
- **Keep write transactions short.** MCP writes run inside `withCompatibleSchema`, which holds the `IMMEDIATE` lock for the whole operation. Read-only work such as reminders and hints belongs after the commit: other processes wait on this lock, and audit writes are dropped while it is held.

### Change notifications wake the UI

Schema 31 stores `database_id`, `data_revision`, and `audit_revision` in the single-row `change_revisions` table. `getChangeToken()` reads those counters, which are visible across SQLite connections. Any different database id or data revision (including a lower revision after a database file is replaced) sends the data-free `changed` event and invalidates active Web queries. A changed audit revision sends only the data-free `agent-reads-changed` event; Web invalidates only the `queryKeys.agentReads` prefix. Both events may be sent when both counters change. Agent audit writes must not change `data_revision`, and writes to `search_*` must not send either event.

Before adding a write on a read path or bookkeeping table, check which revision it changes. Test the behavior across two store connections, including read plus audit, finalize, `syncIndex`, and rollback. `db:restore` must refuse an in-use database, migrate the staging snapshot, assign a fresh database id, and set both revisions above the maximum of the replaced and restored values. `db:maintain`, `db:redact`, and `db:restore` run while the API is stopped; on API recovery, the Web invalidates active queries. Online project imports rely on project-data triggers to send `changed`.

### How to measure

- Compare variants in separate processes on fresh copies of the same synthetic database, rotate their order across at least 3 rounds, and report the median. Running every variant in one process made the first one look several times worse than it really was.
- Note what else the machine is running. Do not change a p90 limit because of a run on a busy machine.
- To find where a path spends its time, wrap `store.db.prepare` in a local probe (never committed) that records time, calls, and rows per SQL text, plus prepare time. Separate SQL, prepare, JS, and `JSON.stringify` before choosing a fix.
- A per-connection setting multiplies by the number of processes: every Agent session has its own MCP process and connection. Report RSS next to latency for anything that trades memory for speed.
- Measure settings before adopting them. On the synthetic database, `cache_size` helped most paths 2–6x, a statement cache would save about 5%, and `NODE_COMPILE_CACHE` showed no gain.
- The database has no planner statistics (docs/architecture.md, "資料庫沒有規劃器統計"): opening a file that has statistics runs `DROP TABLE sqlite_stat1` (the schema cookie changes, so every other open connection reads the schema again before its next statement) then `ANALYZE sqlite_schema` (the opening connection reads it again), and `db:maintain` does not run `ANALYZE`. Never add an `ANALYZE` to product code; the test guard fails any product connection that wrote and closes with statistics. Still give a read one candidate plan (`throughIndex`, `query/single-candidate.ts`): without statistics the planner chooses by fixed default estimates, which change with the SQLite version.

## 6. REST routes

- JSON bodies only for writes (`readJsonBody` requires `application/json`, which keeps cross-site forms out); destructive requests also require a JSON confirmation body.
- Host allowlist and Origin checks apply to every request; do not add routes that bypass `createApiHandler`.
- Add a route to the table of its domain in `apps/server/src/routes/` (`pattern` segments: literal, `:name`, or a final `:name*`), not to `server.ts`. Use `validatedRoute(schema, message, input, run)` for the usual "validate → 400 or call the store" shape. Keep each route file under 300 lines and `server.ts` under 400; split a domain when it grows.
- Add the new `METHOD /path` to `EXPECTED_ROUTES` in `tests/server/routes.test.ts`; it fails on missing, extra, or duplicate routes. Path parameters arrive un-decoded, as they always have.
- Document every route, body, and error code in `docs/rest-api.md`, and add server tests for success, validation failure, policy skip, and internal-error masking.

## 7. MCP tools

- Define tools with `StoreToolDefinition`: a zod `schema` (full validation) plus `inputShape` (advertised), an `invalidMessage`, and one of the annotation constants (`READ_ONLY`, `ADDITIVE_IDEMPOTENT`, `ADDITIVE`, `OVERWRITE_IDEMPOTENT`). Writing tools take an `idempotencyKey` so retries are safe.
- Descriptions say when to use the tool and what it will not do. Attach the governing contract from `contracts.ts` only to the tools that write that data; route natural-language requests in `serverInstructions`.
- Agent-produced content (reports, candidates, pages) follows the request → context → submit pattern and must cite `sourceSessionIds`; the user accepts it in the web UI when it becomes durable knowledge.
- Update `docs/mcp-tools.md` and `tests/mcp/server.test.ts`; remind the user that Agents must reconnect to see new tools.

## 8. Tests

- Fictional fixtures only; never real user data, paths, or the private evaluation questions.
- Use `new WorkIntelligenceStore(":memory:")` for logic, a temp directory for anything touching files or backups, and fake timers when ordering by time matters.
- Cover the boundary cases a batch or index can get wrong (several records with different start times, empty input, the first/last element).
- Comments in source and tests follow `worklog-code-layout` §8: none by default; test names carry the meaning.

## 9. Before opening a PR

Run, in order, and report each result: `pnpm build`, `pnpm test`, `pnpm typecheck`, `pnpm test:coverage`, `pnpm test:performance`, `pnpm test:retrieval-quality`, `pnpm test:e2e`. Use pnpm, never npm/npx. Update `CHANGELOG.md`, the affected docs, and `docs/status.md`.
