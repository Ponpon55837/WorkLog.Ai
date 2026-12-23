# Backend redesign 1.8.0 — Phase 2 plan: change queue and relation projections

> **優先順序（12-22）**：ruling-p2-rebuild.md（冷重建）＞ advice-p2-design-v2-disposition.md ＞ ruling-p2-design-v2.md（U1–U4）＞ advice-p2-design-v2.md ＞ 本檔。與前面任一份不同的段落一律以前面的為準。有 Session 因超過上限未納入時，不能證明不影響答案就不得回報 `complete`。

Status: draft, written while Phase 1 is in progress. It is ready to start when Phase 1 closes; section 9 lists what must be re-checked against the Phase 1 end state first.

Inputs: issue #659 (Phase 2 section, target architecture, migration strategy), `phase-0-1-plan.md` (branch rules §1, compatibility §2, review checklist §8), `effectiveness-gate.md` (E1–E4), `phase-2-5-audit-additions.md` (rules G1–G7, items A2.1–A2.12), the Phase 0/1 review results.

Issues this phase closes: #658, #637, #592, #572 (paths), #616, #571, #567 (references), #527, #638, #582 (search fields). Each needs an E4 reproduction that fails on the base build by assertion **before** its conversion is written.

Not in this phase: `knowledge_applies`, `knowledge_trust`, `attention_items`, `page_freshness`, per-project counters (Phase 3); record versions and `idempotency_keys` (Phase 4); moving files or dropping legacy tables (Phase 5).

---

## 1. What Phase 2 delivers, in one page

```
fact tables (unchanged, exported)
   │  one trigger per table and operation: bumps data_revision, writes the row's local stamps
   │  (walk_seq, change_seq) AND upserts record_changes
   ▼
record_changes (entity_type, entity_id) → revision, op          one row per entity
   │  projector: per-projection checkpoint in projection_state
   ▼
session_paths   record_refs   session_adjacency   path_stats   search_* (existing tables, new driver)
   ▲
readers: file history, hotspots, graph edges and path search, related work,
         Session links (links page, timeline, context supplements),
         void impact preview, related outstanding items, search
```

Three things are new and everything else follows from them:

1. **A change queue written by triggers**, so no write path (import, `db:redact`, a future service) can change a fact row without the projector hearing of it.
2. **A projector framework with one rule** (3.4): for an affected entity, read the current facts, compute the rows that should exist, find the rows that do exist **by the entity's key stored in them**, and write the difference. The queue says only *which* entities to re-check; it never says *what* changed. Incremental maintenance and a full rebuild therefore run the same code, which is what makes "incremental = rebuild" provable.
3. **Readers that read projections with a completeness marker**: `complete` when the projection is caught up, `pending` when it is not, never a silent old value.

Budget for the whole phase (E1, CI runner):

| Measure | Limit |
| --- | --- |
| `finalizeSession` transaction p90 at L | ≤ 50 ms and ≤ 1.25 × the Phase 1 end value (triggers add one upsert per touched entity) |
| Post-commit catch-up for one Session (200 files) p90 at L | ≤ 30 ms, reported as its own number |
| Full rebuild of all Phase 2 projections at L | ≤ 60 s, never on a request path |
| Upgrade migration (schema step) at L | ≤ 2 s; it creates empty tables only |
| File size at L | reported; `session_paths` + `record_refs` + `path_stats` expected to add ≤ 20 % (the legacy posting tables are dropped only in Phase 5, so the sum is temporarily larger — say so in the report) |
| Known violations removed | every Phase 2 entry in `scale-known-violations.json` (`fileHistory` ×2, `hotspots` ×2, graph growth ×3, path search growth and rows at L, `sessions.list (query)` if P2-8 runs); every `removedIn: 2` window (`graph.pathSearch.scan`, `graph.pathDerived`, `context.supplementLinks`, `graph.sessionsPerProject`, and those listed in P2-6 and P2-7) |

---

## 2. Decisions (D2-1 to D2-8 accepted by the lead as recommended)

Also decided: the Web **shows** `pending` (an incomplete projection is never shown as complete); the legacy read path is used only while a projection is `building`. The idempotency scope bug is issue #660 and is fixed on the branch in Phase 1 (`main` stays frozen); its long-term part stays in Phase 4 (A4.4). A4.6 (deletion tombstones) goes to the user before Phase 4.

| # | Decision | Recommendation | Why |
| --- | --- | --- | --- |
| D2-1 | Who writes `record_changes.revision` | **One merged trigger** per table and operation replaces `trg_data_revision_*` and Phase 1's `trg_stamp_*`: it increments `data_revision`, writes the row's local stamps where the table has them (`walk_seq`, `change_seq`), and then upserts `record_changes`, all with the same new value | With two separate triggers SQLite does not promise their order, so a change could be stamped with a revision the projector has already passed and be lost |
| D2-2 | Behaviour while a projection is `building` (first upgrade, rebuild, version bump) | Readers use the **legacy read path** until the projection is `ready`; after that, lag is reported as `pending` and the legacy path is not used | A 2 GiB database must stay usable in the minutes after an upgrade. The legacy paths stay in the tree until Phase 5 anyway (shadow period) |
| D2-3 | Who makes a projection catch up (revised 2026-12-03 after the r5 red-team review) | **One progress owner per process, driven by the durable queue** (3.4 "Progress"): a sweep that runs after every commit of this process, at start-up, and on a timer while this process cannot know that the queue is empty. API and MCP processes both run it. A read never makes progress on its own account; it reports what it sees. Import/restore: in the child process before it exits. CLI: `db:maintain` and `projections rebuild`. Where the sweep runs inside the process (request thread in slices, or a worker thread with its own connection) is decided by measurement in P2-10 | `record_changes` is already a durable queue, so a lost wake-up loses nothing; what was missing is someone who looks at it when no read arrives and when the writer process has gone. `node:sqlite` is synchronous: a wait for the write lock on the request thread blocks every request of that process, so progress must never wait there |
| D2-4 | Hotspots over all time | A small `path_stats` projection (one row per project and path, counters maintained by delta) | Without it "all time" stays a full aggregation over up to 2,000,000 rows and the growth gate cannot pass |
| D2-5 | Hotspots over a date range | Range aggregation over `session_paths` in SQL through a `(project_id, completed_at)` index; **no** per-day table in this phase | Cost follows the activity inside the range, not the history. G1 forbids a stored per-day value without a zone key. Measure "one year at L"; only if it exceeds 300 ms p90 add UTC-day buckets plus raw rows for the two edge days (exact under any offset) as a follow-up task |
| D2-6 | Path identity and `path_key` | Two pure functions in core, no `process.platform`. `pathExact(stored)`, in this order (2026-12-22, idempotent): separator to `/`, collapse runs of `/`, drop every leading `./`, drop trailing `/`; no case fold, no NFC, no `..` resolution, no line-suffix stripping (a stored path is a file name, not a reference). `pathKey(exact)` = NFC(lower(NFC(exact))) (`toLowerCase()`, not locale-aware; 2026-12-22: without the second NFC, `J`+U+030C is a counterexample to idempotence). The row identity is `path_exact`; `path_key` is a function of that row alone. No SQL compares paths with `lower()` or `NOCASE` (SQLite folds ASCII only) | A2.3, #592. Measured on today's functions: `src/İ.ts` makes `projectRelativePath` return `undefined`; NFC and NFD give two keys; `notes/2026:12` is stored under the key `notes/2026`. Each difference from today's `search_paths.path` values is a ledger class, counted exactly on W |
| D2-7 | Read audit rows written by reads (`agent_read_audit`) | Unchanged in Phase 2, but listed as the one remaining "read that writes" with its own busy behaviour documented; decide in Phase 3 whether it becomes zero-wait best effort | Out of the projector's scope; hiding it would contradict N2 |
| D2-8 | Dropping `search_dirty`, `related_work_dirty`, `related_work_paths` | Triggers on them are removed in Phase 2 (they would be dead writes); the **tables** stay until Phase 5 | Branch rule: no destructive schema step before the shadow period ends; `DATABASE_SCHEMA` re-creates base objects on every open |
| D2-9 | Schema version numbering | One floating branch migration for Phase 2, renumbered on each merge of `main`; all branch migrations squashed at the final merge (A5.1) | Already agreed |
| D2-10 | Where "this link leads to a valid Session" is decided (lead, 2026-12-03) | A **`session_adjacency` projection** (section 3.10) that holds only valid neighbours. It is a stated exception to the read-time rule of 3.5 and 3.8; the one unbounded case (a project changes status) is re-applied in projector batches while readers report `pending` | Phase 1 registered three things as removed in Phase 2 on the strength of it: the links page's `work_budget` pages, the `context.supplementLinks` window, and null candidates in path search. With validity decided by a join at read time those meters can never go away |
| D2-11 | `knowledge.change_seq` (lead, 2026-12-03; extended after r5) | Stays a **row stamp** written by the merged trigger. It does **not** move into `record_changes`. It is the **local write precondition** ("nothing wrote this row in this database since I read it"), together with the database identity, and Phase 4's portable record version does **not** replace it: the two have different jobs (audit additions, A4.8) | `record_changes.revision` is per entity and moves when a child row changes (a feedback or audit row). As a reversal token it would report `knowledge_changed` for a new feedback row |
| D2-12 | Value of the path-search budget `maxEdges` (lead, 2026-12-03) | Derived at the **P2-6e acceptance**, not at C4. C4 records the baseline with the provisional value (1,000) | P2-6e changes the cost model (the file scan goes; null candidates go). A sweep before it measures the wrong thing |
| D2-13 | Project-root prefix of stored paths (lead, 2026-12-08, advice-ext-p20 open question 1) | The projection does not strip it: `path_exact` is a function of the Session's own row only, so moving a project root is not a project-wide walk. A stored absolute path is matched at query time. P2-4 first counts how many stored paths on W and on the real copy are absolute (aggregate only); if the count is not small, this decision is reopened there with that number | First principles: a row is a function of its own facts (3.2) |
| D2-14 | A line suffix in a query path (lead, 2026-12-08, open question 2) | Stored paths keep `:12`-style endings. A query path is looked up as given first; only when that key has no rows and the suffix-stripped key differs is the stripped key used. The response states the path actually used, and the cursor binds it. Changes today's behaviour for a real file named like `notes/2026:12` (collided, now separate): stated in the release notes | Measured: `normalizePath` stores `notes/2026:12` under `notes/2026` |
| D2-15 | What holds back `applied_through` and reclaim (decided 2026-12-08, external item 2) | Every stored `projection_state` row that is not `disabled`, by its stored position (3.2). The set is read from the table, never from the registry of the running build. A higher stored version and a row this build does not know are the same case | `applied_through` is one stored value read by the triggers of every build; a stored value must be a function of stored state. Measured on a toy: a bound taken from the running build's registry reclaimed the row and left 2 rows of a deleted entity in a projection that then reported current; from the stored rows, 0 |
| D2-16 | Permanent deletion beside a newer build (Codex review 2026-12-08, Q2; revised the same day) | Not a failure. Rows of every projection this build registers go in the same transaction (any state, any version). For a higher stored version, and for a stored row this build does not know, the `delete` the trigger recorded stays in the queue until that row's own position has passed it (D2-15), so the newer build clears what is left before it reports the projection current. A projection **table** this build does not know is not a case: projection, queue and walk tables and the change triggers are created only by a numbered migration, and the gate then refuses this build's writes altogether (measured: `DATABASE_SCHEMA_CHANGED` on write, `DATABASE_SCHEMA_VERSION_TOO_NEW` on open). Both halves are pinned (P2-3 R1, R2, R5) | No new mechanism. The gate compares only the highest migration version (measured: a table and a state row added without a migration row do not stop an older build's write), so the queue rule must hold without the gate; the gate is what keeps deleted text from waiting in a table nobody here can clear |

---

## 3. Contracts

### 3.1 Table descriptor (G6, A2.11) — `packages/core/src/table-descriptors.ts` (new)

```ts
export type ColumnRole = "id" | "project" | "parent" | "text" | "json" | "instant" | "plain" | "stamp";

/** A local value copied from `data_revision` by the table's trigger. Never exported, never imported. */
export type StampKind =
  | "insert"   // walk_seq: written once when the row arrives in this database
  | "write";   // change_seq: written on insert and on every later write of the row

export interface ColumnDescriptor {
  readonly name: string;
  readonly role: ColumnRole;
  /** Exported in project data. `false` = local only. */
  readonly exported: boolean;
  /** Value used when an older export file lacks the column. */
  readonly importDefault?: string | number | null;
  /** Column the streaming import planner reads without loading the row. */
  readonly planner?: boolean;
  /** Passed through secret redaction and rewritten by `db:redact`. */
  readonly redacted?: boolean;
  /** Required when `role` is "stamp"; the trigger generator writes the column. */
  readonly stamp?: StampKind;
}

export interface ChangeEntity {
  /** Entity whose projections must be re-derived when a row of this table changes. */
  readonly type: "session" | "knowledge" | "knowledge_page" | "report" | "candidate" | "outstanding_item" | "project";
  /** Column of this table that holds that entity's id. */
  readonly idColumn: string;
  readonly projectColumn?: string;
  /** A delete of this row is a delete of the entity (true for the entity's own table only). */
  readonly owns: boolean;
}

export interface TableDescriptor {
  readonly name: string;
  readonly kind: "project-data" | "local" | "projection" | "queue";
  readonly columns: readonly ColumnDescriptor[];
  /** Parent whose permanent deletion removes this row. */
  readonly deletionParent?: { readonly table: string; readonly column: string };
  /** Zero, one or two entities touched by a change of a row. */
  readonly changes: readonly ChangeEntity[];
  /** Projections that read this table. */
  readonly projectedBy: readonly string[];
}

export const TABLE_DESCRIPTORS: readonly TableDescriptor[];
```

Phase 2 rule: the descriptor is the **source** for the new things (triggers, projection ownership, redaction and deletion of projection tables) and is **asserted equal** to the existing hand-kept lists (`PROJECT_DATA_TABLES`, `NOT_PROJECT_DATA`, export columns, `projectDataColumnDefaults`, planner columns, redaction lists, deletion order). The hand lists are not removed until Phase 4/5, so this phase adds no conflict surface with `main`. When a merge of `main` adds a column, the equality test fails with one message that names the table and column.

Local stamp columns (added after Phase 1): `walk_seq` on every table Phase 1 step K stamped, and `knowledge.change_seq`, are `role: "stamp"`, `exported: false`. Rules, each with a descriptor-driven test: a stamp column is absent from the export and ignored on import; a table rebuild copies it; only the generated trigger writes it. `sessions.receipt_revision` and `knowledge_pages.reviewed_through_revision` are the same kind of value but are still written by service code; they are listed in the descriptor as local `plain` columns in this phase and `receipt_revision` becomes a stamp in Phase 3 (A3.2).

### 3.2 Change queue

```sql
CREATE TABLE record_changes (
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  project_id  TEXT,
  revision    INTEGER NOT NULL,           -- the latest change
  first_revision INTEGER NOT NULL,        -- the oldest change no projection has applied yet (r6)
  op          TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
  PRIMARY KEY (entity_type, entity_id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX idx_record_changes_revision ON record_changes(revision, entity_type, entity_id);
```

Trigger shape, generated from the descriptor (one per table and operation, replacing `trg_data_revision_<table>_<op>` and, on stamped tables, Phase 1's `trg_stamp_<table>_<op>`). This is the shape for a table without stamps:

```sql
CREATE TRIGGER trg_change_<table>_<op> AFTER <OP> ON <table> BEGIN
  UPDATE change_revisions SET data_revision = data_revision + 1 WHERE singleton = 1;
  INSERT INTO record_changes (entity_type, entity_id, project_id, revision, op)
  VALUES ('<type>', <NEW|OLD>.<idColumn>, <NEW|OLD>.<projectColumn>,
          (SELECT data_revision FROM change_revisions WHERE singleton = 1), '<upsert|delete>')
  ON CONFLICT (entity_type, entity_id) DO UPDATE SET
    revision = excluded.revision, op = excluded.op,
    project_id = COALESCE(excluded.project_id, record_changes.project_id);
END;
```

A table with local stamps (3.1) gets the stamp write between the two statements, and its update trigger keeps Phase 1's guard:

```sql
CREATE TRIGGER trg_change_<table>_insert AFTER INSERT ON <table> BEGIN
  UPDATE change_revisions SET data_revision = data_revision + 1 WHERE singleton = 1;
  UPDATE <table> SET walk_seq = (SELECT data_revision FROM change_revisions WHERE singleton = 1)
                     -- and ", change_seq = <the same value>" when the table has a "write" stamp
  WHERE rowid = NEW.rowid;
  INSERT INTO record_changes ... ;                 -- as above
END;
CREATE TRIGGER trg_change_<table>_update AFTER UPDATE ON <table>
  WHEN NEW.walk_seq IS OLD.walk_seq  -- and "AND NEW.change_seq IS OLD.change_seq": no stamp column changed
BEGIN
  UPDATE change_revisions SET data_revision = data_revision + 1 WHERE singleton = 1;
  -- "write" stamp, when the table has one, exactly as Phase 1's generator writes it
  INSERT INTO record_changes ... ;                 -- as above
END;
```

- The stamp write is an `UPDATE` of the same table, so it fires the table's update triggers. The guard is the **event** predicate decided in Phase 1 step K after the r4 review: "no stamp column changed in this update". It is derived by the generator from the table's stamp columns and is the same text on every `AFTER UPDATE` trigger of a stamped table (this one, search, related work). It replaces the earlier state test `OLD.walk_seq IS NOT NULL`, which also skipped a business update of a row whose stamp was still null. Without the guard every insert bumps the counter twice and is queued twice.
- The other half of that decision stays as Phase 1 left it: one generated `BEFORE UPDATE OF <stamp columns>` guard per table aborts an update that changes a stamp column together with any other column, so an update is either a stamp event or a business event, never both.
- The two `BEFORE` guards of Phase 1 (`trg_walk_seq_<table>_given`, `trg_walk_seq_<table>_fixed`) stay as they are; they write nothing.
- The generator is the one Phase 1 step K left (`stampSql`); Phase 2 extends it with the `record_changes` upsert. There must not be two generators.
- `change_seq` is written here and nowhere else, and is **not** read from `record_changes` (D2-11).

Rules:

- `first_revision` keeps the wait of an entity that changes again before it was applied. The trigger sets it to the new revision on insert, and on a conflict only when the row's old `revision` is at or below `change_revisions.applied_through` (the lowest checkpoint of the projections that hold reclaim back — the same set as "Reclaim" below: `ready` by checkpoint, `building` by build start, `disabled` not counted — which the projector writes in the batch that moves it; the trigger already reads that row). Otherwise it is kept. So "how long has the oldest change waited" is `MIN(first_revision)` over unapplied rows, and a newer revision of the same entity cannot hide it. Batches still read in `revision` order (the checkpoint rule needs that); `first_revision` is for measurement and for the acceptance of P2-10.
- `op = 'delete'` only when the row is the entity's own row (`owns`) and the operation is `DELETE`. A change of a child row (an event, a decision, a link, a feedback row) is an `upsert` of its parent entity.
- An `UPDATE` that moves a child to another parent, or a row to another project, records **both** the old and the new entity (two `INSERT`s in the update trigger, guarded by `WHEN OLD.x IS NOT NEW.x`).
- A table with two entities (`session_links`: both Sessions; `knowledge_feedback`: the Knowledge and the Session) records both.
- Rows written by one trigger firing share one revision (two-entity tables, a re-parenting update). A **revision group** is the set of queue rows with the same `revision`; its size is bounded by the descriptor (the most entities one firing records). A checkpoint never stands inside a group (3.4, advance invariant).
- `data_revision` keeps its meaning and its per-row increment, so every cache keyed on it behaves as before.
- Rows with `op = 'delete'` are removed by the projector once the reclaim bound ("Reclaim" below) has passed their revision. The table therefore holds one row per live entity plus recent deletions.
- The queue stores IDs only, never content (#659 "not event sourcing").

Things to prove in tests, because they are easy to assume wrongly: triggers fire for rows removed by `ON DELETE CASCADE`; they fire inside the import transaction and inside `db:redact`; `INSERT OR REPLACE` and `ON CONFLICT DO UPDATE` each leave the right `op`; a multi-row statement gives every row its own revision; on a stamped table one insert moves the counter by exactly one and leaves exactly one queue row whose `revision` equals the row's `walk_seq`; the stamp invariants of Phase 1 (`walk_seq` unique, never null after the statement, never changed, `data_revision ≥ MAX(walk_seq)`) hold after the migration that swaps the triggers.

**Reclaim (P2-0 review, item 5a).** A row of a deleted entity is removed, in batches inside the same transaction that moves a checkpoint, once its revision is at or below the **reclaim bound**. The bound is a function of the stored `projection_state` rows and of nothing else: `COALESCE(MIN(position), data_revision)` over every row whose state is not `disabled`, where the position of a `ready` row is `last_revision` and of a `building` row is `COALESCE(build_from, last_revision)`. With no such row every change has been applied by all (zero) consumers, so the bound is `data_revision`. It is one query over the table. It never consults the projections this build registers: a row this build does not know, and a row whose stored version is higher than this build's, hold the bound like any other. `change_revisions.applied_through` is this same value. A build that removes or renames a projection deletes its `projection_state` row and its tables in a numbered migration; without that the row holds the bound for ever, as a disabled row once did. `doctor` names the row that holds the bound and says when this build cannot run it. A disabled projection does not hold the bound. It returns only through `resetProjections` (its tables are cleared) followed by a full build from current facts plus the changes after the build start; a build over the rows it had would keep the rows of entities deleted while it was away (decided 2026-12-08, external item 2, D2-15). Measured: create-then-delete of 10,000 ids left 0 fact rows and 10,000 queue rows; with the bound taken over all projections one disabled projection stopped reclaim forever. Acceptance: fast and slow projections, writes and deletes during a build, restart after a kill, a disabled projection; at rest the queue row count equals the live entity count.

### 3.3 Projection state

```sql
CREATE TABLE projection_state (
  name            TEXT PRIMARY KEY,
  version         INTEGER NOT NULL,           -- projector version that owns the rows
  state           TEXT NOT NULL CHECK (state IN ('building', 'ready', 'disabled')),
  last_revision   INTEGER NOT NULL,           -- every change with revision <= this is applied
  build_cursor    TEXT,                       -- keyset position of a running full build, NULL when none
  build_from      INTEGER,                    -- data_revision when the build started
  skipped         INTEGER NOT NULL DEFAULT 0, -- entities or values the projector could not derive
  updated_at      TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE projection_skips (
  name        TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('invalid_json', 'json_null', 'oversized', 'invalid_instant', 'invalid_path')),
  PRIMARY KEY (name, entity_type, entity_id, reason)
) WITHOUT ROWID;
```

Both are `kind: "queue"` in the descriptor: not exported, no change trigger, cleared by restore.

### 3.4 Projector framework — `packages/storage/src/projector/` (new folder: `projection.ts`, `projector.ts`, `catch-up.ts`, `registry.ts`)

```ts
export interface RecordChange {
  readonly entityType: string;
  readonly entityId: string;
  readonly projectId: string | null;
  readonly revision: number;
  readonly op: "upsert" | "delete";
}

export interface ApplyResult {
  readonly rowsWritten: number;
  readonly skips: ReadonlyArray<{ entityType: string; entityId: string; reason: ProjectionSkipReason }>;
}

export interface ProjectionDefinition {
  readonly name: string;
  /** Bump to rebuild. There are no "mark everything dirty" migrations (G5a). */
  readonly version: number;
  readonly entityTypes: readonly string[];
  /** Tables this projection owns: reset, redaction rebuild and permanent deletion use the list. */
  readonly tables: readonly string[];
  readonly copiesText: boolean;
  /**
   * Columns of this projection's rows that hold the id of an entity the row was derived from
   * (its owner, and any other entity whose facts decide the row). Each has an index.
   */
  readonly sourceKeys: Readonly<Record<string, readonly string[]>>;   // entity type -> columns
  /**
   * The rows that should exist now for this entity, read from the fact tables. A pure read:
   * it never looks at the queue's `op`, at the projection's own rows, or at what changed.
   * A deleted entity derives no rows. Must not throw on bad stored data.
   */
  derive(db: DatabaseSync, entityType: string, entityId: string): { rows: readonly ProjectionRow[]; skips: ApplyResult["skips"] };
  /**
   * For an entity type whose change affects rows owned by other entities (for `session_adjacency`: a Session
   * or a project affects link rows): the owning entities to re-derive, in keyset order. Drives a walk.
   */
  expand?(db: DatabaseSync, entityType: string, entityId: string, after: string | null, limit: number): string[];
  /** Required with `expand`: the values of the entity that this projection's rows depend on, as canonical text. */
  inputsOf?(db: DatabaseSync, entityType: string, entityId: string): string;
  /** Aggregates kept from this projection's rows (`path_stats`): receives the difference, never an event. */
  onDifference?(db: DatabaseSync, removed: readonly ProjectionRow[], added: readonly ProjectionRow[]): void;
  /** Most rows one indivisible unit writes; an entity above it goes through the walk (3.4, P2-0 step 9). */
  readonly maxRowsPerUnit: number;
  /** Entities of one type in id order, for a full build. */
  enumerate(db: DatabaseSync, entityType: string, afterId: string | null, limit: number): string[];
}

export type CatchUpMode = "after-write" | "read" | "background" | "maintenance";

export interface CatchUpOptions {
  readonly mode: CatchUpMode;
  readonly projections?: readonly string[];
  readonly maxEntities: number;
  readonly budgetMs: number;
}

export interface CatchUpResult {
  /** Per projection: is every change applied? */
  /** `lag` is a revision distance, for `doctor` and P2-10 only: not a count of records, never compared with a threshold, not part of any API or MCP response. */
  readonly states: ReadonlyMap<string, { state: "current" | "pending" | "building" | "disabled"; lag: number }>;
}

export function catchUp(db: DatabaseSync, options: CatchUpOptions): CatchUpResult;
export function projectionCompleteness(result: CatchUpResult, names: readonly string[]): ScanCompleteness;
export function resetProjections(db: DatabaseSync, names: readonly string[]): void;   // for migrations and restore
export function rebuildProjections(db: DatabaseSync, names: readonly string[], onProgress?: (done: number) => void): void;
```

**The one projector rule.** The framework, not each projection, does this for every affected entity `e`:

1. `derive(e)` — the rows that should exist, from the facts as they are inside this transaction.
2. Locate the rows that do exist: every row with `e` in one of the projection's `sourceKeys` columns for `e`'s type.
3. Write the difference by primary key: delete rows that should not exist, insert missing ones, update changed ones. Unchanged rows are not touched, so an entity that was queued but did not really change costs reads only.
4. Hand the removed and added rows to `onDifference` (this is how `path_stats` moves its counters: from rows, in the same transaction).

Consequences that are part of the contract:

- `record_changes` keeps one row per entity with the latest revision and `op`. That is enough for "what must be re-checked" and for nothing else. No projector code may read `op`, or any other trace of the last event, to decide what to write; `op = 'delete'` only tells the queue when the row can be dropped.
- A row is found by the key stored **in the row**, not by recomputing where it would be now. If P cited Q and now cites R, deriving P gives P → R; the old P → Q row is found because it carries P, and is removed. A rule that recomputed "the rows of R" would leave it.
- A projection whose row depends on another entity's facts stores that entity's id in the row and lists the column in `sourceKeys` (`session_adjacency`: node and neighbour). A dependency whose id is not in the row (the project of either end) is declared through `expand` and handled by a walk.
- Work larger than one batch is a **walk**, one mechanism for every projection (3.10 describes its use for `session_adjacency`; the table is the framework's):
- **Zero difference.** When `derive` equals the stored rows, the projection's tables get no write and `onDifference` is not called; the group still counts as applied, so the checkpoint moves, the progress token moves, and `projections-changed` is published. An empty difference of one projection says nothing about any other consumer: the only work that may be skipped on it is that projection's own `onDifference`. Every other consumer of an entity's facts reads the queue with its own checkpoint. No code may take "projection X wrote nothing" as "the entity did not change".

```sql
CREATE TABLE projection_walks (           -- kind "queue"; a row exists only while a walk is unfinished
  name         TEXT NOT NULL,             -- projection
  entity_type  TEXT NOT NULL,
  entity_id    TEXT NOT NULL,
  inputs       TEXT NOT NULL,             -- the projection's inputs of this entity that the walk runs for (r6)
  position     TEXT,                      -- keyset position inside expand()
  PRIMARY KEY (name, entity_type, entity_id)
) WITHOUT ROWID;
```

  A projection that declares `expand` for an entity type also declares `inputsOf(entity)`: the values of that entity its rows depend on, and nothing else (for `session_adjacency` and a Session: voided, in progress, completion instant, `walk_seq`, project; for a project: its status). Each walk batch reads `inputsOf` inside its transaction. Equal to the walk's `inputs`: continue from `position`. Different: restart with the new `inputs`. A change of the entity that the projection does not depend on (a title) moves `record_changes.revision`, queues the entity, and finds a walk with equal inputs: nothing is restarted and nothing is redone. The first version of this rule compared the entity's revision; that let unrelated writes reset a walk for ever (r6).

  A walk batch derives from current facts, so it cannot write an old state, and it cannot be marked finished for inputs that are no longer current.

**When a projection is current.** Decided in the reader's own snapshot, and by the same query in the projector: `state = 'ready'` **and** no `record_changes` row of the projection's entity types has `revision > last_revision` **and** no `projection_walks` row exists for it. Every state the reader depends on is covered by one value, the **projection progress token**: it changes whenever a checkpoint moves, a walk row is written or removed, or a projection changes state. The server's change token (database id, data revision, audit revision) gains it, and the event stream publishes `projections-changed` when it moves. The Web re-reads every query whose last answer was `pending`, **or whose request is still in flight**, on that event, through the existing query-invalidation path (it aborts in-flight requests); no client-side token comparison (P2-0 review, 5b). Acceptance: the event arrives before an earlier `pending` response; the stream reconnects after the projection caught up while it was down; the tab caught up in the background. Without it a page that read `pending` stays `pending` until some unrelated fact is written, because catching up writes no fact (r6). "The batch reached the last row it read" or "the build reached the last page" is not the condition: a change that arrived while a batch or a build ran has a higher revision and is seen by this query. A batch may set `last_revision` only to a revision it read inside its own transaction.

**Advance invariant.** For a projection p with checkpoint c:
1. *Monotonic queue.* Only the generated trigger writes `record_changes.revision`, and the value it writes is above every checkpoint. No row appears at or moves to a revision ≤ c.
2. *Advance.* A queue row is **covered** in a transaction when its entity type is not in p's `entityTypes`, or the one rule ran for it there, or a walk row was written for it there. With R the revisions the transaction's scan read (the queue above c in `(revision, entity_type, entity_id)` order, every entity type, ending where the revision changes): c′ = max{ r ∈ R : every queue row with c < revision ≤ r is covered }, and c′ = c when R is empty or its first group is not covered. So c′ is a revision the transaction read, of a group covered whole; a slice that read nothing moves nothing. This is the only rule for where a checkpoint may stand; the Batch row and "When a projection is current" restate it.
   "Not in `entityTypes`" is a proof only because the list is complete: for every projection p, `entityTypes` equals the set of `changes[].type` over the descriptor tables whose `projectedBy` names p (P2-3 case E1).
3. *Covered.* An earlier change of an entity counts as covered only when its queue row now has a higher revision, or a walk row runs for it with the current `inputs`.
4. *One projection per slice.* A transaction advances one projection and one kind of work (changes, a walk, or a build). Another projection that fails, is busy, or does not move never changes this projection's checkpoint, and never rolls its progress back.
Consequence, checked after every event of the seeded schedule: while p is `ready`, each entity either has rows equal to `derive`, or a queue row above c, or a walk row that covers it. Reading the queue in any order other than `revision` (for example by `first_revision`, to be "fair") breaks item 2: with c = 4, A@5, B@6 and A changed again to 7, taking A first sets c = 7 and B is never applied.

Behaviour that is part of the contract:

| Topic | Rule |
| --- | --- |
| Batch | One `IMMEDIATE` transaction per batch and per projection: read changes with `revision > last_revision` in `(revision, entity_type, entity_id)` order (the batch reads rows of every entity type; a row of a type this projection does not consume is passed with no work and the checkpoint moves over it, so advance invariant 2 holds with nothing to run; a batch that read only its own types would leave its checkpoint, the reclaim bound and `first_revision` behind every foreign change), `maxEntities` rows extended to the end of the last revision group (a **unit** is one covered queue row, so a row passed for its type counts: the fairness and freshness bounds of P2-0 step 9 count queue rows of every type, and "a slice that completed nothing" is one that read nothing or was rolled back); apply the one rule group by group; set `last_revision` to the revision of the last group **applied whole** (not the last row read: the budget may stop the batch earlier, and only between groups); commit. A failure rolls the whole batch back. Two processes cannot apply the same batch twice because the checkpoint moves inside the lock; `apply` is idempotent anyway |
| `after-write` | The wake-up of the sweep after this process commits (`runAfterImmediateTransaction`). It never runs inside the write transaction. It is a hint: if it is lost (the process dies, the lock is busy) nothing is lost, because the queue is durable and the sweep's other triggers find the work |
| `read` (G3) | A read **reports**; it does not own progress. It evaluates "current" in its snapshot and returns `pending` when the projection is not. It may nudge the sweep (a wake-up, no waiting, no write on the read's own time) so that the next read is likely current. A read never surfaces a catch-up error and never waits for the write lock |
| `background` (the sweep) | Every long-lived process (API and MCP). See "Progress" below |
| `maintenance` | No budget; used by the import child, restore, `db:maintain`, `projections rebuild`, tests |
| Full build | `state = 'building'`, `build_from = data_revision`, then `enumerate` in keyset batches with `build_cursor` saved per batch (a killed build resumes), when enumeration is complete: `last_revision = build_from`, `build_from = NULL`, and the projection **stays `building`**. Normal catch-up then runs; the catch-up batch that applies the last pending group and finds no queue row above its cursor and no walk in progress sets `state = 'ready'` in that same transaction. A reader therefore never moves from the legacy path to a projection that is behind it. Liveness: once writes stop, `ready` is reached within ⌈backlog / maxEntities⌉ + 1 slices (Codex review 2026-12-08, advice-codex-p2proj.md I2). Changes applied twice are harmless |
| Version (G5c) | Stored `version` lower than the code's: this process resets and rebuilds. Stored `version` **higher**: this process never writes that projection, treats it as `pending` and uses the legacy path where D2-2 allows. An older build can therefore never undo a newer one, and two builds do not fight Its stored row keeps holding the reclaim bound (3.2), so the changes this process cannot apply to it wait for the build that can. |
| Skips (G4) | `derive` returns the reason; the framework records it in `projection_skips` and counts it; the entity's derivable rows are still written. A projection with `skipped > 0` makes readers that depend on it report `partial` with an unresumable reason `skipped_records` (count in `examined`/`limit` is not meaningful there; carry the count in the marker) |
| Deletion | Permanent deletion deletes projection rows for the entity **in the same transaction** through `ProjectionDefinition.tables` and the descriptor; the `delete` change that the trigger records is then a no-op for the projector. This holds in every projection state (`building`, `ready`, `disabled`) and for every stored version: it is the one write G5c does not forbid. A binary that does not understand a projection's version still deletes that projection's rows by the registered key columns, and never inserts or updates. For a higher stored version this same-transaction delete is best effort (the newer version may keep the entity under another key); the guarantee is the queue row, which that projection's stored row holds until its own build has applied it (3.2 reclaim bound, D2-16). A projection table this binary does not know cannot exist in a file it may write: such a table arrives only with a numbered migration, and the schema write gate refuses every write of a build at another schema version (P2-3 case R5) |
| Redaction (G5d) | `db:redact` ends with `resetProjections` + `rebuildProjections` for every projection with `copiesText` |
| Restore | `db:restore` resets every projection; the rebuild runs in the restoring process before it reports success |
| Migrations (G5b) | A migration that edits fact rows with the change triggers disabled, or otherwise without bumping `data_revision`, must call `resetProjections` for the projections named by the descriptor's `projectedBy` of the tables it touches. A test walks `MIGRATIONS` after the Phase 2 one and fails if one touches a projected table without either |

**Progress: one mechanism.**

| Part | Rule |
| --- | --- |
| The queue | `record_changes` and `projection_walks`. Durable, written in the fact transaction by trigger. Nothing else records that work exists |
| Triggers of the sweep | (1) after every commit of this process; (2) at process start; (3) **the idle check**: every progress owner, for as long as its process lives, reads `PRAGMA data_version` at a fixed low frequency. The value changes when any other connection commits. Unchanged: nothing else is read. Changed, or the previous attempt failed: look at the queue head and sweep. The check never stops because the queue is empty; that is what finds work written by a process that exited before it could wake anyone, when no read arrives. If no long-lived process exists, the next one to start finds the work by (2) |
| The idle check's cost and interval | It takes no write lock and reads no table. Its interval is the upper bound of commit-to-visible in the "writer gone, nobody reading" case and of nothing else; it is derived from the freshness objective measured in P2-10 and registered with that derivation, and its idle cost (wake-ups, CPU) is reported there. The timer is unreferenced so it never keeps a process alive. A file watcher on the WAL was considered instead of a check and declined: it behaves differently on the three platforms |
| Taking the lock | Always zero-wait (`busy_timeout = 0`, `BEGIN IMMEDIATE`). On `SQLITE_BUSY` the slice is skipped. Scheduling rule: wake-ups coalesce, and a wake-up never moves an already scheduled attempt later (a throttle, not a debounce: continuous writes elsewhere cannot starve a quiet project). The schedule is owner-local state computed from injected time, so it is tested without real timers. The sweep never sleeps inside SQLite: on the request thread a wait would hold every request of the process, and no foreground `busy_timeout` could make a projection commit while another writer holds the lock anyway Every connection the projector writes through registers the schema write gate, and every slice, walk batch, build batch and reclaim runs through `runImmediateTransaction`; a worker connection, if P2-10 introduces one (D2-3), is not an exception. The connections of `db:redact` and `db:maintain` hold the exclusive lock from `acquireMaintenanceLock`, which checks the schema version once under that lock; they register no second gate. |
| A slice | One short transaction of at most `maxEntities` units; each projection declares `maxRowsPerUnit`, the most rows its largest indivisible unit writes, and a larger entity goes through the walk. The time budget is checked only between units, never inside one (two layers, P2-10 step 3; slice bound counted in P2-0 step 9). Requests are served between slices |
| Order (fairness) | Within one projection, changes are taken in `revision` order, oldest first, across all projects: a project that writes constantly moves its own entities to the tail and cannot push an older change of a quiet project back. The work items of the sweep are (projection, changes), (projection, walk) and (projection, build); the sweep takes them in rotation, one item per slice, and the turn passes on whatever the slice did. A projection that cannot move (its stored version is higher, its slice was busy or rolled back, it is disabled) costs the others one turn, never their progress. Bounds are counted in **completed units of the projection concerned**; a slice that completed nothing is not a round. An entity that changes faster than the sweep reaches the tail is applied last; that is stated, visible as `pending`, and measured through `first_revision` (3.2), not hidden by its newest revision |
| Several processes | Any process may run a slice; the checkpoint moves inside the lock, so a batch is applied once. No leader |
| What a reader may assume | Nothing about time. It sees `current` or `pending` in its snapshot |

**Freshness is measured, then stated; it is not chosen first.** No number (such as 500 ms) is a target until P2-10 has measured, per load profile: commit-to-visible latency (commit of a fact to the first snapshot in which the projection is current for it), the age of the oldest unprocessed change, write-lock wait of foreground writes, read p90/p95, and event-loop delay of the process that runs the sweep. The stated objective then has the form "under load profile X, commit-to-visible p95 ≤ N", with N taken from the measurement, and with the plain bound next to it: freshness cannot be better than the longest time another writer holds the lock, and when it is worse the reader says `pending`. The timer interval of trigger (3) is derived from the same measurement (it bounds only the lost-wake-up case) and is registered with its derivation.

`doctor` gains a read-only section: per projection its state, version, lag, the distance from its checkpoint to the oldest `first_revision` still unapplied, unfinished walks, skipped count, and a sample check (N random entities: derive in memory, compare with the stored rows; report a count of mismatches only).

### 3.5 Live-Session predicate (A2.8) — `packages/storage/src/query/validity.ts` (new)

```ts
export interface SessionLifeInputs { readonly voided: boolean; readonly inProgress: boolean }
export type SessionAudience = "history" | "statistics" | "evidence";

/** SQL condition over the projection columns `voided` and `in_progress`. */
export function liveSessionSql(alias: string, audience: SessionAudience): string;
/** The same rule for a row already in memory. One table-driven test proves the two agree. */
export function isLiveSession(inputs: SessionLifeInputs, audience: SessionAudience): boolean;
```

- `history` (file history, graph): not voided; open records included and marked.
- `statistics` (hotspots, reports, staleness inputs): not voided and not `in_progress`.
- `evidence` (may this Session support a claim): as `statistics`; Phase 4 adds the supersede chain here only.
- "Project is tracked" is **not** part of the predicate: it is a join to `projects` at read time, because pausing a project must not rewrite every row. One stated exception: `session_adjacency` (3.10, D2-10) stores validity including the project's status, and re-applies a project's linked Sessions in batches when the status changes.

The projections store the inputs (`voided`, `in_progress`), not the verdict, so a rule change does not need a rebuild. `session_adjacency` is the exception: it stores the verdict, so a change of this rule is a version bump and a rebuild of that projection.

### 3.6 `session_paths`

```sql
CREATE TABLE session_paths (
  session_id          TEXT NOT NULL,
  project_id          TEXT NOT NULL,
  path_exact          TEXT NOT NULL,   -- D2-6 pathExact: the stored spelling; the row's identity with session_id
  path_key            TEXT NOT NULL,   -- D2-6 pathKey(path_exact)
  key_head            INTEGER NOT NULL CHECK (key_head IN (0, 1)), -- exactly one row per (session_id, path_key) is 1
  dir_key             TEXT NOT NULL,   -- path_key without the last segment, '.' at the root
  base_key            TEXT NOT NULL,   -- last segment of path_key
  rename_from_path    TEXT,            -- on the row of the new spelling: the path_exact it was renamed from
  rename_to_path      TEXT,            -- on the row of the old spelling: the path_exact it was renamed to
  change_kind         TEXT NOT NULL,   -- added | modified | deleted | renamed | unknown
  role                TEXT NOT NULL,   -- changed | mentioned (see P2-4 step 1)
  file_count          INTEGER NOT NULL,-- changed files of the Session (A2.1: broad is a column)
  completed_at        TEXT NOT NULL,   -- the Session's key time, in the form of the instant contract (an integer if r7 item 4 is adopted)
  session_walk_seq    INTEGER NOT NULL,-- the Session's walk_seq: the tie-break of every display list (MF5)
  verification_status TEXT NOT NULL,
  voided              INTEGER NOT NULL CHECK (voided IN (0, 1)),
  in_progress         INTEGER NOT NULL CHECK (in_progress IN (0, 1)),
  PRIMARY KEY (session_id, path_exact)  -- one row per Session x stored spelling; one position per Session x path key is key_head = 1
) WITHOUT ROWID;
CREATE INDEX idx_session_paths_path    ON session_paths(project_id, path_key, completed_at DESC, session_walk_seq DESC, key_head) WHERE voided = 0;
CREATE INDEX idx_session_paths_exact   ON session_paths(project_id, path_exact, completed_at DESC, session_walk_seq DESC) WHERE voided = 0;
CREATE INDEX idx_session_paths_time    ON session_paths(project_id, completed_at DESC, session_id DESC, path_key);
CREATE INDEX idx_session_paths_dir     ON session_paths(project_id, dir_key, completed_at DESC, session_id DESC);
CREATE INDEX idx_session_paths_base    ON session_paths(project_id, base_key, path_key);
```

Every Session has rows here, whatever its file count. Readers state their own threshold: `file_count <= 20` for hotspots and related work (today's rule, named `BROAD_SESSION_FILES` once in core), none for file history and the graph.

**P2-0 review (2026-12-04, review-p20-codex.md item 2).** A rename writes one row for the old spelling and one for the new, each carrying the direction, whether or not the two keys differ. `key_head` is chosen from the Session's own rows of a key: first a row without `rename_to_path`, then the lowest `path_exact` in byte order. Every reader that counts "Sessions of a path key" (`key` mode of file history, `path_stats`, graph file nodes, related work) reads `key_head = 1`; so a case-only rename and a Session that touched two spellings still take one position. `path_key = ? OR previous_path_key = ?` was measured as a project-wide scan plus a temp B-tree (54k → 780k VM steps), so the membership rule is "rows under this key", and `idx_session_paths_prev` is gone. The walk index takes only valid rows: with 3,000 voided rows first, first-page VM steps went 186 → 21,116 (narrow), 137 → 12,097 (covering), 91 → 91 (partial). A date bound on `completed_at` is merged with the cursor into one bound (#659 query contract 1). Whether a covering index is added is decided on cold/warm reads, DB and WAL size, rewrite and rebuild cost of the same data.

**P2-6 material review (2026-12-22, redesign/cloud/review-p26-file-history.md).** One row may be both ends in one Session (a→b, x→a): `rename_from_path` and `rename_to_path` are both set on it. More than one source of a path in one Session (x→a, y→a) does not fit one column and gets none: the rename hint of a listed Session is computed from that Session's own `changed_file_changes_json` (at most one page of Sessions), and is marked uncertain. K counts distinct path rows; a voided Session over K does not make the answer incomplete; an unreadable JSON list is an empty list. Line suffixes and the project-name prefix stay out of the key (no stored row needs them). Acceptance material: docs/experiments/p26-file-history on claude/p26-file-history.

**Two match modes (#592), external review 2026-12-08.** `key` (default): rows with `path_key = ?` and `key_head = 1`. `exact` (opt-in): rows with `path_exact = ?`. The mode selects the set before paging; rows, total, verification summary, outstanding items and attention records use the same condition. The first page's count pass (`GROUP BY path_exact` over `idx_session_paths_path`, covering) also returns the stored spellings of the key. Measured on synthetic rows, limit 2, Node 26.14: an `exact` read filtered on the `key` index went 4,025 → 80,025 VM steps as the other spelling grew 1,000 → 20,000; on `idx_session_paths_exact` it stayed 20. A cursor binds the database, the project, the mode, the path of that mode, and the set it walks (`legacy`, or `sp` plus the projection version); any other use is `invalid_cursor`. #572: the hint comes from `rename_from_path` of a listed row, bounded by that row's instant and Session; in `key` mode a hint whose key equals the row's key is not given.

Index count is the write cost. P2-4 measures finalize with all five; `idx_session_paths_dir` is dropped from the plan if the readers it serves pass their budgets without it.

### 3.7 `path_stats` (D2-4)

```sql
CREATE TABLE path_stats (
  project_id      TEXT NOT NULL,
  path_key        TEXT NOT NULL,
  dir_key         TEXT NOT NULL,
  session_count   INTEGER NOT NULL,   -- live for "statistics", file_count <= BROAD_SESSION_FILES
  failed_count    INTEGER NOT NULL,
  not_run_count   INTEGER NOT NULL,
  last_changed_at TEXT NOT NULL,
  PRIMARY KEY (project_id, path_key)
) WITHOUT ROWID;
CREATE INDEX idx_path_stats_rank ON path_stats(project_id, session_count DESC, failed_count DESC, last_changed_at DESC, path_key);
```

It is derived from `session_paths` through `onDifference` (3.4), in the same transaction: the rows the one rule removed are subtracted, the rows it added are added, and `last_changed_at` is re-read through `idx_session_paths_path` (one index seek) when the subtracted row was the newest. Rows that reach zero are deleted. The threshold and the audience are part of the projection version: changing either rebuilds.

The global list (all tracked projects) is a merge of per-project ranked reads, `limit` rows each, bounded by the number of tracked projects (design target 50) — that is `page × projects`, declared in `READ_BUDGETS` with the project count as the constant. The tie order ends with `project_id` (#657, fixed in Phase 1) and is the same in the SQL and in the merge.

### 3.8 `record_refs`

```sql
CREATE TABLE record_refs (
  src_type         TEXT NOT NULL,  -- knowledge | knowledge_page | report | candidate | feedback | session | outstanding_item
  src_id           TEXT NOT NULL,
  role             TEXT NOT NULL,  -- source | section_source | summary_source | candidate_source | feedback_evidence
                                   -- | link_related | link_continues | supersedes | issue
  slot             TEXT NOT NULL DEFAULT '',  -- section key or ordinal when one source cites a target more than once
  dst_type         TEXT NOT NULL,  -- session | knowledge | issue
  dst_id           TEXT NOT NULL,
  project_id       TEXT NOT NULL,  -- project of the source
  dst_seen_version TEXT,           -- A2.4: target's content_updated_at recorded at citation time, when the fact row has it
  PRIMARY KEY (src_type, src_id, role, slot, dst_type, dst_id)
) WITHOUT ROWID;
CREATE INDEX idx_record_refs_dst ON record_refs(dst_type, dst_id, role, src_type, src_id);
CREATE INDEX idx_record_refs_project_dst ON record_refs(project_id, dst_type, role, dst_id);
```

- An edge is derived from its **source** entity only. A change of the target never rewrites edges; whether the target is live, exists, or belongs to another project is decided by a join at read time. This keeps the work for one entity bounded by the size of one record. This rule is for `record_refs`. `session_adjacency` (3.10) does the opposite on purpose and states its bound there.
- Dangling edges are kept (the target may be imported later, or may have been deleted): "cites a Session that does not exist" becomes a query, which is what #571/#567 need.
- Session ↔ Session links are stored once per direction with distinct roles, so both "what does X link to" and "what links to X" are one index seek. These two roles serve **"who refers to this Session"** only (void impact, #571/#567), where dangling and invalid targets must be visible. They are **not** the source for the links page, the timeline, context supplements or path search: those need the walk order (`walk_seq`) and only valid neighbours, and read `session_adjacency` (3.10).
- `dst_type = 'issue'` holds issue-number references found in outstanding items and Session text by the existing extraction rule (A2.6); the ID is the canonical `#number` form, not text.
- The exact list of roles is fixed by step 1 of P2-5 (an inventory of every place a reference is stored), and the descriptor's `projectedBy` must cover each of those columns.

### 3.9 Search as a projection

`search_chunks`, `search_fts`, `search_paths` keep their tables and their content rules. What changes:

- A `search` `ProjectionDefinition` (entity types `session`, `knowledge`) replaces `syncIndex`/`search_dirty`; the triggers that fed `search_dirty` are removed (D2-8).
- The indexed fields are declared in one list, `SEARCH_FIELDS` (field, source column, weight, tokeniser rule), read by the projector and by the test that fails when a text column of the descriptor is neither indexed nor listed as not searchable (#527, #638, #582).
- The FTS write rules stay exactly as they are (`runFtsWrite`, all deletes of a batch before any insert, `resetLastInsertRowid`). They are restated in the projection's header comment because they are engine rules, not style (N6).
- `syncIndexForRead` becomes `catchUp({ mode: "read", projections: ["search"] })`; a search answered while the projection is behind carries `pending`.
- `search_paths` rows for Sessions stay for ranking in this phase. They are removed from the *readers* converted in P2-6 (file history, hotspots) but recall keeps using them until its equivalence case passes on `session_paths`; that switch is the last step of P2-8.

---

### 3.10 `session_adjacency` (D2-10)

Draft contract, revised after the r6 and r6b red-team reviews. The design pass in P2-0 (step 6) fixes the open points listed at the end before any code.

```sql
CREATE TABLE session_adjacency (
  link_id               TEXT NOT NULL,     -- owner: one live link gives two rows, one per end
  node_session_id       TEXT NOT NULL,     -- the Session whose neighbours this row lists
  relation              TEXT NOT NULL,     -- as seen from the node: parent | child | related
  link_walk_seq         INTEGER NOT NULL,  -- the link row's own walk_seq: the walk order and the cursor key
  neighbour_session_id  TEXT NOT NULL,
  neighbour_project_id  TEXT NOT NULL,
  neighbour_start_key   TEXT NOT NULL,     -- COALESCE(started_at, completed_at) of the neighbour: what a range's end is compared with
  is_anchor             INTEGER NOT NULL,  -- 1 when this row is the timeline's row of the link: the node is the OLDER end and
                                           -- the neighbour meets every stream condition that does not depend on the request
  PRIMARY KEY (node_session_id, relation, link_walk_seq)
) WITHOUT ROWID;
-- The timeline's two scope forms (r6b). Every WHERE term of the read is a key term of one of them.
CREATE INDEX idx_session_adjacency_anchor_project
  ON session_adjacency(node_session_id, neighbour_project_id, neighbour_start_key, link_walk_seq) WHERE is_anchor = 1;
CREATE INDEX idx_session_adjacency_anchor_all
  ON session_adjacency(node_session_id, neighbour_start_key, link_walk_seq) WHERE is_anchor = 1;
CREATE INDEX idx_session_adjacency_link ON session_adjacency(link_id);
```

What a row means: **the link is live and both ends are valid**, by exactly the predicate Phase 1's shared reader (`query/link-candidates.ts` plus its `accept` checks) applies today. A link with an invalid end has no row in either direction.

Two different `walk_seq` values must not be confused (r6):

- The **link's** `walk_seq` is the order of a Session's links and the continuation key of the links page. It is `link_walk_seq`. In the timeline it is only the last key value of a Session's link rows, after `neighbour_start_key` (below).
- The **neighbour Session's** `walk_seq` breaks ties between two Sessions with the same completion instant in the timeline stream. It is needed only to decide which end is older. That decision is made once, when the row is derived, and stored as `is_anchor`; it is not an index column.

An earlier draft proposed an index on `(node, relation, neighbour_at, walk_seq)` for the timeline. It is withdrawn. It cannot express "the other end is newer" when many neighbours share one instant (the tie is decided by the neighbour's `walk_seq`, which the index did not hold), and its order is not the cursor's order, so a continuation would scan. The r6 review reports a synthetic run of that index in which a hub with 1,000 and then 20,000 same-millisecond neighbours and no valid result cost 13,040 and then 260,040 VM steps at `LIMIT 1`; I did not run it, but the reasoning above predicts that growth. `is_anchor` settles which end owns the row. It does not settle the request's scope; the next paragraph does.

**The request's scope is part of the key (r6b).** The invariant is the one every source of the stream already meets: each index entry the read visits is a row it returns. With `is_anchor` alone, two conditions of the stream were still filters, and a filter costs one visit per neighbour that fails it. The r6b review simulated a `(node, is_anchor, link_walk_seq)` index with 1,000 and then 20,000 neighbours that fail, at `LIMIT 1` and zero rows: about 5,000 and then 100,000 VM steps, for neighbours of another project and, nearly the same, for neighbours that start after the range's end. I did not run it; a filter on a range predicts it. The conditions, each put where it can be a key term:

| Condition on the neighbour | Depends on the request | Where it goes |
| --- | --- | --- |
| live, completed, in a tracked project | no | into `is_anchor` when the row is derived (the Session and the project are already inputs, 3.4) |
| its project is the request's project | yes, an equality | a key column before the order: `idx_session_adjacency_anchor_project`. The scope has exactly two forms, one project or every tracked project, so there are two indexes and no list of projects to filter by |
| it started before the range's end | yes, a range | `neighbour_start_key` in the key. One B-tree serves one range and then orders by what follows it, so **the order of a Session's link rows in the timeline becomes `(neighbour_start_key, link_walk_seq)`** |
| it completed on or after the range's start | no condition | implied: the neighbour is newer than the anchor, and the anchor is a Session of the range |

So at Session x the read is `node = x AND is_anchor = 1 [AND neighbour_project_id = ?] AND neighbour_start_key < :end`, after the cursor's `(neighbour_start_key, link_walk_seq)`, in key order: a single range with no other term. It is one seek per Session the page lists, which the page limit bounds (meter form 1). The timeline cursor's last value becomes those two values, so the cursor version changes (4); the branch is unreleased and a cursor does not outlive a view, so this costs nothing. My r6 statement that version 3 stays is withdrawn: it kept the order and left the range as a filter.

Declined: (a) keeping the filter and registering the timeline's meter as `kept`: a budget where a key does the work; (b) link rows as a fifth source of the merged stream: the rows that fail the end condition would then be passed over between anchors instead of inside one; (c) one index with a merge over the scope's projects at each Session: correct, but (tracked projects) seeks per listed Session where one is enough.

Ownership and maintenance:

- A row is owned by its **link** (`sourceKeys`: `session_link → link_id`). The change descriptor gains the entity type `session_link` for `session_links`. Deriving one link reads the link and its two Sessions and gives zero or two rows: constant work. A link added, removed or restored is one such reconciliation, whatever the degree of its ends.
- A Session and a project are **dependencies**: their facts decide rows they do not own. Both are declared through `expand` and `inputsOf` (3.4). A Session that is voided, restored, completed in place, or whose completion instant is corrected, expands to its links. A project whose status changes expands to its Sessions' links. There is no third case and no separate code for "a large Session".
- **The stated exception to 3.5 and 3.8**: this projection stores a verdict (valid, and which end is the anchor) that depends on other entities. The bound is the walk: constant work per link, batches ended by lock time, resumable.
- A change of the validity rule or of the stream order is a projector version bump and a rebuild.

Walk behaviour, all of it the framework's (3.4):

- A batch reads the entity's `inputsOf` inside its transaction and restarts only when they differ from the walk's. A title change of a Session in the middle of its walk changes nothing. Pause → resume → pause changes the project's status each time, so each restarts the walk, and no walk is marked finished for a status that is no longer current.
- A link changed while a walk runs is reconciled on its own from current facts, on either side of the walk position, and the walk reaching it later derives the same rows.
- A batch ends when the slice's lock-time budget is used. No degree threshold exists.
- For readers this projection lags when its checkpoint is behind **or** a walk row exists.

**What a reader does while the projection lags.** The reader works in one read transaction (one snapshot) and loads the walk rows first; the table is empty in the normal state, so this is one empty index read.

| State in the reader's snapshot | Rows may be | The reader |
| --- | --- | --- |
| Checkpoint current, no walk row | exact | returns them; `complete` |
| A walk for a project that is **not eligible now** (pause, removal) | too many (rows that should be gone) | excludes rows whose node or neighbour project is in that set, by the project's **current** status. The exclusion is exact, so a paused endpoint is hidden at once. Cost while the walk runs: stale rows of the node are passed over; this is measured (P2-0 step 6), is bounded by the node's degree, and ends with the walk |
| A walk for a project that **is eligible now** (resume) and is in the request's scope | too few (rows not yet derived) | returns what is there and reports `pending` naming `session_adjacency`; never `complete`. No fallback to the legacy statements after Phase 5 removes them |
| Checkpoint behind, or a walk for a Session | too many or too few for the Sessions concerned | reports `pending`. The read does not catch up (3.4); the progress token tells the client when to read again |

Rows of projects with no walk are exact in every state, so a request whose scope touches no walking project is `complete`.

**Path search needs completeness that supports a proof.** A missing edge can hide a shorter path or make a reachable endpoint look unreachable; an extra edge can only produce a path that is checkable.

- `complete` (proven shortest, or proven no path) is returned only when, in the search's own snapshot, every projection it reads (`session_adjacency`, `session_paths`) has a current checkpoint and no walk in the request's scope can have left rows missing. The pause case (rows excluded exactly) does not block a proof.
- Otherwise: a path that was found is verified edge by edge against the fact tables (bounded by its length) and returned as `pending` — "a path, not proven shortest". No path found is returned as `pending`, never as "no path".
- The completeness check and the search share the snapshot; a check made before or after the reads proves nothing.
- Valid edges of a high-degree node still count against `maxEdges`; the projection removes invalid candidates only.

What it retires (all registered in Phase 1 as `removedIn: 2`):

| Phase 1 mechanism | After |
| --- | --- |
| Links page: meter = page limit; pages may be short or empty with a `work_budget` cursor | The page reads `limit` rows from one range per relation; a short page means the end. `work_budget` is no longer a reason this endpoint can return |
| Context supplements: meter = (limit + ids named before reading) × ranges; window `context.supplementLinks` | Only valid neighbours are read; the read always decides; the window is removed. Two rows for one neighbour (A → B and B → A) still exist until Phase 4 gives a `related` link one identity per unordered pair, so the read keeps its distinct-target rule |
| Path search: a candidate whose Session is not valid costs budget and yields nothing | Session ↔ Session expansion reads only valid neighbours |
| Timeline (Phase 1 F3, `e6e7c1f8`): at each Session all four link ranges are read and a link is accepted only when its other end is newer. A hub at the newest end costs (its degree ÷ page limit) empty `work_budget` pages | The anchor range with the request's scope in its key (above) holds exactly the link rows the page lists. The link meter, the `work_budget` cut and the empty pages are removed together, **after** the two scope groups pass (P2-0 step 6, P2-10 step 2a (vii)), not before. The cursor version changes to 4 |

Tests beyond the equality harness (3.4, standard history):

- **Shadow equality**: for every Session of W, the rows of `session_adjacency` equal what the Phase 1 reader accepts, in the same walk order, and the anchor rows equal the Phase 1 timeline's link rows.
- **Same instant**: a hub whose neighbours all share one completion instant, at 1,000 and at 20,000 neighbours, with zero and with one valid link row: VM steps of the timeline's link read at `LIMIT 1` do not grow, and the order equals the Phase 1 order. The same with neighbours in another project and outside the date range.
- **Query scope** (r6b), two groups, each at 1,000 and at 20,000 neighbours that fail and with zero and with one row that passes: (a) the neighbours are in a project the request does not ask for, in the one-project form and, with an untracked project, in the every-project form; (b) the neighbours start after the range's end. Asserted **together**: the VM steps of the link read do not grow between the two sizes, and the pages of a walk with limit 1, joined, equal a reference list computed without any index (the stream order, then `(neighbour_start_key, link_walk_seq)`), including neighbours that share one start instant. The Phase 1 candidate budget is removed only in the commit after these pass.
- **Project walk**: pause a project with more linked Sessions than one batch; a reader between batches hides the paused endpoints and may be `complete`; resume it; a reader between batches reports `pending`; kill between batches and restart; final state equals a rebuild.
- **Fast status changes**: pause → resume → pause with a batch of the first walk still to run after the third change; the walk restarts; no state in between is marked finished; final state equals a rebuild.
- **Resume mid-walk, then silence** (`review-gemini-p2.md`): pause, then resume while the pause walk still has batches to run, then no further write; the walk restarts for the resumed status and the final state equals a rebuild. "Pause → resume → pause" cannot catch a walk that fails to restart, because the last pause starts a new walk.
- **High-degree Session in three batches** (r6): void a Session whose links need three batches. Between batches (a) change only its title: the walk continues from its position and is not reset; (b) a quiet project commits one change: it is applied before the walk ends; (c) in a second run, correct the Session's completion instant between batches: the walk restarts and the final rows equal a rebuild. `MIN(first_revision)` during the run shows the true oldest wait.
- **Links added during a walk**, on both sides of the walk position; a link removed during a walk.
- **Path search under lag**: with a resume walk unfinished, a search whose shortest path uses a not-yet-derived edge returns `pending`, not a longer path as `complete` and not "no path"; with only a pause walk unfinished, the same search returns the proof it returns after the walk.
- **Pending becomes current without a fact write** (r6): a Web page reads `pending`; another process applies the queue; no fact is written, the window is not refocused, nothing is refreshed by hand: the page shows the current result after the `projections-changed` event.
- **Lock time**: `finalizeSession` p90 with a project walk and with a high-degree walk running in a second process, at L. The budget of 3.4 stands or is changed on this number, in P2-10.
- "Rows read are rows returned" for the converted readers in the normal state (the Phase 1 VM-step bench, extended), and the measured passed-over rows in the pause-walk state.

Open points for the design pass (P2-0 step 6):

1. The exact validity predicate as one function shared with the legacy reader during the shadow period, and which audience of 3.5 it corresponds to.
2. The request's scope as key terms (decided in r6b, above). To settle in the design pass: that "tracked project" is the only request-independent project condition of the every-project form; the write cost of the two partial indexes at L (trigger-cost acceptance of P2-3); and the plan of both reads (`EXPLAIN QUERY PLAN` shows one index range and no filter term).
7. The Sessions source of the stream has the same shape as the end condition here: `completed_at >= start` is a key range, `COALESCE(started_at, completed_at) < end` is not, so the first page of a range in the past passes over every Session of the project completed after the range. I read this in `sourceSql` and did not measure it. Measure it at L with a 7-day range one year back; if it grows with the Sessions after the range, the stream needs the same answer (the Sessions that span the end read as their own range) before P2-7 (b) is accepted.
3. The lag contract above, checked against the framework: that the walk, `inputsOf`, the "current" query and the progress token (3.4) need nothing specific to this projection, and that the checkpoint rule keeps "incremental = rebuild" provable.
4. Lock time at L for the two large cases (the largest project's status change; a void of the highest-degree Session) under the existing slice budgets (bench cases `adjacency.projectStatus`, `adjacency.highDegreeVoid`). These numbers, not an estimate, decide whether the budgets of 3.4 are kept.
5. Whether `relation` stores three values as above or the link's relation plus a direction column.
6. The cost of `first_revision` in the trigger (one more value in an upsert that already runs), in the P2-3 trigger-cost acceptance.

---

## 4. Tasks

One commit per task (or per numbered step where stated). Each conversion commit flips its ledger entry and its E4 manifest entry and keeps `test:equivalence` green for W, S, M. Reproductions are written and seen to fail on base first.

### P2-0 Preparation (no behaviour change)

1. E4 reproductions for the ten issues, written against base API, failing by assertion on the base build. A reproduction that cannot be written that way is proposed as `kind: "harness"` with its W case, and reviewed before the conversion.
2. W fixture additions, each with an exact count in the ledger (`pending: true` until its conversion):
   - a file changed by one 5-file Session and one 60-file Session (A2.1): history must show 2, hotspots 1;
   - a project with more Sessions on one path than the related-work posting window (1,000) and the continuation window;
   - 2,001 pending outstanding items whose related item is the oldest (A2.6);
   - a Session whose `changed_files_json` is invalid JSON, one that is JSON `null`, one with a duplicate key, one over the size cap (G4);
   - two Sessions whose paths differ only by case and by separator (A2.3);
   - a Knowledge page section that cites a voided Session, a Session of another project, and a Session that does not exist (#571/#567);
   - a path search whose only route goes through a saved Session link (#616 root fix);
   - a non-canonical `completed_at` (offset form) at a day edge (G1).
3. Equivalence cases added with `branch` = `base`: `voidImpact`, `relatedOutstanding`, `search (field coverage)`, `refs (who cites X)`; all must report equal or the exact pending counts.
4. Scale bench cases added: `import (S bundle, triggers on)`, `import (M bundle)`, `projections.rebuild`, `finalize.catchUp`, `relatedOutstanding`, `voidImpact`. Session text search case exists from Phase 1 (A1.5).
5. Two-zone run (G1): `test:equivalence` and the projector tests gain a `TZ=Asia/Taipei` pass in CI.
6. **Design pass for `session_adjacency`** (D2-10): settle the six open points of 3.10 in writing, the lag contract first, and write the same-instant, the two query-scope (r6b: other project; after the range's end) and the three-batch cases of 3.10 as failing tests, with the L measurements they name, and have the result reviewed before P2-5A starts. W fixture additions for it: a Session with links to a voided Session, to a Session of a paused project, and to a Session of another tracked project; a project with more linked Sessions than one projector batch; a Session with more links than one projector batch.
7. Record the path-search baseline of the Phase 1 C4 gate (`c4-gate.md`, item 2) as the "before" of P2-6e, add the path-identity and rename cases of P2-6 (e) step 1 to W with their counts, and confirm the held-out query set defined there is untouched.
8. **Framework contract before code** (r5, r6: `first_revision`, walk `inputs`, the projection progress token and its event): the one projector rule, the "current" query, the walk and the progress mechanism of 3.4 (including the idle check and the idle-rediscovery case) are reviewed as text, together with the toy-projection tests of P2-3 step 3 written as failing cases first.
9. **Schedule contract for the framework tests** (external review 2026-12-04, `review-gemini-p2.md`). Reviewed as text together with step 8; the code is P2-3 step 5. No new framework: the equality harness gains a seeded schedule next to its scripted history, and the copies of the seeded generator in `tests/` (seven today) become one helper.
   - **Seam.** Every unit of progress is one synchronous call with no timer and no clock inside: a slice is `catchUp(db, { maxEntities, budgetMs: Infinity })`, and the progress owner keeps its state (last `data_version` seen, retry after a busy lock, work left) on an object that a test can create, drop (a process restart) and step. Timers only call that step. This is the only part that constrains product code, and it is the shape 3.4 already has.
   - **Events**, drawn by a seeded generator over several connections of one process: a fact write through the store API (the steps of the standard history in random order, plus the projection's retarget case); one step of owner A or owner B with `maxEntities` 1–3; a second connection takes and later releases the write lock, so the slice gets a real `SQLITE_BUSY` (nothing is simulated); an owner is dropped and created again; a failure injected inside a batch (rollback); reset and rebuild; for a second registered projection: disabled, and a higher stored version.
   - **After every event, in one read snapshot:** if the projection reports current, its tables equal the derivation of every entity in that snapshot, as sorted canonical rows (no hash); `last_revision` never moves back outside a reset and never exceeds `data_revision`.
   - **At the end:** with the lock released and no further write, the projection becomes current within a counted number of steps (this is the lost-wake-up test); its tables equal reset plus rebuild; the queue holds one row per live entity; every aggregate kept through `onDifference` equals the aggregate of the rows.
   - **Work bounds, counted in the same schedule. They take the place of millisecond thresholds:** (a) rows written, VM steps (Node 26 leg) and WAL bytes of one slice are at most the bound the projection declares for its largest indivisible unit, times `maxEntities`, and an entity above that bound is seen to go through a walk; (b) fairness: for each projection, a change with k unapplied changes ahead of it is applied within 2 × ⌈(k + 1) / maxEntities⌉ slices of that projection that completed at least one unit, whatever is written after it and whatever any other projection does (including not moving at all); (c) freshness: after a commit of n changes by another connection, an idle owner is current after one step plus ⌈n / maxEntities⌉ slices, and after a commit of its own with no timer at all. Lock time, event-loop delay and commit-to-visible in milliseconds are reported by P2-10 and are not gates.
   - **Oracle.** Only the toy projection of P2-3 step 3 has one (a few lines over the fact rows, no join). No second derivation of a real projection is kept: a defect shared by incremental and rebuild stays with the hand-written ledger numbers (P2-0 review, 5c) and the shadow comparison (P2-11).
   - **Seeds.** A fixed list on every push, so CI is deterministic; the scheduled run adds one fresh seed and prints it; a seed that fails joins the list with the defect it found. Cases that need a long exact order (the named cases of P2-3 steps 3–4 and of 3.10) stay scripted.
   - Each projection registers in the harness in its own task (P2-4, P2-5, P2-5A, P2-8).
   - Measured on a toy projector written to 3.2 and 3.4 (`S/p2g/chaos-probe.mjs`, 200 seeds × 120 events, 2.6 s): of ten planted defects, the end-state comparison "incremental = rebuild" missed "current ignores an unfinished walk" (caught only by the per-event check) and most runs of "a busy slice forgets to retry" (20 of 28 caught only by the liveness check); an independent oracle was the only check to catch a defect in the shared derivation, and nothing else; three defects (checkpoint set past the batch, reclaim past the checkpoint, writing by the queue's `op`) were caught by the seeded schedule and not by the scripted cases; one (a walk that does not restart) was caught by a script every time and by 0.4 % of seeds, and only by the script "pause, resume in the middle of the walk, then no further write": "pause, resume, pause" hid it, because the last pause starts a new walk.
10. **Decision rules before measurement** (same review). P2-10 decides two things from paired measurements; the rule for each is written here first, in work units, so that the measurement cannot choose its own threshold. Worker thread (D2-3): the sweep stays on the request thread while one slice (declared unit bound × `maxEntities`, in VM steps and rows written) is no larger than one `finalizeSession` transaction at L, which that thread already runs synchronously; above it, lower the unit bound first and move to a worker only if that fails. Idle-check interval: derived from the end-to-end objective of "writer gone, Web open", together with the API's change poll (2 s today). The millisecond pairs of P2-10 (iii) confirm the rule; they do not set it.

Acceptance: CI green with the new cases pending; baseline numbers for the new bench cases recorded from the CI runner.

**Read rule (Codex review 2026-12-08, advice-codex-p2proj.md §3).** A hot-path join does not rely on `CROSS JOIN` to choose an index: `CROSS JOIN` fixes only the loop order, and measured on SQLite 3.54.1 (the one bundled with Node 24.22.3 and 26.14.0) a unique-key lookup on the inner table fell back to a full scan when only `sqlite_stat1` changed (12–16 → 80,011 VM steps). Either every joined table names its index (`throughIndex` / `byIdList`), or the statement is driven by a bounded candidate set whose filter and cursor columns are in the index key; a lookup by rowid, which has no index to name, is a per-row scalar sub-select. Every projection reader registers its indexes in `NAMED_READ_INDEXES`. The contracts stat-state set gains `real-seed` (a real `ANALYZE` taken at 3 Sessions, applied to the large file), and each covered read is asserted on first page, deep page, no hit and prefix exclusion, on plan and VM steps together (a plan line alone is not a cost assertion). A source scan fails on a `CROSS JOIN` whose joined table is not named, unless the site is on an allow-list with a reason; the allow-list only shrinks. The existing reads that break this rule are fixed before the Phase 1 exit (stream 丁), not here.

**Size and rebuild budgets first (Codex review 2026-12-08).** Before any projector code, P2-0 measures at L, with the real DDL, the row width of `session_paths` + `record_refs` + `path_stats` and the cold build time. A 1/5-scale stand-in suggested about 1.9 GiB for the three tables (budget: ≤ 20% of the L file) and a cold build far above 60 s. If either budget cannot be met, the budget or the table shape changes before P2-1.

### P2-1 Table descriptor (G6)

Files: `packages/core/src/table-descriptors.ts` (new), `tests/core/table-descriptors.test.ts` (new), `tests/storage/table-descriptor-parity.test.ts` (new).

1. Describe all existing tables (the 34 project-data tables and the local ones).
2. Parity test against the live schema: every table and column of a freshly migrated database has a descriptor entry and vice versa (`PRAGMA table_info`).
3. Parity tests against each hand-kept list (export columns, import defaults, planner columns, redaction, deletion order, `NOT_PROJECT_DATA`). The lists stay.
4. `changes` filled for every project-data table; a test asserts each `idColumn`/`projectColumn` exists and is the right foreign key.

Acceptance: adding a column in a scratch migration without a descriptor entry fails exactly one test with a message naming the table and the column.

### P2-2 Live-Session predicate (A2.8)

Files: `packages/storage/src/query/validity.ts` (new), `tests/storage/validity.test.ts` (new).

1. The SQL and the in-memory function, with the table-driven agreement test (voided × in-progress × audience).
2. An inventory in the test file of every place that re-implements the rule today (voided, `in_progress`, completed-after-request), as a ratchet list like the window registry: the list may only shrink. Phase 2 converts the readers it touches; the rest are converted in Phases 3–4.

No reader changes in this task.

### P2-3 Change queue and projector framework

Files: the Phase 2 migration in `schema-migrations.ts` (new entry, append-only), `packages/storage/src/projector/*` (new), `store.ts` (wiring only), `tests/storage/record-changes.test.ts`, `tests/storage/projector.test.ts`, `tests/storage/projector-concurrency.test.ts` (new).

Steps, one commit each:

1. **Migration**: `record_changes`, `projection_state`, `projection_skips`; drop `trg_data_revision_*` and Phase 1's `trg_stamp_*`, and create `trg_change_*` from the descriptor (D2-1, shape in 3.2). On stamped tables the new trigger also writes the stamps, and its update form keeps Phase 1's derived guard "no stamp column changed" (3.2). The `BEFORE` guards and the stamp columns are not touched. No data is copied. Upgrade sample from the previous schema per backend skill §4. The migration must run inside the existing migration lock in well under the 30 s limit at L (measured, with a second process waiting — the Phase 1 two-process test is reused). Tables of kind `projection` and `queue` and the `trg_change_*` triggers are created and changed only by a numbered migration: none is in `DATABASE_SCHEMA`, and no open-time step restores them.
2. **Trigger tests** (section 3.2 list): cascade delete, import transaction, `db:redact`, `INSERT OR REPLACE`, re-parenting, two-entity tables, per-row revisions, `data_revision` unchanged in meaning (the existing cache tests pass untouched); for every stamped table: one counter step and one queue row per insert, the Phase 1 stamp invariant tests pass untouched, and the Phase 1 test "one counter step per Knowledge write across tables" passes untouched. Over the standard history, `MAX(COUNT(*))` of queue rows per `revision` is at most the bound the descriptor gives (the most entities one firing records).
3. **Framework** with a test-only toy projection (a reference projection: one row per "X cites Y", with a dependent counter per Y through `onDifference`): the one rule, including: an entity queued without a real change writes nothing; **P → Q → R** (P cites Q; before the projector runs P is changed to cite R, and Q is deleted): the P → Q row is gone, Q's counter is gone, result equals rebuild; delete and re-create of the same id before the projector runs; a projector that only saw the queue's last `op` cannot pass these. Then: batches, checkpoint, idempotence, full build with resume after a kill between batches, version up and down (G5c), reset, skip recording. The scripted cases T1–T8 of `advice-ext-p20.md` 1.4 (two registered toy projections, `maxEntities` 1): compaction, an entity rewritten between slices, the slow projection halted in five ways, two rows of one revision, a budget stop inside a batch, a failure inside a batch, a walk, the fairness count. Each names the wrong implementation that must fail it; "read by `first_revision`", "one row per slice" and "checkpoint = last row read" also join the planted defects of the seeded schedule. Tests I1–I8 of `advice-codex-p2proj.md` §4 (build/switch, same-transaction deletion in every state, one read transaction, cursors across paths), each paired with the wrong implementation that must fail it. A read runs its state check, current check and all data statements in one read transaction.
   Case Z1 (zero difference): change a fact column the toy projection does not read. Writes to the projection's tables, counted by TEMP triggers the test installs on them (not by `ApplyResult.rowsWritten`), are 0; `last_revision` equals the revision of that change; the projection is current; the progress token differs from its value before the slice; a client that read `pending` between the write and the slice receives `projections-changed`. Wrong implementations that must fail: the checkpoint is written only when rows were written; the token is a function of the projection's rows; the event is published only when `rowsWritten > 0`; unchanged rows are deleted and inserted again.
   Case E1 (declared types are complete): for every registered projection, `entityTypes` equals the set of `changes[].type` over the descriptor tables whose `projectedBy` names it. Wrong implementation that must fail: a projection that reads a table and omits its entity type (its checkpoint passes that type's rows and it reports current with rows that differ from `derive`).
   Reclaim cases R1–R7, two registries over one file ("old" registers F only, "new" registers F and S; `maxEntities` 1), each with the wrong implementation that must fail it:
   - R1 unknown row: old deletes X permanently, sweeps F to current, reclaims; new then sweeps. X's queue row survives old's reclaim; after new's sweep S has no row of X, and the queue holds one row per live entity. Wrong: the bound is taken from the registry of the running build (S reports current with X's rows).
   - R2 higher version under another key: F stored at the new build's version, whose rows carry the owner in a form old's key columns do not match. Same steps, same expectation. Wrong: the bound leaves out projections this build cannot write.
   - R3 disabled returns through reset: S disabled and unknown to old; old deletes X; reclaim proceeds (expected); new enables S. No row of X. Wrong: the build runs over the rows S had.
   - R4 foreign types: F consumes type a, S type b. (a) One a entity, then 100 b entities created and permanently deleted; five rounds. At rest both are current and the queue holds 1 row. Wrong: a batch reads only its own entity types (101 rows). (b) Above F's checkpoint the queue holds b1, b2, b3, then a. After F's first slice its checkpoint is b1's revision and F is not current; F is current after its fourth slice, with a's rows equal to `derive`. Wrong: a slice that ran no rule sets the checkpoint to the queue's highest revision or to `data_revision` (F reports current after one slice with a not applied).
   - R5 gate: another connection adds a table and a migration row above this build's. A permanent deletion, a sweep slice, a walk batch and a reclaim of this build each fail with `DatabaseSchemaChangedError` and `total_changes()` does not move, on every connection the projector writes through (today the store's; a worker connection joins this case in the commit that introduces it); a new open is refused. `db:redact --apply` and `db:maintain` as child processes are refused with `DATABASE_SCHEMA_VERSION_TOO_NEW`, with no row changed and no backup written (`old-writer-barrier.test.ts` case 5). Static half: no descriptor table of kind `projection` or `queue` and no `trg_change_*` trigger is among the objects `DATABASE_SCHEMA` creates.
   - R6 retired projection: a `projection_state` row no build runs holds the bound and `doctor` names it; after the migration that deletes the row, reclaim drains.
   - R7 building holder: S is `building` with its cursor past X when old deletes X; X's queue row is held at `build_from`; after new finishes the build and catches up, S has no row of X.
   T3 (b) is no longer "today's behaviour until decided": it is the R2 expectation.
4. **Progress** (3.4). First, in `projector-concurrency.test.ts`, with real child processes (the `old-writer-barrier` worker): (i) while a child holds `BEGIN IMMEDIATE`, a slice returns busy at once, the checkpoint does not move, and the child's commit succeeds; (ii) two children run slices over one queue: every revision group is applied exactly once and the units of both add up to the queue rows; (iii) a slice commits while another process holds a read snapshot, and that snapshot's state and rows agree. Wrong implementations that must fail: a slice that waits for the lock; a checkpoint read before `BEGIN IMMEDIATE`. The worker thread of D2-3 is not built for these; it is decided in P2-10. Then: the sweep's three triggers each alone bring a projection to current — after-commit; start-up with work left by a killed process; the timer after a foreign commit with no read and no local write (every long-lived process is idle with an empty queue; a second process commits and exits before its own wake-up runs; no read and no local write follows): the projection becomes current by itself, and the test records commit-to-visible latency against the idle-check interval. "Current" under change: a fact changes between two batches for an entity already processed and for one not yet reached; a fact changes during a full build behind and ahead of the build cursor; in each case the projection is not reported current until that change is applied, and the final rows equal a rebuild made from the facts at the same point. Fair order: a quiet project's single change is applied while another project writes continuously. Then the modes: `after-write` through `runAfterImmediateTransaction`; `read` with zero wait (G3 test with a second process holding `BEGIN IMMEDIATE` for 6 s; the read finishes in its normal time and reports `pending`); read-only connection; `DatabaseSchemaChangedError`; `background` slicing (a request issued during a long catch-up is served between slices).
5. **Incremental = rebuild harness** — `tests/helpers/projection-equality.ts`: given a projection and a scripted history, compare the tables after incremental maintenance with the tables after `resetProjections` + `rebuildProjections`, as sorted canonical rows. The standard history is used by every projection from now on, and each projection supplies its own instance of the **retarget case** (its P → Q → R: the entity stops referring to one thing and refers to another, with several changes compacted into one queue row, and the old target deleted): create, edit, void, restore, complete an open record in place, re-finalize with fewer files, link, unlink, import (both paths, G2), import of an older row, permanent deletion, import after permanent deletion (item 41), project paused and resumed, project root moved, `db:redact`, a migration that skips `data_revision` followed by reset (G5b). It runs under two zones (G1).
   Each projection registers one `unrelatedWrite`: a store call that changes a fact column it does not read (for `session_paths`, `record_refs` and `session_adjacency`: a Session's title). Z1 runs for it. Each projection's retarget case also states its expected rows literally, written by hand.
   Case Z2: with a Knowledge page whose position is set, finalize a Session that completes after that position and has no changed files, no links and no issue reference. TEMP-trigger write counts on `session_paths`, `path_stats`, `record_refs` and `session_adjacency` are 0; each of their checkpoints moves past the Session's revision; the page's `newSessionCount` goes 0 → 1 in the first read after the commit, before any slice runs, and again with those projections `disabled`. In Phase 2 that count is a fact read; it must not depend on a projection being current.
6. `doctor` section and `projections rebuild` CLI command.

Acceptance: all of the above; `finalizeSession` transaction p90 at S and M within 1.25 × of the Phase 1 end value with the triggers on and no projection registered (this isolates the trigger cost).

### P2-4 `session_paths` and `path_stats`

Files: migration (same floating entry), `packages/core/src/path-key.ts` (new), `packages/storage/src/projector/session-paths.ts` (new), tests.

1. **Inventory first**: what today's `search_paths` Session rows, `related_work_paths` and `later-change-index.ts` each contain (which paths, which weights, which Sessions are left out, how renames are stored in `changed_file_changes_json`). The result fixes the `role` values and the ledger entries. Write it into `docs/releases/1.8.0-notes.md`.
2. `pathExact()` and `pathKey()` in core with a table test: separators, `./`, `//`, trailing slash, `..` (not resolved), case, NFC/NFD (one key, two spellings), `İ` (U+0130: a key exists, differs from `i`), a stored name ending in `:12` (kept), a Windows 8.3-looking name (left alone — it is a different string, the repair stays where it is today), non-ASCII. Properties: `pathKey` is idempotent; the directory key cut from `pathKey(p)` equals `pathKey` of the directory. A project-root prefix is removed segment by segment through `pathKey`, never by an offset taken from a lowered string. A test asserts the function source has no reference to `process.platform` or `path.sep`, and a platform-forced run (`win32` and `posix` code paths of the surrounding normaliser) gives identical rows (A2.3).
3. The projection: one parser for `changed_files_json`, `changed_file_changes_json` and the verification status (G4); canonical instant (G1); the four bad shapes produce skips, never a throw; `file_count` on every row; `voided`/`in_progress` inputs.
4. `path_stats` through `onDifference`, in the same transaction.
5. Incremental = rebuild with the standard history, plus: a Session re-finalized from 5 to 60 files and back; a rename chain; two Sessions on the newest instant of a path (so `last_changed_at` recomputation is exercised).
6. Bench: catch-up for a 200-file Session; rebuild at L; file size.

Acceptance: equality harness green in two zones; rebuild within the 60 s share; nothing reads the tables yet.

### P2-5 `record_refs`

Files: migration, `packages/storage/src/projector/record-refs.ts` (new), tests.

1. **Inventory first**: every stored reference — Knowledge source Session, page section sources (`sections_json`, including the hidden per-section baseline, A2.4), report summary sources, candidate source Sessions, feedback Sessions, `session_links`, `supersedes_id`, outstanding item source and resolving Sessions, issue numbers. One row per column in the notes; each maps to a role. `session_links` maps to the two link roles for "who refers to this Session" only (3.8); link reading goes to P2-5A.
2. The projection, one parser (G4), with `dst_seen_version` where the fact row carries a baseline.
3. Incremental = rebuild with the standard history, plus: a page saved with a section citing a Session missing from its top-level list (item 8); an import that brings a target after its source; a Session moved to another project by a root remap.
4. A reader-facing helper `refsTo(db, dstType, dstId, options)` returning a keyset page (uses the Phase 0 keyset helper; immutable key `(src_type, src_id, role, slot)`).

### P2-5A `session_adjacency` (D2-10)

Files: migration, `packages/storage/src/projector/session-adjacency.ts` (new), `packages/storage/src/query/link-candidates.ts` (the shared reader gains the projection as its source), tests. Starts only after the design pass of P2-0 step 6 is reviewed.

1. The projection as in 3.10: `derive` for one link, `sourceKeys` on `link_id`, `expand` and `inputsOf` for the Session and the project (the walk itself is the framework's); the `session_link` entity in the change descriptor; the reader's lag table of 3.10.
2. Incremental = rebuild with the standard history, plus: link, unlink, void and restore of either end, an open record completed in place, a neighbour whose `completed_at` changes, an import that brings the neighbour after the link, a project paused and resumed, a project paused, resumed and paused again inside one walk, a project removed.
3. Every test listed in 3.10 (shadow equality, same instant, project walk, fast status changes, high-degree Session in three batches, links during a walk, path search under lag, pending becomes current, lock time).
4. The shared reader reads the projection when `ready` and the Phase 1 statements otherwise (D2-2). The Phase 1 meters stay on the legacy path only.

Acceptance: equality and shadow equality green under two zones; `adjacency.projectStatus` and `adjacency.highDegreeVoid` at L within the projector's batch budget per slice and reported in total, with the `finalizeSession` lock time measured while each runs; write cost of a link insert reported (P2-10).

### P2-6 Convert the path readers

Order chosen so that each step removes a known violation and can be reviewed alone. For each: reader reads the projection when `ready`; otherwise the legacy path (D2-2); completeness through `projectionCompleteness`; equivalence case switched to the new path; ledger entry with exact W counts; scale known-violation entry removed.

| Step | Reader | From → to | Closes / removes |
| --- | --- | --- | --- |
| a | File history (hot, cold), including totals | `search_paths` + per-call scans → `session_paths` keyset in the cursor's own order (MF5: `(completed_at, walk_seq)`), so the index is `(project_id, path_key, completed_at DESC, session_walk_seq DESC)` over the rows the list shows; totals by an index-only count on the same prefix. **Acceptance (r7), four cases measured separately, VM steps with a fixed limit of 2:** first page; continuation on a hot path at 1,000 and 20,000 Sessions (today about 83 thousand → 1.48 million); a deep page; 10 exact matches with 1,000 and 20,000 other paths of the same basename (today about 5,900 → 101,000). None may grow between the two sizes, and the joined pages equal a reference list | #658, #637; `fileHistory` violations |
| b | Hotspots all time | full aggregation → `path_stats` ranked read (per project, merged) | #658; `hotspots (all time)` violation (15 s at L today) |
| c | Hotspots date range and directory grouping | Session-driven join over `search_paths` → range aggregation over `session_paths` (D2-5) | `hotspots (date range)` violation, or a measured, stated remainder |
| d | Graph: file nodes, changed-file edges, co-change, and the bounded graph of `includeDerived` | `json_each` over `changed_files_json` → `session_paths`; paging is already keyset since Phase 1 (graph cursor version 3, #649; Sessions anchor the page, links via the shared batched reader); this step replaces only the file-node and co-change reads; no row count that grows with the project; derived (co-change) edges for a path search come from `session_paths` ranges instead of a graph of the newest 200 Sessions | #592, #572; graph growth violations; `graph.sessionsPerProject` and `graph.pathDerived` windows removed |
| e | Graph path search | **Keep the Phase 1 F2 search** (bidirectional, level-synchronous, the proof rule, the `partial` shape, its tests and `test:path-search-mutants`). Replace only the candidate sources: file → Sessions becomes a `session_paths` range counted on the candidate meter; Session ↔ Session becomes `session_adjacency`. Delete `maxScannedSessions`, the scan cost accounting and the window `graph.pathSearch.scan`. **`graph.pathSearch` (`maxEdges`) is kept**; its value is derived here (D2-12) | #616 root fix stays fixed; `graph.pathSearch.scan` window removed; the two path-search known violations (growth, rows at L) removed separately |
| f | Related work postings | `related_work_paths` (≤ 20-file Sessions only, window 1,000) → `session_paths` with `file_count <= BROAD_SESSION_FILES`; continuation by keyset | `relatedWork.postings`, `search.continuation` windows |
| g | Later-change lookups used by staleness | per-call index build → index seeks on `session_paths` (the staleness *state* stays read-time until Phase 3; only its input source changes) | item 2 of the audit; keeps Phase 3 small No count of Sessions is taken from `session_paths` or `record_refs`: a Session without files or references has no row there. Case Z2 is the regression. |

**Both modes (#592).** The four cases are measured for `key` and for `exact`, plus: 10 Sessions of a rare spelling with 1,000 and 20,000 Sessions of the other spelling. Regression list: `advice-ext-p20.md` 2.4.

For (c) the truth query and the reader both take the zone offset as an input (G1): the reader's public input stays a calendar date, and the layer that turns it into two instants is the one place that knows the zone.

Acceptance per step: equivalence W/S/M zero forbidden, exact ledger counts; rows at L inside the step's `READ_BUDGETS` entry; `p90(L) ≤ 3 × max(p90(S), 2 ms)`; no regression elsewhere (`scale-compare.mjs`).

Additional acceptance for (e), in two steps that are accepted separately. The baseline and both query sets come from `c4-gate.md` (item 2).

**Step 1 — the reverse lookup, with the budget unchanged** (candidates 1,000), same endpoints, same scope, same data, same seed:

1. Answers, proof coverage and cost before (the C4 baseline) and after. Report the five outcome counts, the partial reasons, candidates, SQL rows, p90, and latency for all requests and for the complete subset.
2. Wrong `complete` answers: zero, against the independent search. `pnpm run test:path-search-mutants` passes.
3. **Path identity.** Today's file → Sessions lookup compares the raw path for equality (`graph-path-search.ts`, the file reverse lookup); `session_paths` is keyed by `path_key` (D2-6). Cases added to W with exact counts in the ledger:
   - two Sessions that changed the same file spelled with different case, and with different separators: they meet at one file node after the conversion; before it they did not. This is a `path_key` ledger class, not a regression;
   - a rename: a Session that records the old and the new path. State which file nodes it is an edge of, and prove it is the same set in both directions.
4. **Edge symmetry**, as a property test over W: for every Session `s` and file `f`, `f` is in "files of `s`" exactly when `s` is in "Sessions of `f`", and both sides name the file node by the same key. A bidirectional search is only correct if the two frontiers can meet on one node identity.
5. Remove the growth exception and the L rows exception separately; for each, confirm answer and proof quality hold. If a case got faster by returning `partial` earlier, report the change in completion rate.

**Step 2 — the budget, only after step 1 is accepted:**

6. On the fixed set, sweep a few values of `maxEdges` and measure how many more answers each proves and at what cost (candidates, rows, p90). `session_adjacency` removes invalid candidates, but the valid edges of a high-degree node still count against the budget, so the high-degree group is reported on its own.
7. Choose the value from that curve. If the budget is rarely hit at the current value, that is the derivation and the value stays.
8. Validate the chosen value **once** on the held-out set. The held-out set is not used to choose it (the r4 review says "calibrate on the held-out set"; calibrating there would leave nothing to validate with).
9. Record the derivation in the registry entry of `graph.pathSearch`. The budget stays a server decision, not a request input.

### P2-7 Convert the reference readers

| Step | Reader | Change | Closes |
| --- | --- | --- | --- |
| a | "Who cites this Session / Knowledge" and the void impact preview | scans of JSON columns → `refsTo` pages with exact totals from an index count | #571, #567 |
| b | Session links in graph, timeline, links page and context supplements | The shared relation-keyed reader of Phase 1 reads `session_adjacency` (P2-5A) instead of `session_links` plus read-time checks. One definition of direction and of validity. **Not** through `record_refs` roles: they have no walk order and keep invalid targets. For the timeline, a Session's link rows are the anchor range of 3.10 with the request's scope in its key, in `(neighbour_start_key, link_walk_seq)` order: the `timeline.stream` cursor becomes version 4 | #651 follow-up; `context.supplementLinks` window; the links page's `work_budget` pages; the timeline's passed-over `related` links |
| c | Related outstanding items at finalize (A2.6) | 2,000-row window + JS scoring → candidates from `outstanding_items.source_session_id → session_paths` (shared paths) and shared `issue` references in `record_refs`, then the existing scoring on that bounded set | `outstanding.relatedPending` window; item 18 |
| d | Page/report source lists (item 8) | the top-level source list becomes derived from `record_refs`; the save-time check stays | — No count of Sessions is taken from `session_paths` or `record_refs`: a Session without files or references has no row there. Case Z2 is the regression. |

Step (c) changes which items are found (the old SQL prefilter dropped rows — audit item 18). Its ledger entry is `old_dropped` with a truth query that scores **all** pending items by brute force; the exact W count is fixed in P2-0.

### P2-8 Search on the framework; Session text search

1. `search` projection replaces `syncIndex`; `search_dirty` triggers removed; `SEARCH_FIELDS` and its coverage test (#527, #638, #582). Equivalence: `recall`, `relatedWork`, `knowledge.search.compact`, `sessions.list (query)` equal, with ledger entries only for fields that were not indexed before (each with its issue).
2. A token-rule or field change is now a `version` bump of the projection (G5a). The test: bump the version in a scratch build, open the database, the projection rebuilds and the old build beside it stops writing it (G5c, two builds through the base-ref mechanism).
3. Recall's path ranking moves from `search_paths` Session rows to `session_paths`, last, behind its own equivalence case and `pnpm test:retrieval-quality` (hit@5 and MRR not lower than base).
4. **Conditional (A2.7)**: only if the Phase 1 bench case "Sessions list with a query that matches nothing" grows more than 3× from S to L. Then: an FTS5 trigram projection over Session title and summary (`session_text_fts`, `tokenize = 'trigram'`), used to find candidates for queries of three or more characters, with the existing `instr` check kept as the final filter on the candidate rows only; shorter queries keep the scan under its caps and report `partial` when capped (A1.3). The ledger must show zero `new_dropped` against the substring truth — substring semantics are the reason FTS was rejected before. If the case does not grow, this step is skipped and the notes say so with the numbers.

### P2-9 Lifecycle integration

1. Permanent deletion (project, Session, page): projection rows removed in the same transaction; test by counting rows per projection for the deleted IDs (zero) and by the equality harness after deletion and after import-after-deletion. Also with a second registry that lacks one projection, and with one projection stored at a higher version (R1, R2 through the real projections).
2. `db:redact`: rebuilds projections with `copiesText`; test that a redacted value appears in no projection table (search by a synthetic marker string).
3. `db:restore` and restore preview: reset and rebuild; the preview connection is read-only and never catches up.
4. Import (both paths, G2): catch-up in the child before it exits (A2.10); the API process is not blocked longer than today (existing 20 s import gate and the API-blocked measurement unchanged); the confirmed plan equals the executed plan (item 38) with triggers on.
5. Export: projection and queue tables are absent from the export, and the export of a database is byte-identical before and after a rebuild (they are not project data).
6. Read-only database file, disk full, schema gate: reads work, report `pending` where a projection is behind, and write nothing.
7. Migration rule G5b and its walking test.

### P2-10 Several processes, write cost, checkpoint policy (A2.10, A2.12)

1. WAL stress test (`tests/stress/`): every writer role runs the sweep as a real process would (after-commit, start-up, timer); one role runs nothing but the sweep. Existing gates unchanged: write `BUSY` ≤ max(5, 2 %), readers 0, exactly-once, SIGKILL in the middle of a batch leaves the projection all-or-nothing for that batch. New assertions: after the run and a final catch-up, every projection equals its rebuild; no projection batch was applied twice (count of applied revisions).
2. Measure on the three platforms: `finalizeSession` lock time, catch-up time, WAL size high-water mark, and on Windows the checkpoint stalls with the existing timing probe.
2a. **Freshness measurements** (3.4), each reported separately per load profile: read p90/p95; commit-to-visible latency; age of the oldest unprocessed change (maximum over the run); write-lock wait of foreground writes; event-loop delay of the process running the sweep. Load profiles:
   - a writer that holds the lock for 2 s (a long transaction);
   - continuous writes from several processes;
   - idle rediscovery: every long-lived process has been idle with an empty queue; another process commits and exits (and, as a second variant, is killed) before its sweep; no read follows. Commit-to-visible is recorded; it must be bounded by the idle-check interval plus one slice;
   - a quiet project with one change while another project writes continuously, and while a walk and a full build run.
   - an import in progress (the S bundle): the import child holds long write transactions and sweeps only before it exits;
   - writers that never sweep (CLI writers), with one process that does nothing but sweep.
   - process composition, each as real processes and crossed with the write profiles above: one MCP only with the API never started; N MCP; API + MCP; the API exiting midway (killed and clean). For "one MCP only" and "API exits midway", `pending → current` is reached by the remaining owners alone within the same counted bound as the single-owner control.
   Derived count: lock attempts per completed unit (slices attempted / units applied), per profile and per owner count; it must not grow with owner count while units applied per second stays flat or falls. Jitter is not built. It is tried only if, in a multi-owner profile, both hold: `pending → current` is worse than the single-owner control in counted slices, and the `BUSY` holders are other sweep slices (or attempts per unit grow with owner count without progress). If tried: independent per process; bounded (≤ the idle interval, so the staleness bound becomes interval + J + one slice); seed injectable; applied to retry and idle ticks only, never to an owner's own after-commit wake-up; continuous wake-ups do not reset a scheduled attempt; one MCP alone still catches up with the API absent; reported as a paired run with the switch on and off.
   Per process role and per projection, counted: sweep slices attempted, succeeded, skipped on `SQLITE_BUSY`, and the longest run of skips; units per successful slice; the backlog as `data_revision − MIN(first_revision)` sampled by a read-only observer; units drained per foreground commit. In milliseconds, reported only: the sweep transaction from the return of `BEGIN IMMEDIATE` to the return of `COMMIT`, with the WAL size before and after the commit; the same for foreground writes, plus their wait for the lock. Every profile runs with and without projection progress, in alternating order, and the pair is reported. Gates stay counts and equalities: exactly-once, equal to rebuild, current within the counted steps after the load stops, the existing writer `BUSY` gate, and the foreground write transaction's own work (rows, VM steps, WAL bytes) differing between the pair by the queue upsert only. No entity-count constant and no millisecond value is a gate. A foreground yield is not built; it is tried, behind a switch and against the control, only if the never-sweeping-writers profile shows zero successful slices over more attempts than bound (b) allows.
   Acceptance is not a fixed number: (i) in every profile the oldest unprocessed change stops growing once the load stops and reaches zero without any read; (ii) in the quiet-project profile its change is not behind changes with a higher revision, and within the slice count of P2-0 step 9 (b); (iii) the event-loop delay **and the request latency (p90/p95 of requests served by the same process)** with the sweep on the request thread are reported next to the same run with the sweep in a worker thread, and D2-3's open choice is made on those pairs. The zero-wait lock removes only the wait: the synchronous work of a slice after the lock is taken still holds the thread it runs on, which is exactly what this pair measures; (iv) the freshness objective and the timer interval are then written down from these numbers, with the load profile they hold for; (v) **pending to current with no fact write** (3.4 progress token): an open Web page that read `pending` shows the current result after another process caught up, with no later fact write, refocus or manual refresh, and the time from the checkpoint commit to the page's re-read is recorded; (vi) the three-batch high-degree case of 3.10 passes under the multi-process load, with `MIN(first_revision)` reported as the oldest wait; (vii) **query scope** (r6b): the two groups of 3.10 at L, 1,000 and 20,000 failing neighbours: VM steps and the joined continuation order are reported in one table, and the commit that removes the timeline's candidate budget is named after it.
3. **Checkpoint decision**, written into the notes before Phase 3 starts. Starting position: automatic checkpoints stay `PASSIVE`; the lock-hold bound has two layers as in 3.4 (each projection declares a maximum row count per indivisible unit, larger units go through the batched path; the time budget is checked only between units), so no entity-count constant is set here; WAL size is bounded by `journal_size_limit` as adopted in #672, with no explicit checkpoint from an idle loop; `RESTART`/`TRUNCATE` only in `db:maintain`. Foreground cost is always reported against a control run with no projection progress (P2-0 review, item 4). Change this only on measured evidence.
4. Import with triggers on in the scale bench: S bundle within the existing 20 s gate, M reported; RSS unchanged within 10 %.
5. Start-up while another process holds the write lock (item 49): a process that cannot take the lock starts, serves reads with `pending`, and does not stay broken — test with the lock held for 6 s at start.

### P2-11 Shadow comparison and cut-over record

- `doctor` sample check per projection (from P2-3) run in CI on the S database after the bench: zero mismatches.
- A one-table section in the notes per converted reader: equivalence result (W/S/M), real-copy result, the commit that switched it, the legacy path kept as fallback and where it is removed (Phase 5).
- `WINDOW_REGISTRY`: entries removed by this phase are deleted, not marked; the registry test proves the constants are gone from the source.
- Ratchets: the `json_each` / `JSON.parse`-on-fact-column inventory (G4) is added as a test with an allowlist equal to today's remaining sites (139 `json_each` uses in 28 files at the start of Phase 2); it may only shrink, and no file under `projector/` is on it except the parsers.
- A shadow comparison of a legacy reader with its projection reader is judged only when both are read in one snapshot in which the projection is current and its stored version equals the code's. Otherwise the comparison is `pending`, neither equal nor different, and is repeated after a `maintenance` catch-up; a comparison still `pending` after that fails.
- Rebuild and reset report, at L: peak file size, WAL high-water mark, longest single lock hold, time from build start to `ready` under the continuous-write profile, and legacy-path read latency while building. Reset clears a projection by a truncate-form `DELETE` or DDL, or in slices, never by one keyed `DELETE` over the whole table (measured on the stand-in: 8.3 s of lock). The build batch size is set from the measured lock hold, not fixed in the plan.
- Dual generation is not built. It is tried only if the measured rebuild cannot meet read availability, and only when the old generation's rows can serve the new reader contract (after a version bump that changes what readers need they cannot, and a second generation buys nothing), for the most expensive projection only, decided no later than Phase 5. If tried: the inactive generation is a full consumer (holds reclaim, receives same-transaction deletions, same `derive`, same queue) or it does not exist; switching back applies the missing revisions in the switch transaction; one read uses one generation; a cursor is bound to its generation; clean-up is resumable.

### P2-12 Documentation and phase report

`docs/architecture.md` (projector, queue, the four rules G3–G5 and the time basis), `docs/testing.md` (new bench cases, two-zone run, projection equality harness), `.agents/skills/worklog-backend/SKILL.md` gets a short "Projections" section now (the full rewrite stays in Phase 5), `docs/releases/1.8.0-notes.md` phase section per `effectiveness-gate.md` ("What a phase report must contain"). User-facing docs are updated for the `pending` state the Web now shows (decided: surfaced; follow the worklog-ui and docs-writing skills for wording in zh-TW and English). P2-6/P2-7 therefore each include the Web change for their reader: a visible "still catching up" state with the marked value, and a refetch when the projection becomes current.

---

## 5. Order and dependencies

```
P2-0 ─► P2-1 ─► P2-3 ─► P2-4 ─► P2-6 a b c d e f g ─┐
          │       │                                  ├─► P2-9 ─► P2-10 ─► P2-11 ─► P2-12
          └─► P2-2 ┴─► P2-5 ─► P2-5A ─► P2-7 a b c d ─┤
                  └──────────► P2-8 1 2 3 (4) ───────┘
```

- P2-10 step 1 (stress role) can start as soon as P2-3 is in, and should: a concurrency defect in the framework is cheapest to find before readers depend on it.
- P2-6 (b) is the single largest visible gain (15 s → a ranked index read at L); do it right after (a) so E1 shows the effect early.
- P2-6 (e) depends on P2-5A (`session_adjacency`), not on `record_refs`. P2-7 (b) depends on P2-5A.
- P2-5A depends on the design pass of P2-0 step 6 and on P2-2 (the live predicate).
- Merges of `main` during the phase: the descriptor parity tests (P2-1) and the floating migration number are the two places that will need attention each time.

---

## 6. Effectiveness evidence for Phase 2

On top of E1–E4 as written:

| Evidence | Phase 2 specific |
| --- | --- |
| E1 | Before = Phase 1 end commit, after = Phase 2 end commit, both `[scale-l]` on CI. New rows: catch-up per Session, rebuild time, import with triggers, file size. `finalizeSession` transaction time is compared with and without catch-up |
| E2 | Every converted reader's case uses the projection path. Later-phase cases stay equal. The equality harness (incremental = rebuild) is reported as a table: projection × history step × zone → equal |
| E2 real copy | Also reports per projection: rows, skipped count by reason (numbers only), rebuild time, and the `doctor` sample mismatches (must be 0). A non-zero skip count on the real copy is expected to be small; each reason gets one sentence |
| E3 | Under the corrected rule (rows/bytes primary; time only above 5 ms with an A/A spread). Adds: upgrade time of the real copy, time until all projections are `ready`, and that reads were served during the build (legacy path) |
| E4 | Ten issues; `harness` kind only where agreed in P2-0 |
| Two builds | The G5c run: base-ref build (which has no projector) and the branch build on the same file — the base build must be refused by the schema gate for writes and must not corrupt the queue; a second *branch* build with a bumped projection version exercises the older-does-not-write rule In the bumped-version run the older build permanently deletes a Session and sweeps; the queue row is still there, and after the newer build sweeps, its projection has no row of that Session. |

A phase report that shows faster reads without the equality table is not accepted: speed from a projection that has drifted is the failure this redesign exists to prevent.

---

## 7. Risks specific to Phase 2

| Risk | Handling |
| --- | --- |
| Trigger cost on bulk writes (import: one upsert per row for a table with many child rows per Session) | The upsert is on a `WITHOUT ROWID` primary key and collapses to one row per entity; measured in P2-10 step 4. If the S import gate fails: the import disables nothing, but may set a session-local "bulk" flag (a temp table the trigger checks with `WHEN`) and record the touched entities once per batch itself — only as a measured fallback, because it reintroduces a write path that must remember something |
| A reader switched to a projection that silently lags | G3 marker; equality harness; `doctor` sample; the stress test's final equality check |
| First start after upgrade on a large database | D2-2 legacy path while `building`; build resumes after a kill; progress in `doctor`; E3 measures it on the real copy |
| Two builds with different projector versions (launcher swap, desktop App MCP beside a checkout MCP) | G5c rule and its two-build test |
| `path_key` differs from today's keys for some stored paths | Counted exactly on W and on the real copy as a ledger class; `path_exact` is the row identity and keeps every spelling, so nothing is lost and a rule change is a rebuild |
| Delta-maintained `path_stats` drifts | It is inside the equality harness like any projection; the `doctor` sample recomputes sampled paths from `session_paths` |
| Write amplification from five indexes on `session_paths` | Measured in P2-4; two of them are optional |
| Windows checkpoint stalls get worse with a second writer role | P2-10 measures before any Phase 3 projection is added; decision recorded |
| The descriptor parity tests make every merge of `main` fail | Intended: that is one message per new column instead of a missed list. Keep the descriptor file append-friendly (one table per block) |
| Legacy tables still written during the shadow period double the write cost | Their triggers are removed in P2-8/P2-6 as each reader leaves them (D2-8); the tables stay empty-growing-no-more until Phase 5 |
| `session_adjacency` stores a verdict (D2-10): a missed maintenance path shows a link that should be hidden, or hides a valid one | A row is owned by its link (constant work to derive); a Session or project change expands to links through one walk and reports `pending` meanwhile; shadow equality against the Phase 1 reader on W and on the real copy; `doctor` samples nodes and recomputes them from `session_links` |
| A status change of a large project, or a void of a high-degree Session, is more work than one batch | One re-derivation walk for both, tied to the entity's revision, restartable, bounded per slice by lock time; measured at L in P2-0 step 6. Meanwhile readers hide what is no longer eligible and report `pending` for what may be missing |
| Path search returns a proof from a projection that lacks edges | A proof is returned only when the search's own snapshot shows the projections complete for its scope (3.10); tested with an unfinished resume walk |
| The merged trigger double-fires on stamped tables, or misses a business update | The derived guard "no stamp column changed" is part of the generated shape, and a schema test finds every `AFTER UPDATE` trigger of a stamped table without it; the P2-3 trigger tests count counter steps and queue rows per insert |

---

## 8. Review checklist additions for the Phase 2 diff

In addition to §8 of `phase-0-1-plan.md` and the effectiveness gate:

- [ ] No reader parses a `*_json` fact column or uses `json_each` on a fact table in code touched by this phase; the G4 ratchet shrank.
- [ ] Every projection is in the equality harness with the standard history, under two zones, through both import paths.
- [ ] No projection stores a verdict that depends on a rule that may change without a version bump (live/dead, broad/narrow thresholds are inputs or part of the version).
- [ ] No stored local-day value (G1). Every date bucket is computed from instants at query time.
- [ ] A converted read path writes nothing besides the documented audit row; it reports `current` or `pending` from its own snapshot and never waits for the write lock.
- [ ] A walk restarts only when `inputsOf` changed; the queue keeps `first_revision`; the change token carries the projection progress token and the Web re-reads `pending` answers on its event.
- [ ] No projection has its own write logic: each supplies `derive`, `sourceKeys` (and `expand`, `onDifference` where needed). Nothing reads `record_changes.op` to decide what to write.
- [ ] Nothing waits for the write lock on the request thread on behalf of a projection; the sweep takes the lock zero-wait. No freshness number appears in code or docs without its measurement.
- [ ] `derive` cannot throw on stored data: the four bad shapes are tested per parser.
- [ ] Triggers are generated from the descriptor; no hand-written trigger for a project-data table remains. One generator writes the bump, the stamps and the queue row; `trg_stamp_*` is gone; `change_seq` is not read from `record_changes`.
- [ ] No reader of Session links decides validity by a join at read time once `session_adjacency` is `ready`; no `ReadMeter` remains on a converted link reader; the only verdict-storing projection is `session_adjacency`, and its exception text in 3.10 matches the code.
- [ ] Each new table is in the descriptor as `projection` or `queue`, absent from the export, handled by permanent deletion, `db:redact` and restore.
- [ ] Budgets: every converted reader has a `READ_BUDGETS` entry that is page-linear (the hotspot global merge names the project count as its constant).
- [ ] No known-violation entry added; Phase 2 entries removed; no existing limit raised.
- [ ] Stress test green on Linux, macOS, Windows with the projector role; checkpoint decision written down.
- [ ] The reclaim bound and `applied_through` are computed by one query over `projection_state`; no code path computes either from the registered definitions. A disabled projection is enabled only through reset.
- [ ] A checkpoint is set only to a revision the same transaction read (advance invariant 2); no code sets it from `data_revision` or from the queue's highest revision. Each projection's `entityTypes` equals what the descriptor's `projectedBy` gives (E1).
- [ ] MCP responses: `completeness` omitted when complete; size budgets unchanged; `pending` wording reviewed for Agents (what to do next: retry, or proceed with the marked value).

---

## 9. To re-check when Phase 1 closes

1. The Phase 1 end state of the graph (cursor shape, node kinds) — P2-6 (d) keeps the cursor contract and changes only the source.
2. Which `READ_BUDGETS` entries and windows Phase 1 actually removed; update the tables in section 4.
3. The result of the Session text-search bench case (decides P2-8 step 4).
4. The #660 idempotency scope fix (on the branch, Phase 1) touches `store.ts` near the finalize path that P2-3 wires; read its final shape first.
5. The corrected E3 rule and the pending/open mechanism of the harness are in place (P1-0b), since P2-0 relies on both.
6. The schema number of `main` at that time, for the floating migration and the upgrade sample.
7. The final list of stamped tables and the name of the stamp generator after Phase 1 step K (3.1, 3.2 and P2-3 assume one generator).
8. The Phase 1 state of the shared link reader (reads `all`, `parents`, `related`, and `children` if F3 added it) and of the timeline key; 3.10's `relation` values and index must serve each read with one range.
9. The window registry at the end of Phase 1: every `removedIn: 2` entry must name the task of this plan that removes it. Expected: `graph.pathSearch.scan` (P2-6e), `graph.pathDerived` (P2-6d), `context.supplementLinks` (P2-7b), plus those already listed. `graph.pathSearch` is `kept`.
10. The path-search baseline and the held-out query set recorded at C4 (`c4-gate.md`, item 2).
12. The timeline as F3 left it (`e6e7c1f8`): link rows under the older end, `sub` = link `walk_seq`, cursor version 3, one page meter. P2-7 (b) replaces the read by the anchor range of 3.10 (scope in the key, r6b), changes the order of a Session's link rows to `(neighbour_start_key, link_walk_seq)` with cursor version 4, and removes the link meter and its empty pages once the two scope groups pass.
11. The final shape of Phase 1's stamp guard (derived predicate and the "written alone" guard) after step K; 3.2 quotes it.


## Codex 外部紅隊 2026-12-09 增補（顧問 advice-codex1209.md 第 5 節裁定；實作時併入所註位置）

### P2-a（位置：3.4「When a projection is current」段末）

**Eligibility is read in the same snapshot.** Whatever decides whether a row may be returned and is not a column of the projection's key — the project's status, the Session's validity where the projection does not store it — is read in the read transaction that evaluates "current" and reads the rows. A projection that stores such a verdict follows the lag table of 3.10: a change that can only remove rows (pause, removal, void) is excluded exactly from current facts and may still be `complete`; a change that can add rows (resume, restore) is `pending` until applied. This is the framework's rule; 3.10 is its first user.

### P2-b（位置：3.4 Cadence 表之後）

**Work of the "current" query.** The query "no `record_changes` row of this projection's entity types above `last_revision`" walks `idx_record_changes_revision` from the checkpoint and passes every row of a type the projection does not consume: its work is O(log N + F), F = queue rows above the checkpoint before the first row of an own type (all of them when the answer is "current"). F is bounded by the backlog, and a slice moves the checkpoint over foreign rows (Batch row), so F returns to 0 at rest. Acceptance, in counts: VM steps of the current query with 0, 1,000 and 20,000 foreign rows above the checkpoint, for a projection with one entity type, reported per reader. If a reader's total work under that backlog exceeds its declared bound, the alternative to compare is the closed form `last_revision >= (SELECT MAX(revision) FROM record_changes)` — one seek, and `pending` whenever anything is unapplied, own type or not. It reports `pending` more often and never wrongly `current`. No index is added to the queue for this without the write-cost pair of P2-10.

### P2-c（位置：取代 P2-3 步驟 3 的 R7 一行）

- R7 building holder, with fixed numbers. S starts a build at `build_from = 100`. Its cursor passes X. Old deletes X at revision 101. F advances to 120. Reclaim runs. Expected: the bound is `MIN(120, 100) = 100`; X's queue row (101) stays; when S's build completes and S catches up, it applies 101 and has no row of X; the bound then passes 101 and the row is reclaimed. Sub-cases:
  - (a) equality: with the bound at 100 a deleted row at revision 100 is reclaimed and one at 101 is not; with the bound at 101 the row at 101 is reclaimed.
  - (b) registration and reclaim interleaved: the transaction that writes `state = 'building'` and `build_from` is the one that reads `data_revision`; a reclaim on a second connection before it and after it. No queue row above `build_from` is reclaimed in either order.
  - (c) kill between two build batches, restart: `build_from` is still 100 and `build_cursor` resumes; X's row is still held.
  - (d) reset during the build (version bump): `build_from` moves to the current `data_revision` **and** `build_cursor` returns to the start in one transaction.
  Wrong implementations that must fail: the bound counts only `ready` rows (X reclaimed, S keeps X's rows and reports current); a `building` row holds the bound at the lowest `ready` checkpoint or at `data_revision` (same); `build_from` is written by the first enumerate batch instead of by the transaction that sets `building` (b); a resumed build re-reads `build_from` from `data_revision` and keeps its cursor (c: X's row is reclaimed while S's cursor is past X); reclaim uses `<` (a: the queue never returns to one row per live entity) or `<= bound + 1` (a).

Why a stale bound is otherwise safe, to be stated in 3.2: every position that enters the set (a new build, a reset, a disabled projection returning) enters at the current `data_revision`, which is at or above every stored position, and positions only rise. So the bound never falls, and a value of it read earlier is at or below the present one. The cases above are exactly the ways an implementation breaks that.

### P2-d（位置：3.4「The one projector rule」步驟 3、4 與 onDifference）

3. The difference compares key **and value**: `DELETE = keys(old) − keys(new)`; `PUT = keys(new) − keys(old) ∪ { k in both : old[k] ≠ new[k] }`. Both row sets are read in primary-key order and compared by a two-pointer merge, O(|old| + |new|) comparisons; SQL writes are counted apart.
4. `onDifference` receives a row whose value changed as its old value in `removed` and its new value in `added`. A row that is equal in both is in neither.

Case Z3 (same key, changed value): correct a Session's `completed_at`, then its verification status, with its files unchanged. The key set of its `session_paths` rows is the same before and after. Expected: each row carries the new `completed_at` and status; the file history's order and cursor follow the new time; `path_stats.failed_count`, `not_run_count` and `last_changed_at` equal a rebuild. Wrong implementations that must fail: the difference compares primary keys only (rows keep the old sort key; the list order is wrong); `onDifference` is called with inserted and deleted rows only (counters keep the old status); `last_changed_at` is re-read only when a row was deleted.

## Phase 1 收尾外部建議 2026-12-09 增補（顧問 advice-p1exit1209.md 第 5.2 節裁定；實作時併入所註位置）

### P2-e（位置：取代 3.4 第 367 行 doctor 那一段）


> `doctor` gains a read-only section, read in **one read transaction on one connection**, so every value belongs to the same snapshot. Per `projection_state` row it reports only what the stored state proves:
>
> - `state`, stored `version`, and whether this build can run it (a higher stored version: named, not run).
> - Its **position**: `last_revision` when `ready`; `build_from` and `build_cursor` when `building`. For `disabled`: none.
> - The snapshot's `data_revision`, and `revision_gap = data_revision − position`. The report labels it a distance in revisions. It is not a number of pending records (one entity updated 10,000 times is one queue row) and not a time (the same gap forms in a second or in a day). Nothing compares it with a threshold; the only comparison is the `current` predicate itself.
> - Whether the projection is `current` or `pending`, by the reader's own query (3.4), and the **lowest queue revision above its position**: one seek on `idx_record_changes_revision`.
> - Unfinished walks (rows of `projection_walks`), the skipped count, the row that holds the reclaim bound (3.2).
> - **Unknown, printed as unknown:** how long anything has waited (the database stores no time evidence for it); what remains of a build (no total without a count); the sample check for a projection this build cannot derive; every position-derived value of a `disabled` row.
>
> `MIN(first_revision)` is not in `doctor`: no index serves it, so it costs a read of every pending row. P2-10's observer reads it, where that cost is part of the measurement. The sample check (N entities: derive in memory, compare with stored rows, report the mismatch count) stays, runs in the same snapshot, and is reported apart from the state above.
>
> `doctor` writes nothing and adds no column. No `last_updated_at`, `last_error` or retry record is stored: an expected `SQLITE_BUSY` retry is counted in memory by its process (P2-10) and never written back. If P2-10 shows that "when did this projection last move" must be answered across a restart, a `last_progress_at` written in the transaction that moves the checkpoint is evaluated then. It would answer when progress last happened; how long one change has waited needs evidence of when that change first became pending, which it is not.
>
> Acceptance: with a writer and a sweep committing between two of `doctor`'s statements (second and third connection), the report is still self-consistent: `revision_gap ≥ 0`, and `current` exactly when no pending row is reported. A projection with one entity updated 10,000 times before the sweep reports a gap of at least 10,000 and one pending entity in P2-10's count. Wrong implementations that must fail: values read in separate transactions (negative gap, or `current` beside a pending row); the gap printed as a count of records or converted to a duration; a threshold on the gap ("stalled above N"); `MIN(first_revision)` computed by scanning the queue in `doctor`; a `disabled` row reported with a gap; a write of any kind.
>
> Commit message states the cost: one read transaction; per projection one row of `projection_state`, the `current` query (P2-b) and one index seek; no scan beyond the `current` query's, no write.

### P2-f（位置：3.3 `projection_state` 的 DDL）


> Remove `updated_at` from `projection_state`. Nothing in this plan reads it, and no rule says which writes set it; a wall-clock column with no reader would be read as "last progress" and turned into a wait. (See P2-e for when a `last_progress_at` is evaluated.)

### P2-g（位置：3.2 第 186 行，取代 "So "how long has the oldest change waited" is … cannot hide it." 一句）


> So **which** change has waited longest is the row with `MIN(first_revision)` over unapplied rows, and a newer revision of the same entity cannot hide it. `first_revision` orders changes; it is not a duration, and no duration is derived from it.

### P2-h（位置：3.4 Order 列第 361 行）
`measured through first_revision` 改成 `identified through first_revision`。

### P2-i（位置：3.4 Freshness 第 365 行與 P2-10 2a 第 790 行，在 "age of the oldest unprocessed change" 之後加）


> Every duration here is measured by the bench with **one monotonic clock in the measuring process**: the instant the fact's `COMMIT` returned, the instant a snapshot first shows the projection covering that change, the instant a read first returns it (`COMMIT → covered → visible`). The bench is the writer, so it holds the commit instant of each change it made; no duration is read from the database or computed from revisions.

### P2-j（位置：P2-10 第 799 行，取代 "the backlog as `data_revision − MIN(first_revision)` sampled by a read-only observer"）


> sampled by a read-only observer in one snapshot: the number of pending queue rows per projection (the backlog, in entities), the revision gap `data_revision − position`, and `MIN(first_revision)` of the pending rows (the oldest unapplied revision); the three are reported apart and none stands for another;

### P2-k（位置：P2-10 第 800 行 (i) 與 (vi)）


> (i) in every profile, once the load stops, the number of pending queue rows falls to zero without any read, within the counted steps; while the load runs, the wait of the oldest unapplied change (clock of P2-i) is reported, not gated;
>
> (vi) …with `MIN(first_revision)` reported as the oldest unapplied revision.

### P2-l（位置：P2-7 與 #697 的 Phase 2 換軌）

The source baseline of a Knowledge page is the read snapshot's revision `R`, carried in the read token as one more integer, and advanced by the same prefix rule as `claimedRevision` (position′ = max(position, c_j), j the longest delivered prefix). `min(token.rv, current revision)` is rejected: safe but it never clears a reviewed reminder. A source counts as changed only by the revision written when its **content** changes, not by `record_changes.revision` (links, feedback and title edits move that). Old tokens and the removal of the time fallback follow advice-p1exit1209.md 4.5; wrong implementations that must fail are listed in 4.6. Acceptance adds the `sessionsSeenIn` stub case: a source corrected between two reads.

`relatedOutstanding` (two post-commit statements that grow with data, advice-p1exit1209.md 1.2) is owned here: its P2-0 equivalence and scale bench cases (P2-0 steps 3, 4) carry the growth bound, and its ledger entries flip in P2-7.

## 縮短時程與 P2 判準外部建議 2026-12-09 增補（顧問 advice-sched1209.md 裁定；實作時併入所註位置）

### L 證據等式（位置：第 6 節 E1 列之後；Phase 1 出口照用）

> **L evidence is keyed by the measured inputs, not by a commit or a branch.** `T(sha)` is the git object ids of what the scale bench loads: the trees `packages/{storage,core,schema,shared,project-policy}` and the blobs `pnpm-lock.yaml`, `package.json`, `scripts/build.mjs`, `.github/workflows/scale-bench.yml`. An integration commit X has L evidence when some run's head commit has the same `T` and that run's jobs "Scale tiers S and L" and "Upgrade of a schema 46 file at tier L" both concluded `success`. A run's own conclusion is not evidence: a skipped L job leaves the run green (run 48227326387). The exit commit of a phase must have L evidence. Nothing is pushed to a ref while its L job runs: the workflow cancels the run in progress (run 48213712531).
> That the L job did the work is proved by the bench itself and needs no further check: every listed statement ran at every tier (`splitCall().missing`), a listed violation that no longer violates at the largest tier fails, a listed violation without a recorded L ceiling fails, and one above it fails.

必須失敗的錯誤實作：以 run 的 `conclusion` 判定（`27de9940` 會被當成有 L）；以 SHA 相等判定（合併 commit 永遠沒有證據，逼出多餘的 L）；`T` 少了 `packages/shared`（改 `shared` 後舊證據仍被接受）。

---

### 三張投影表的 DDL、descriptor 條目、registry 空位在 P2-3 步驟 1 落定；可並行窗口（位置：P2-3 步驟 1 與第 5 節）

依計畫第 5 節，P2-3 之後 P2-4、P2-5、P2-8 在依賴圖上是兄弟。但依賴圖獨立不等於檔案獨立。逐檔核對計畫列出的檔案：

| 檔案或物件 | P2-4 `session_paths` | P2-5 `record_refs` | 誰改 |
|---|---|---|---|
| `projector/session-paths.ts`、`core/path-key.ts`、各自測試 | 改 | — | 各自 |
| `projector/record-refs.ts`、各自測試 | — | 改 | 各自 |
| Phase 2 浮動 migration（同一個條目，D2-9） | 加表與五個索引 | 加表與兩個索引 | **衝突**：整合負責人 |
| `core/table-descriptors.ts`（新表條目；`sessions` 的 `projectedBy`） | 改 `sessions` 條目 | 改 `sessions` 條目 | **衝突**：整合負責人 |
| `projector/registry.ts` | 加一項 | 加一項 | 整合負責人（各一行） |
| `tests/helpers/projection-equality.ts`（標準歷史、`unrelatedWrite`、Z2 計四張表的寫入） | 註冊 | 註冊 | 整合負責人 |
| scale bench 案例、`scale-known-violations.json`、工作量基準 | 加案例 | 加案例 | **衝突**：整合負責人 |
| `docs/releases/1.8.0-notes.md`（各自的盤點） | 加一節 | 加一節 | 各自一節，合併時機械解 |
| 永久刪除、重設、回收 | 不改（框架依 `ProjectionDefinition.tables` 與 `projection_state` 做） | 不改 | 框架 |

讓 P2-4、P2-5 真的不撞檔，只需要一件事，而且計畫本來就要求：**P2-0「Size and rebuild budgets first」規定在任何投影程式之前就要用真實 DDL 在 L 量三張表的列寬與冷建時間**。所以三張表的 DDL、descriptor 條目與 registry 空位，可以由整合負責人在 P2-3 步驟 1 的 migration 一次落定（表是空的，符合「升級只建空表」）。之後兩支分支只碰自己的投影檔與測試；要改 DDL（例如 P2-4 量完決定拿掉 `idx_session_paths_dir`）一律交整合負責人改。這不是新機制，是把已經要做的事放到前面。

**不能並行的**：

- **讀取端轉換（P2-6、P2-7）**。它們都要翻帳本項、改 `READ_BUDGETS`、`WINDOW_REGISTRY`、工作量基準、等價案例。這正是 Phase 1 並行 stream 整合時反覆衝突的那一批檔案，也是使用者 12-05 同意的規則「改同一批檔案的 stream 不並行，依檔案範圍排序」的來源（來自記憶 `feedback_redesign_pacing`）。外部建議沒有提讀取端，這條維持。
- **`session_adjacency`（P2-5A）**。依賴 P2-0 步驟 6 的設計審與 P2-2；外部說後派，計畫已如此。同意。

**可並行的三個窗口**（都是「新檔案為主、沒有讀取端」）：

| 窗口 | 內容 | 較短一支 |
|---|---|---|
| A | P2-2（`query/validity.ts`，新檔，不改讀取端）‖ P2-3 | 估 0.25–0.5 天 |
| B | P2-4 投影本體 ‖ P2-5 投影本體（DDL 已先落定） | 估 0.75–1 天 |
| C | P2-10 步驟 1 壓力測試角色（`tests/stress/`，計畫已寫「P2-3 一合入就該開始」）‖ P2-4 | 估 0.25–0.5 天 |

P2-8（搜尋改走框架）會動 `search-repository.ts` 與 `search_dirty` 觸發器（D2-8），和 P2-6 的路徑讀取端同檔，排在 P2-6 之後，不並行。

### 跨投影驗收以整個 registry 為對象（位置：P2-0 步驟 9 之後）

- 順序：P2-4 先合（計畫第 5 節要 P2-6 (b) 盡早顯示效果），P2-5 更新到合併後的基底再合。每次合併後跑完整 CI。
- 跨投影行為不需要新寫案例，**條件是既有 harness 以「該 SHA 的整個 registry」為對象**，不是只註冊受測的那一個投影。這樣合併 SHA 自動跑到：
  - 回收界線 = 兩個 `projection_state` 列位置的 MIN（R1、R4、R7，以真實投影跑，P2-9 步驟 1 已列）；
  - 外來型別：`record_refs` 消費 `knowledge`、`knowledge_page` 等型別，`session_paths` 只消費 `session`；一方的批次要跨過另一方型別的列（R4 a、b）；
  - 改名後作廢：一個 Session 帶改名檔案，再作廢。`session_paths` 兩列（新舊拼法）的 `voided` 都變，`record_refs` 寫入為 0（Z1／Z3）；
  - 刪除後重啟：永久刪除一個 Session，在兩個投影的片之間丟掉 owner 再建；佇列列留到兩個檢查點都過了才回收；
  - 輪轉：其中一個投影停住（較高版本、busy、disabled）時，另一個照常推進（不變式 4、T3）。
- 必須失敗的錯誤實作：等值與種子 harness 只實例化受測投影（R4a 的 101 列不會被抓到）；Z2 的寫入計數只數自己的表。

### Review batches and scope（位置：第 8 節之前）

同意，理由是風險的形狀：框架的缺陷會被每個投影繼承，要最先、單獨、在有讀取端依賴之前找完（計畫已有 P2-0 步驟 8 的文字審與「P2-10 步驟 1 盡早」）。投影與它的讀取端共用同一份夾具與同一條等式（增量 = 重建、等價、帳本翻轉），分開審只是重複建環境。

**Phase 2 的批次（7 輪，取代以任務計約 13 輪）**

| 批 | 內容 | 整合點再驗 |
|---|---|---|
| 1 | P2-1 ＋ P2-3（descriptor、佇列、框架、toy）＋ P2-10 步驟 1 | — |
| 2 | P2-2 ＋ P2-4 ＋ P2-6 a–d、f、g（路徑） | 與批 1 的回收、輪轉 |
| 3 | P2-5 ＋ P2-7 a、c、d（參照） | 跨投影：3.3 的清單 |
| 4 | P2-5A ＋ P2-6 e ＋ P2-7 b（鄰接；含 walk） | 專案狀態 walk 與另兩個投影並存 |
| 5 | P2-8（搜尋） | — |
| 6 | P2-9 ＋ P2-10 其餘（生命週期、多行程、三平台） | 全部投影 |
| 7 | 出口（P2-11、P2-12、E1–E4） | L 證據（第 2 節） |

讀取端仍然一個 commit 轉一個，各自翻帳本項與等價案例；這些是機械門檻，CI 擋，不靠紅隊。

### 5.2 「受影響」的規則

分兩件事，只有第二件需要規則。

**重跑驗收：不需要判斷。**CI 每次 push 跑完整 storage、等價與 Scale S／M；帳本雙向失敗（語句文字一變就 `missing` 或未登記）；L 依第 2 節的 `T` 等式。所以「局部修正重跑受影響的驗收」在這個倉庫等於「push」。沒有可以省略的子集，也就沒有要人判斷的地方。

**紅隊重看哪些：由 diff 與三個路徑集合的交集決定。**

- `F`（框架）= `packages/storage/src/projector/{projection,projector,catch-up,registry}.ts`、觸發器產生器所在檔、`packages/core/src/table-descriptors.ts`、`schema-migrations.ts` 的 Phase 2 條目、`tests/helpers/projection-equality.ts` 與種子排程 helper。
- `P(p)` = 投影 `p` 自己的模組與解析器（`session_paths` 另含 `core/path-key.ts`）。
- `R(r)` = 讀取端 `r` 的檔案；`r` 依賴哪些投影由它呼叫 `projectionCompleteness(result, names)` 的 `names` 靜態讀出。

修正的 diff（`git diff --name-only <審過的 SHA>..<修正 SHA>`）：

| diff 落在 | 紅隊範圍 |
|---|---|
| 只在某個 `R(r)` | 只重看該讀取端的那條發現（不開新輪；沿用 sf2 的做法「只對該條驗收重跑一次」） |
| 只在某個 `P(p)` | `p` 那一批：投影本體與 `names` 含 `p` 的讀取端 |
| 碰到 `F` | 框架的差異審（只看 diff）＋ 批 1 列的錯誤實作全部重跑一次；各投影的程式不重審，因為它們的等值、種子排程與 Z／R 案例已由 CI 在新 SHA 上重跑 |
| 比對器（P2-d 的雙指標差分）或 `derive` 的共用解析器 | 視同 `F` |
| 都不碰（文件、註解） | 不重看 |

這張表可以由一行 `git diff --name-only` 加三個路徑清單算出來，路徑清單寫在計畫裡。

必須失敗的錯誤用法（寫進 brief）：以「這次改得很小」為由跳過 `F` 的差異審；框架改動後只重跑受測投影的 harness（見 3.3）。

> **P2-m（位置：P2-10 2a，"a quiet project with one change…" 那一項之後）**
> In the continuous-write and the import profiles, a reader of a project that has no queue row above the checkpoint is sampled at a fixed rate; reported: how many of its reads returned `pending`, and the longest run of them. The projection-wide "current" predicate makes these `pending` by design (never wrongly `current`). The count is reported, not gated. It is the input to one later decision only: whether "current" is evaluated per project (`record_changes.project_id` with an index on `(project_id, revision)`), which is compared, if ever, through the write-cost pair of this section. No such index is added before that.


> **P2-n（位置：P2-i 段末）**
> The objective is stated on the per-change total (`COMMIT → visible`), and its percentile is taken over those totals. The two segments are diagnostics: percentiles do not add, so no segment percentile is summed, and no objective is written per segment.

> **P2-o（位置：P2-10 驗收 (v)，取代 "and the time from the checkpoint commit to the page's re-read is recorded"）**
> and the time from the fact's `COMMIT` to the page showing the derived value is recorded with the clock of P2-i: the test runner is the writer, and it observes the page itself. The checkpoint commit is an instant inside that total, used only to split it; the observation's resolution (one frame plus the driver's round trip) is stated beside the number.

> **P2-p（位置：P2-10 驗收 (iii)，在 "D2-3's open choice is made on those pairs" 之前）**
> Both runs of a pair use the same seed, load profile, `maxEntities` and unit bound; the worker run also reports its extra connection, the RSS difference and the per-slice message cost. The choice follows the rule of P2-0 step 10, written in work units before the measurement; no millisecond percentile is a gate.

> **P2-q（位置：3.4 Progress 表「Taking the lock」列，在第一句之後）**
> `busy_timeout` belongs to the connection, not to a statement (measured: a foreground write on a connection left at 0 failed in 0 ms instead of waiting 400 ms). On a connection shared with foreground writes, zero-wait covers the slice's `BEGIN IMMEDIATE` only, and the previous value is restored before the call returns on every path (commit, busy, throw), as `agent-read-audit-service.ts` already does. A connection used by the sweep alone may be opened at 0.

P2-q 的驗收與必須失敗的錯誤實作：busy 的片之後、丟錯的片之後，`PRAGMA busy_timeout` 等於前景值；子行程持鎖時，同一條連線上緊接著的前景寫入是等待而不是立刻失敗。錯誤實作：開啟連線時就設 0；只在成功路徑還原；在片的交易裡面才設 0（`BEGIN IMMEDIATE` 已經等過了）。


---

## Phase 1 出口外部複審增補（advice-p1x，2026-12-09）

來源：S/redesign/codex-rt-p1exit.md（Codex／Gemini 外部複審），顧問核對與段落見 S/redesign/advice-p1x.md 第 5 節。顧問原稿的 P2-m..p 與 sched1209 已用的字母重複，此處改編為 P2-r..u。

### P2-r：必要投影集合屬於讀取契約

**P2-r（位置：3.4「When a projection is current」段末，P2-a 之後）**

> **The projections a reader needs are part of its contract.** Each reader names its required set `Req(q)` as a constant beside its statement, and `Req(q)` equals the owners (`ProjectionDefinition.tables`) of every projection table the statement reads. A reader answers `complete` from projections only when, in its own snapshot, every `p ∈ Req(q)` is `ready` and passes the `current` query. Any other status of any required projection — no `projection_state` row, `building`, `disabled`, a higher stored version — is never skipped: the reader takes the legacy fact path where D2-2 still provides one, and otherwise reports `pending`. `projectionCompleteness(result, names)` treats a name absent from `result.states` as not current, and an empty `names` is an error.
>
> Acceptance: for each reader, with one required projection in turn missing its row, `building`, `disabled` and at a higher version, the answer is the legacy answer or `pending`, never `complete` from the remaining projections. A source check fails when a reader's SQL names a projection table whose owner is not in its `Req(q)`. Wrong implementations that must fail: completeness computed over the entries present in `states` (a missing row is skipped); `disabled` counted as "not applicable"; `names` intersected with the registry of the running build; a reader that reads two projections and checks one.

### P2-s：每片回收上限與 R8

**P2-s（位置：3.2 Reclaim 段末；P2-3 步驟 3 的 R 案例加 R8）**

> **Reclaim work per slice.** A slice reclaims at most `maxEntities` queue rows, counted in the slice's work bound (P2-0 step 9 (a)) like any other unit. The candidates are exactly the rows with `op = 'delete'` and `revision ≤` the bound, taken in `revision` order. They are found through a partial index on `record_changes(revision) WHERE op = 'delete'`: one seek to the lowest deleted row, a walk of at most `maxEntities` entries, and for each one delete of the row with its two index entries. The work does not depend on the number of live entities or on how far the bound moved. A slice whose projection did not move still reclaims, so rows left over from a jump of the bound drain in later slices. The index is written only when a row's `op` becomes or stops being `delete`; its write cost is reported with the write-cost pair of P2-10.
>
> Case R8 (jump of the bound): 10,000 entities created and permanently deleted while S is `building`; S completes and the bound passes all of them at once; `maxEntities` = M. Expected: every slice deletes at most M queue rows; the queue reaches one row per live entity after ⌈10,000 / M⌉ reclaiming slices and not before; VM steps of one reclaim are equal with 100 and with 100,000 live entities. Wrong implementations that must fail: reclaim deletes every row at or below the bound in one statement (first slice deletes 10,000); reclaim scans only the revisions the slice's own checkpoint passed (rows stay after the jump); candidates found by scanning the queue from its lowest revision (VM steps grow with live entities); reclaim runs only in a slice that moved a checkpoint (never drains once every projection is current).

註：部分索引的寫入成本沒有量過，P2-0 步驟 8 的文字審要確認它，或換成同等成本的做法；P2-b「佇列不加索引，除非有 P2-10 的寫入成本對照」同樣適用。

### P2-t：公平性上界的前提與熱實體

**P2-t（位置：取代 P2-0 步驟 9 的 (b)）**

> (b) fairness, for a queue row `x` at revision `r` of projection p with checkpoint `c`. Premises, each a rule of 3.4 and each asserted in the schedule: (1) only writes of **other** entities follow — a write of `x`'s own entity moves `x` to the tail and starts a new `r`; (2) the rows with revision in `(c, r]` never grow in number (monotonic queue), so `k + 1` is fixed when `x` is written; (3) a changes-slice of p that is not rolled back covers `min(maxEntities, rows left in (c, r])` units — the harness runs with `budgetMs: Infinity`, and a slice cut by a time budget is outside this bound; (4) p's own items rotate between at most two kinds while it is `ready` (changes, walk). Then `x` is applied within `⌈(k + 1) / maxEntities⌉` changes-slices of p, which is at most `2 × ⌈(k + 1) / maxEntities⌉` of p's slices that completed at least one unit. Whatever any other projection does, including not moving at all, does not enter the count.
> The schedule checks progress, not only the end: after the i-th changes-slice of p, its checkpoint is at or above the revision of the `min(i × maxEntities, k + 1)`-th row of the prefix fixed when `x` was written.
> **Hot entity.** With one entity rewritten between every two slices: every other row keeps the bound above (the rewrites only add to the tail); the hot entity itself has no bound while the rewrites continue, reports `pending`, and is the row `MIN(first_revision)` identifies; once the rewrites stop it is applied within the bound counted from its last revision, and the projection is current within the count of (c).
> Wrong implementations that must fail: the queue read by `first_revision` (advance invariant: B is skipped); a slice that stops after one unit (the prefix check fails at i = 1 for `maxEntities` > 1); a rewrite of the hot entity that keeps its old revision in the queue (the row is applied before its facts are final and the projection reports current); a round counted for a slice that completed nothing.

### P2-u：匯入的前景交易與追平分開報（TD-4）

**P2-u（位置：P2-0 步驟 4 句末，並在 P2-10 步驟 4 重述）**

> The import cases report two parts apart: the foreground transaction (`BEGIN` to the return of `COMMIT`: rows, VM steps, WAL bytes, and its time under the existing gate) and the catch-up after it (the import child's maintenance sweep before it exits: slices, units, time). The existing 20 s gate and the Phase 1 work baselines apply to the first part only; the second is reported and bounded by the counts of step 9 (c).

### P2-l 第一段改寫：兩個界線 B 與 C 不可互換（TD-5）

**P2-l 改寫（位置：取代現有 P2-l 第一段；`relatedOutstanding` 那一段不動）**

> A page read carries **two bounds in its token, and they are never interchanged**. Both are taken from the read's snapshot revision `R` (the `readRevision` every read already takes first).
>
> - **B, the delivered Session prefix** (`rv`, as today): `max(reviewed_through_revision, min(R, r_B(j+1) − 1))`, `j` the longest prefix of the late list, in receipt order, that the read listed. A read that lists no late Sessions (a focused read) carries the page's stored value. On a save that moves the position: `reviewed_through_revision′ = max(old, min(rv, current revision))`. Forward only.
> - **C, the content revision the read saw** (one more integer): `min(R, r_C(j+1) − 1)`, `j` the longest prefix, in content-revision order, of the changed sources of the sections this read delivered. On a save, every section the save writes gets `C′ = min(token C, current revision)`, **even below its stored value** (no `max`: a retry of an older read must not inherit a newer read's baseline; Phase 1 case 5b). A section the save leaves alone keeps `C′ = C`. A save without a token keeps `C` only for a section with an unchanged heading whose sources are a subset of the stored ones, and is unknown otherwise (Phase 1, #697 rename rule). A source needs review when its content revision is above its section's `C`.
>
> A source counts as changed only by the revision written where its **content** changes (the place that writes `content_updated_at`, and void and restore), not by `record_changes.revision`. Old tokens and the removal of the time path follow advice-p1exit1209.md 4.5, and 4.6 lists the wrong implementations, with two additions that must fail: **C set with `max`** (case 5b, carried over); **one integer serving as both bounds** — the focused-read case with B = 9 and C = 15: saved with 15 as B, the late Session received at revision 12 is no longer offered; saved with 9 as C, the source corrected at 13, which the read delivered, still needs review after the save and after every later focused save. Acceptance adds that case in both directions and the `sessionsSeenIn` stub case (a source corrected between two reads).

註：advice-p1exit1209.md 4.4 中 C 的 `max` 式子已被 #697b 推翻，以本段為準。
