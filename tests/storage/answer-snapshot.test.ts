import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VerificationSummary, WorkSummarySections } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { withInterleavedCommits } from "../helpers/interleaved-commits.js";
import { HotspotRepository } from "../../packages/storage/src/hotspot-repository.js";
import { buildProjections } from "../helpers/build-projections.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/**
 * The world: k0 … k{SESSIONS − 1} by turns in P0 and P1, and one Session, k{SESSIONS}, alone in P2. Version n holds
 * SESSIONS − 2n of the first, so every count is another at each of the versions 0 … VERSIONS, and a page of 6 is full.
 *
 * What the test measures, over the versions W = {0 … VERSIONS} (F(n) is the answer of a store that has just opened the
 * database with state(n) put back, no commit beside it; the measuring is in the `it` below):
 *   (1) Read(A) ⊆ Each(W) ∪ NOT_EACH ∪ UNVARIED   Read(A): the columns the statements of the answer name (SQLite's
 *       authorizer), each as the leaves of what it stores (a JSON document is its leaves, see `parts`: the authorizer
 *       names a column, not the path read in it); Each(W): the leaves that are another value in every row at every
 *       version (measured by `varied`).
 *   (2) ∀ field ∉ NOT_INJECTIVE, ∀ m ≠ n in W: F(m)[field] ≠ F(n)[field]   a field is a leaf of the answer (see
 *       `leaves`); a list's ids in their order and a total are fields. A field in NOT_INJECTIVE is there by its whole
 *       path, with how it does vary, and that is measured too: a field that stops varying is red, named or not.
 *   (3) ∀ n in W: long(n) = F(n)   one store that answers at 0, 1, … in turn (the store under test has given every
 *       answer of the table once, at version 0, before the commits begin).
 *   (4) Every entry of NOT_EACH, UNVARIED and NOT_INJECTIVE is read or held by an answer, so a list cannot go stale.
 * Together (1)–(3): a leaf the answer reads that no version varies, a field that does not follow the world, and a value a
 * store keeps from an earlier answer are each red, whatever way the value came. They are measured, so a column, a key
 * of a stored document or a field that is added turns this red until it is varied or named below; what is named is
 * what the test does not cover. Why a thing is not varied is said once, in NOT_EACH and UNVARIED (what the world
 * holds); NOT_INJECTIVE says which of those a field shows.
 * What these do not see: an F that is wrong in the same place as the read it tests (F is the same code, in the same
 * process: what a module keeps reaches F as well, and is seen by (2), not by (3)); that is for `equivalence` (every
 * tier's answers against the anchor's, byte for byte in the rows) and `session-list-names.test.ts` (names against the
 * projects table). A key of a stored document that no version writes: WORK_SUMMARY and VERIFICATION hold every key of
 * their types (the type check of the tests), work_events.details_json has no type. A value a field can take that no
 * version gives it (a Session in progress, see NOT_INJECTIVE). A row that is added or removed: state(n) only updates
 * rows. Nothing here claims more than the lists below.
 *
 * Where it stops (the bar for a finding on this test): the product is wrong; or a planted error that does harm and is
 * green here and in every other test a commit runs, reads a leaf that is not in NOT_EACH or UNVARIED and is answered
 * within 0 … VERSIONS; or a measurement here does not measure what it says. Anything else, the wording of a reason
 * included, is a follow-up card, not a defect of this test. If a finding is in what only this test measures (the snapshot,
 * what a store keeps across answers), the world is not widened again: F is computed in another process.
 */
const SESSIONS = 80;
const VERSIONS = 30;
const I = "CAST(substr(idempotency_key, 2) AS INTEGER)";
const STATUSES = ["passed", "failed", "not_run"] as const satisfies readonly VerificationSummary["status"][];
const at = (day: number) => `printf('2031-01-${day}T00:00:00.%03dZ', ?1)`;
/**
 * A stored JSON document, key by key. `satisfies` holds every key of the stored type, so a key the type gains is
 * written here or the tests do not compile (`pnpm typecheck`).
 */
const object = (keys: Record<string, string>) =>
  `json_object(${Object.entries(keys)
    .map(([key, value]) => `'${key}', ${value}`)
    .join(", ")})`;
const WORK_SUMMARY = {
  outcomes: `json_array('o§' || ?1)`,
  scope: `json_array('s§' || ?1)`,
  decisions: `json_array('d§' || ?1)`,
  verification: `json_array('v§' || ?1)`,
  nextSteps: `json_array('n§' || ?1)`,
} satisfies Record<keyof WorkSummarySections, string>;
const VERIFICATION = {
  status: `CASE (${I} + ?1) % ${STATUSES.length} ${STATUSES.map((status, turn) => `WHEN ${turn} THEN '${status}'`).join(" ")} END`,
  summary: `'v§' || ?1`,
  gaps: `json_array('g§' || ?1)`,
} satisfies Record<keyof VerificationSummary, string>;
/**
 * state(n): what version n of the world holds, column by column, as SQL of n (?1) alone. A text carries "§n" and a time
 * carries n in its milliseconds. The order of the Sessions turns by two places a version (k{2n} is the newest of P0 and
 * P1), k0 … k{2n − 1} are voided, and P2, whose one Session is the newest of all, is paused when n is odd: every page
 * of every list, and every total, is another at every version. The verification status of k_i is passed, failed and
 * not_run by turns ((i + n) mod STATUSES): the one stored value with fewer values than versions that the product writes.
 */
const STATE: Record<string, Record<string, string>> = {
  sessions: {
    title: `'S' || ${I} || '§' || ?1`,
    summary: `'x§' || ?1`,
    external_session_id: `'e' || ${I} || '§' || ?1`,
    work_summary_json: object(WORK_SUMMARY),
    verification_json: object(VERIFICATION),
    commit_sha: `printf('%040x', ?1)`,
    git_branch: `'b§' || ?1`,
    agent_client: `'a§' || ?1`,
    agent_model: `'m§' || ?1`,
    redaction_count: `?1`,
    completed_at: `strftime('%Y-%m-%dT%H:%M:%S', '2031-01-15 12:00:00', ((2 * ?1 - ${I} - ${SESSIONS}) % ${SESSIONS}) || ' seconds') || printf('.%03dZ', ?1)`,
    created_at: at(11),
    started_at: at(12),
    updated_at: at(20),
    voided_at: `CASE WHEN ${I} < 2 * ?1 THEN ${at(21)} END`,
    void_reason: `CASE WHEN ${I} < 2 * ?1 THEN 'r§' || ?1 END`,
  },
  projects: {
    name: `substr(name, 1, 2) || '§' || ?1`,
    status: `CASE WHEN substr(name, 1, 2) = 'P2' AND ?1 % 2 = 1 THEN 'paused' ELSE 'tracked' END`,
    repository_url: `'https://example.invalid/§' || ?1`,
    created_at: at(11),
    updated_at: at(20),
    last_ingested_at: at(20),
  },
  work_events: {
    summary: `'w§' || ?1`,
    details_json: `json_object('note', 'd§' || ?1)`,
    occurred_at: `substr(occurred_at, 1, 20) || printf('%03d', ?1) || 'Z'`,
  },
};
/**
 * The columns an answer reads that are not a different value in every row at every version (measured, see `varied`),
 * each with how it does vary: "whole" (the column over all its rows is different at every version), "adjacent" (it
 * differs between n and n + 1), "fixed" (the world never writes it). An entry is a column, which names every leaf of
 * what it stores, or one leaf of a stored document (`column$.key`).
 */
const NOT_EACH: Record<string, ["whole" | "adjacent" | "fixed", string]> = {
  "sessions.id": ["fixed", "key"],
  "sessions.project_id": ["fixed", "key: no write of the product moves a Session to another project"],
  "sessions.idempotency_key": ["fixed", "key: state(n) names a Session by it"],
  "sessions.walk_seq": ["fixed", "key: the tail of the list key, set once when the row is inserted"],
  "sessions.status": ["fixed", "one value in the product ('finalized'): no statement of the product updates it"],
  "sessions.execution_status": ["fixed", "one value in this world; follow-up card"],
  "projects.git_checkout_root": [
    "fixed",
    "none in this world: only the user's own setting writes it (#706 A4), and no statement this world runs does",
  ],
  "projects.follow_worktrees": [
    "fixed",
    "0 in this world: only the user's own setting writes it, and this world never does",
  ],
  "sessions.checkout": [
    "fixed",
    "set when the row is seeded (main or linked:w by the row's walk_seq): the observed Git's source is written by finalize only, never by a statement this world runs, so the answers carry it unchanged (#706 A3)",
  ],
  "sessions.changed_files_confirmed": ["fixed", "one value in this world; follow-up card"],
  "sessions.changed_files_json": [
    "fixed",
    "the index's input: hotspots are one version behind the rows (r11 L5), Phase 2",
  ],
  "sessions.changed_files_provenance_json": ["fixed", "names the paths of changed_files_json, same bound"],
  "sessions.changed_file_changes_json": ["fixed", "names the paths of changed_files_json, same bound"],
  "sessions.verification_json$.status": [
    "adjacent",
    "STATUSES by turns: a status kept for 3 versions is not seen (the answer under test is not at such n, asserted below); none in progress, follow-up card",
  ],
  "sessions.voided_at": ["whole", "the voided Sessions are { k_i : i < 2n }"],
  "sessions.void_reason": ["whole", "set with voided_at"],
  "projects.id": ["fixed", "key"],
  "projects.walk_seq": ["fixed", "key: the number the path index names the project by"],
  "projects.root_path": [
    "fixed",
    "written when a project moves; here it only shows an absolute path of changed_files_json, same bound",
  ],
  "work_events.id": ["fixed", "key"],
  "work_events.session_id": ["fixed", "key"],
  "work_events.type": ["fixed", "one value in this world; follow-up card"],
  "work_events.origin": ["fixed", "who wrote the row: set when it is inserted, no statement of the product moves it"],
  "projects.status": [
    "adjacent",
    "P2 is paused when n is odd: a set of tracked projects kept for an even number of versions is not seen",
  ],
};
/** Tables an answer reads that the world does not vary at all, with the reason. Their columns are not looked at. */
const UNVARIED: Record<string, string> = {
  evidence: "no row in this world; follow-up card (report reader)",
  raw_snapshots: "no row in this world; follow-up card (report reader)",
  session_decisions: "no row in this world; follow-up card (report reader)",
  open_sessions:
    "no row in this world: it holds a Session with a waiting decision or pending item, of which there is none",
  session_paths: "the path index: built at the seed and never caught up here, so behind every version (#659)",
  projection_state: "the path index's bookkeeping, as at the seed",
  projection_walks: "the path index's bookkeeping, as at the seed",
  projection_skips: "no row in this world",
  record_changes: "whether the path index has applied it: read as yes or no, the same at every version",
  json_each: "a table-valued function, not stored data: over a bound parameter or a column read and named beside it",
};
/**
 * The fields of an answer that are not different at every version (measured, see `leaves`), each by its whole path
 * (a row is `[]`), with how it does vary, which is measured as well: "fixed" (one value), "adjacent" (it differs
 * between n and n + 1), "some" (neither). A field that is not here is different in F(state(m)) and F(state(n)) for
 * every m ≠ n of the versions the test went through. No pattern: a field is named, or it is measured to vary.
 */
const NOT_INJECTIVE: Record<string, string> = Object.fromEntries(
  (
    [
      // a key: sessions.id, project_id and idempotency_key, projects.id (NOT_EACH: fixed)
      [
        "fixed",
        `.items[].id .items[].idempotencyKey .items[].projectId .project.id .report.completedWork[].id
         .report.completedWork[].idempotencyKey .report.completedWork[].projectId .report.projects[].projectId
         .report.sessions[].id .report.sessions[].idempotencyKey .report.sessions[].projectId
         .sources[].evidence[].sessionId .sources[].session.id .sources[].session.idempotencyKey
         .sources[].session.projectId [].id [].idempotencyKey [].projectId`,
      ],
      // sessions.checkout: where the observed Git came from, set once and never moved by a statement of the product (NOT_EACH: fixed, #706 A3)
      [
        "fixed",
        `.items[].checkout .report.completedWork[].checkout .report.sessions[].checkout
         .sources[].session.checkout [].checkout`,
      ],
      // sessions.status and execution_status (NOT_EACH: fixed)
      [
        "fixed",
        `.items[].executionStatus .items[].status .report.completedWork[].executionStatus
         .report.completedWork[].status .report.sessions[].executionStatus .report.sessions[].status
         .sources[].session.executionStatus .sources[].session.status [].executionStatus [].status`,
      ],
      // sessions.verification_json$.status (NOT_EACH: adjacent)
      [
        "adjacent",
        `.items[].verification.status .report.completedWork[].verification.status
         .report.sessions[].verification.status .items[].verificationStatus`,
      ],
      // what the caller asked for, given back; no row of the database
      ["fixed", ".query.period .query.date"],
      // the three changed_files columns, the index's input (NOT_EACH: fixed, r11 L5)
      [
        "fixed",
        `.items[].changedFileChanges .items[].changedFilesProvenance[].path
         .items[].changedFilesProvenance[].sources[] .items[].changedFiles[]
         .report.completedWork[].changedFileChanges .report.completedWork[].changedFilesProvenance[].path
         .report.completedWork[].changedFilesProvenance[].sources[] .report.completedWork[].changedFiles[]
         .report.evidence[].reference .report.sessions[].changedFileChanges
         .report.sessions[].changedFilesProvenance[].path .report.sessions[].changedFilesProvenance[].sources[]
         .report.sessions[].changedFiles[] .sources[].evidence[].reference .sources[].session.changedFileChanges
         .sources[].session.changedFilesProvenance[].path .sources[].session.changedFilesProvenance[].sources[]
         .sources[].session.changedFiles[] [].changedFileChanges [].changedFilesProvenance[].path
         [].changedFilesProvenance[].sources[] [].changedFiles[]`,
      ],
      // the question, said back: the kind of answer, the period and its days, the place of the page asked for
      [
        "fixed",
        `.outcome .pageInfo.from .pageInfo.page .pageInfo.pageSize .report.outcome .report.period
         .report.previousRange.from .report.previousRange.to .report.project .report.range.from .report.range.to
         .report.timezone .report.trendGranularity .report.trends[].date`,
      ],
      // what a page is from its total and the page asked for: one value at every total of this world (more than a page,
      // under a cap)
      [
        "fixed",
        `.completeness.reason .completeness.state .pageInfo.hasNext .pageInfo.hasPrevious .pageInfo.to
         .pageInfo.truncated .report.completeness.state`,
      ],
      // ⌈total / pageSize⌉: another only when total, which is not here, crosses a page
      ["some", `.pageInfo.totalPages`],
      // counts of Sessions by sessions.verification_json$.status: STATUSES by turns over a count that falls by two
      [
        "some",
        `.report.totals.passedWithGaps .report.totals.verification.failed .report.totals.verification.not_run
         .report.totals.verification.passed`,
      ],
      // words of the product for sessions.verification_json$.status, a row of a list named by its place
      ["fixed", `.report.evidence[].kind .report.risks[].kind .report.risks[].label .sources[].evidence[].kind`],
      // a row of a list that has no id, named by its place: another row is there when the list moves
      [
        "some",
        `.report.evidence[].detail .report.evidence[].label .report.projects[].eventCount
         .report.projects[].sessionCount .report.projects[].sourceSessionIds[] .report.risks[].detail
         .report.trends[].events .report.trends[].sessions .sources[].evidence[].detail
         .sources[].evidence[].label .report.risks[].sourceSessionCount .report.risks[].sourceSessionIds[]`,
      ],
      // the path index's standing: behind at every version of this world
      ["fixed", `.completeness.projection .report.completeness.projection .report.completeness.reason`],
      // the hotspot's Sessions: the page's rows, their order, and the position after them are read from the path
      // index, which is behind at every version
      ["fixed", `.items[#] .completeness.nextCursor`],
      // the period report where this world has no row: no decision, no note, no Session in progress or without a verification,
      // nothing before the period, no time slot, no truncation; follow-up card (report reader)
      [
        "fixed",
        `.report.agentAutonomousDecisions.pending .report.agentAutonomousDecisions.pendingItems
         .report.agentAutonomousDecisions.total .report.comparison.changedFiles.direction
         .report.comparison.changedFiles.previous .report.comparison.events.direction
         .report.comparison.events.previous .report.comparison.sessions.direction
         .report.comparison.sessions.previous .report.decisions.items .report.decisions.total .report.notes.items .report.notes.total
         .report.inProgress.sessions
         .report.inProgress.total 
         .report.spanning.continuedLater .report.spanning.startedEarlier
         .report.spanning.updatedInPeriod .report.timeSlots .report.totals.changedFilesOversizedSessions
         .report.totals.verification.in_progress .report.totals.verification.not_supplied`,
      ],
    ] as const
  ).flatMap(([kind, names]) => names.split(/\s+/).map((name) => [name, kind])),
);

/**
 * A stored value as what is measured of it: a JSON document is its leaves, each one a thing an answer can read alone
 * (the authorizer names the column, not the path that is read in it).
 */
function parts(stored: unknown, path = ""): Array<[string, unknown]> {
  let value = stored;
  if (path === "") {
    if (typeof stored !== "string" || !/^[[{]/.test(stored)) return [["", stored]];
    value = JSON.parse(stored) as unknown;
    path = "$";
  }
  if (value === null || typeof value !== "object" || Object.keys(value).length === 0) return [[path, value]];
  return Object.entries(value).flatMap(([key, item]) =>
    parts(item, Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`),
  );
}

function world() {
  const directory = makeTemporaryDirectory("answer-snapshot-");
  const path = join(directory, "w.sqlite");
  const store = new WorkIntelligenceStore(path);
  const projectIds: string[] = [];
  const roots: string[] = [];
  for (let project = 0; project < 3; project += 1) {
    const root = join(directory, `p${project}`);
    mkdirSync(root);
    const added = store.addProject(`P${project}`, root);
    store.updateProject(added.id, { status: "tracked" });
    projectIds.push(added.id);
    roots.push(root);
  }
  for (let index = 0; index <= SESSIONS; index += 1) {
    const result = store.finalizeSession({
      projectRoot: roots[index === SESSIONS ? 2 : index % 2]!,
      idempotencyKey: `k${index}`,
      title: `S${index}`,
      summary: "x",
      changedFiles: ["src/shared.ts"],
      verification: { status: "passed" },
      completedAt: new Date(Date.UTC(2031, 0, 15, 12)).toISOString(),
    } as never);
    if (result.outcome !== "finalized") throw new Error(result.outcome);
  }
  // The path index as a sweep leaves it, and no read catches it up again: the commits below leave it behind, so every
  // answer, the fresh store's too, says so alike.
  buildProjections(store);
  vi.spyOn(HotspotRepository.prototype, "catchUp").mockImplementation(() => {});
  // Sessions finalized in a checkout carry where their Git was observed; the seed names it, so that an answer's `checkout`
  // is in the world the snapshot gate watches (a folder here is no repository, so finalize itself observes nothing).
  const seeding = new DatabaseSync(path);
  seeding.exec("UPDATE sessions SET checkout = CASE WHEN walk_seq % 2 = 0 THEN 'main' ELSE 'linked:w' END");
  seeding.close();
  // Another connection that does not wait: its commit is refused at once while the answer's connection holds the write lock.
  const other = new DatabaseSync(path, { timeout: 0 });
  let commits = 0;
  // A Session write: it changes rows every list shows and leaves the search index behind (trg_search_sessions_update).
  const writes = Object.entries(STATE).map(([table, columns]) =>
    other.prepare(
      `UPDATE ${table} SET ${Object.entries(columns)
        .map(([column, value]) => `${column} = ${value}`)
        .join(", ")}`,
    ),
  );
  const state = (n: number) => {
    other.exec("BEGIN IMMEDIATE");
    try {
      for (const write of writes) write.run(n);
      other.exec("COMMIT");
    } catch (error) {
      other.exec("ROLLBACK");
      throw error;
    }
  };
  const commit = () => {
    state(commits + 1);
    commits += 1;
  };
  /** Var(world), measured over the versions 0 … last: how each column of the tables state(n) writes varies. */
  const varied = (last: number) => {
    const seen = new Map<string, { rows: Map<number, Set<string>>; wholes: string[]; of: number }>();
    for (let n = 0; n <= last; n += 1) {
      state(n);
      for (const table of Object.keys(STATE)) {
        const all = other.prepare(`SELECT rowid AS "#", * FROM ${table} ORDER BY rowid`).all() as Array<
          Record<string, unknown>
        >;
        for (const row of all)
          for (const [column, stored] of Object.entries(row).filter(([name]) => name !== "#"))
            for (const [key, value] of parts(stored)) {
              const name = `${table}.${column}${key === "$" ? "" : key}`;
              const entry = seen.get(name) ?? { rows: new Map<number, Set<string>>(), wholes: [], of: all.length };
              seen.set(name, entry);
              const text = JSON.stringify(value);
              entry.rows.set(row["#"] as number, (entry.rows.get(row["#"] as number) ?? new Set()).add(text));
              entry.wholes[n] = `${entry.wholes[n] ?? ""}${String(row["#"])}:${text};`;
            }
      }
    }
    return new Map(
      [...seen].map(([column, { rows, wholes, of }]) => [
        column,
        rows.size === of && [...rows.values()].every((values) => values.size === last + 1)
          ? "each"
          : new Set(wholes).size === last + 1
            ? "whole"
            : wholes.every((whole, n) => n === 0 || whole !== wholes[n - 1])
              ? "adjacent"
              : "fixed",
      ]),
    );
  };
  state(0);
  cleanups.push(() => {
    other.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { searchIndex } = store as unknown as { searchIndex: { catchUp(...args: never[]): unknown } };
  return {
    store,
    path,
    db: store.databaseHandle,
    searchIndex,
    projectIds,
    commit,
    state,
    varied,
    commits: () => commits,
  };
}

/**
 * An answer as its fields: a row of a list is named by its id, not by its place, and the ids of a list in their order
 * are one field (so are a list of texts), so that a field is the same thing at two versions.
 */
function leaves(value: unknown, path = "", into = new Map<string, string>()): Map<string, string> {
  if (Array.isArray(value)) {
    const ids = value.map(
      (item) =>
        (item as { id?: unknown; session?: { id?: unknown } } | null)?.id ??
        (item as { session?: { id?: unknown } } | null)?.session?.id,
    );
    if (value.length > 0 && ids.every((id) => typeof id === "string")) {
      into.set(`${path}[#]`, ids.join());
      value.forEach((item, index) => leaves(item, `${path}[${String(ids[index])}]`, into));
    } else if (value.length === 0) into.set(path, "[]");
    else value.forEach((item, index) => leaves(item, `${path}[${index}]`, into));
  } else if (value !== null && typeof value === "object")
    for (const [key, item] of Object.entries(value)) leaves(item, `${path}.${key}`, into);
  else into.set(path, JSON.stringify(value));
  return into;
}

type World = ReturnType<typeof world>;
const budget = { capacity: 1e9, frame: () => 0, weigh: () => 1 };
const month = { period: "month", date: "2031-01-01", limit: 6 } as const;
/** Each answer the Sessions lists give, as the number of rows it holds; `prepare` runs before the commits begin. */
const ANSWERS: Array<[string, (context: World) => (store: WorkIntelligenceStore) => unknown]> = [
  ["listSessionsForAgent", () => (store) => store.listSessionsForAgent({ limit: 6, budget })],
  [
    "listSessionsForAgent of one project",
    ({ projectIds }) =>
      (store) =>
        store.listSessionsForAgent({ projectId: projectIds[0], limit: 6, budget }),
  ],
  [
    "getReportSources, first page",
    () => (store) => {
      const page = store.getReportSources({ language: "zh-TW", ...month, budget });
      // The path index is behind the commits (this world never catches it up): the period's hotspot is there all the same.
      if (page.outcome === "report_sources")
        expect(page.report!.risks.map((risk) => risk.label)).toContain("常改的檔案：src/shared.ts");
      return page;
    },
  ],
  [
    "getReportSources, a cursor page",
    ({ store }) => {
      const first = store.getReportSources({ language: "zh-TW", ...month });
      if (first.outcome !== "report_sources") throw new Error(first.outcome);
      const cursor = "nextCursor" in first.completeness ? first.completeness.nextCursor : undefined;
      if (cursor === undefined) throw new Error("the first page is the whole report");
      return (store) => store.getReportSources({ language: "zh-TW", ...month, cursor });
    },
  ],
  ["listSessions", () => (store) => store.listSessions({ trackedOnly: true, limit: 6 })],
  ["listSessionsPage", () => (store) => store.listSessionsPage({ trackedOnly: true, page: 1, pageSize: 6 })],
  ["listSessionsByCursor", () => (store) => store.listSessionsByCursor({ trackedOnly: true }, { limit: 6 })],
  // The path index is behind every version here (as for the report's hotspot): the rows and their facts are still read.
  [
    "getHotspotSessions",
    ({ projectIds }) =>
      (store) =>
        store.getHotspotSessions({ projectId: projectIds[0]!, path: "src/shared.ts", limit: 6 }),
  ],
];

function rows(result: { outcome: string; items?: unknown[]; sources?: unknown[] }): number {
  if (!["sessions", "report_sources", "hotspot_sessions"].includes(result.outcome)) throw new Error(result.outcome);
  return (result.items ?? result.sources)!.length;
}

// An answer is the index sync it needs (a write, so not in the snapshot) and one read transaction:
//   steps = sync ⊔ snapshot and |{ version(e) : e ∈ snapshot }| = 1.
// Another connection commits before every statement of the answer, so two statements that are not in one transaction
// see two versions of the database (`PRAGMA data_version`), whatever they read.
// Limits: `steps` holds only statements prepared on the store's own connection during the answer. One prepared earlier,
// or read through a tag store, is refused by the read probe of `pnpm test:work` ("could not count"); `reads` does hold
// what it reads (see the helper). One read through another connection is not seen by either.
describe("an answer of the Sessions lists reads one snapshot of the database", () => {
  const inputsSeen = new Set<string>();
  const fieldsSeen = new Set<string>();
  let finished = 0;
  for (const [label, prepare] of ANSWERS) {
    it(label, () => {
      const context = world();
      const read = prepare(context);
      // The store has a history: it has given every answer of the table once, at version 0, before the commits begin.
      for (const [, another] of ANSWERS) another(context)(context.store);
      const { value, steps, reads } = withInterleavedCommits(context.db, context.commit, context.searchIndex, () =>
        read(context.store),
      );
      const snapshot = steps.filter((step) => step.place === "snapshot");
      // steps = sync ⊔ snapshot: no statement of the answer is alone or in a write transaction.
      const stray = steps.filter((step) => step.place !== "sync" && step.place !== "snapshot");
      expect(stray.map((step) => `${step.place}: ${step.sql}`)).toEqual([]);
      // One read transaction: one version of the database. (A commit lands before every snapshot statement, so two
      // read transactions are two versions; a sync that writes inside one is refused by SQLite.)
      expect(new Set(snapshot.map((step) => step.version)).size).toBe(1);
      // The sync is over before the snapshot begins: nothing of a later version of the index is in the answer.
      const lastSync = steps.reduce((last, step, index) => (step.place === "sync" ? index : last), -1);
      expect(lastSync).toBeLessThan(steps.indexOf(snapshot[0]!));
      // F(state(n)): the same read with no commit beside it, by a store that has just opened the database (nothing in
      // memory), after state(n) is put back.
      const alone = (n: number) => {
        context.state(n);
        const fresh = new WorkIntelligenceStore(context.path);
        try {
          return read(fresh);
        } finally {
          fresh.close();
        }
      };
      // On the answer itself, whatever way a value came (a cache, a statement prepared earlier, another path): there is
      // one n > 0 with answer = F(state(n)). n is the stamp in the answer.
      const versions = [...new Set([...JSON.stringify(value).matchAll(/§(\d+)/g)].map((match) => Number(match[1])))];
      expect(versions).toHaveLength(1);
      expect(versions[0]).toBeGreaterThan(0);
      // The history of the store under test is version 0: a field that is "adjacent" by STATUSES is another at n.
      expect(versions[0]! % STATUSES.length).not.toBe(0);
      expect(value).toEqual(alone(versions[0]!));
      // Not vacuous: rows, several statements in the snapshot, and a commit landed before each.
      expect(Array.isArray(value) ? value.length : rows(value as never)).toBeGreaterThan(0);
      expect(snapshot.length).toBeGreaterThan(1);
      const last = context.commits();
      expect(last).toBeGreaterThanOrEqual(snapshot.length);
      expect(last).toBeLessThanOrEqual(VERSIONS);
      // The test is closed over the versions 0 … VERSIONS (all it went through, and more) when (1), (2) and (3) hold.
      // They are measured, so a column or a field that is added and that the world does not vary turns this red until
      // it is varied or named.
      // (1) In(answer) ⊆ Var(world): every column a statement of the answer names is a different value in every row at
      //     every version, or is in NOT_EACH with how it varies, or is of a table in UNVARIED.
      const kinds = context.varied(VERSIONS);
      const inputs = [...reads].flatMap((column) => {
        const keys = [...kinds.keys()].filter((key) => key === column || key.startsWith(`${column}$`));
        return keys.length > 0 ? keys : [column];
      });
      const unnamed = inputs
        .filter((column) => !(column.split(".")[0]! in UNVARIED))
        .filter(
          (column) =>
            (kinds.get(column) ?? "not written by state(n)") !==
            ((NOT_EACH[column] ?? NOT_EACH[column.split("$")[0]!])?.[0] ?? "each"),
        )
        .map((column) => `${column}: ${kinds.get(column) ?? "not written by state(n)"}`);
      expect(unnamed).toEqual([]);
      // (2) Every field of the answer is different at every version, or is in NOT_INJECTIVE with how it varies:
      //     ∀ field ∉ NOT_INJECTIVE, ∀ m ≠ n ≤ VERSIONS: F(state(m))[field] ≠ F(state(n))[field].
      //     A field held at one version only says nothing and is left out.
      // (3) A store that lives through all of them answers as F at each: ∀ n ≤ VERSIONS: long(n) = F(state(n)), where one
      //     store gives long(0), long(1), … in turn. With (2), a field kept from any earlier answer is seen.
      const long = new WorkIntelligenceStore(context.path);
      cleanups.unshift(() => long.close());
      const values = new Map<string, Array<[number, string]>>();
      for (let n = 0; n <= VERSIONS; n += 1) {
        const answer = alone(n);
        expect(read(long)).toEqual(answer);
        for (const [field, text] of leaves(answer)) values.set(field, [...(values.get(field) ?? []), [n, text]]);
      }
      const classes = new Map<string, Set<string>>();
      const once = new Set<string>();
      for (const [field, texts] of values) {
        const name = field.replace(/\[[^\]#]+\]/g, "[]");
        if (texts.length < 2) {
          once.add(name);
          continue;
        }
        const distinct = new Set(texts.map(([, text]) => text)).size;
        const kind =
          distinct === texts.length
            ? "each"
            : distinct === 1
              ? "fixed"
              : texts.every(
                    ([n, text], index) =>
                      index === 0 || texts[index - 1]![0] !== n - 1 || texts[index - 1]![1] !== text,
                  )
                ? "adjacent"
                : "some";
        classes.set(name, (classes.get(name) ?? new Set()).add(kind));
      }
      // Not vacuous: every field is held at two versions or more by some row, so how it varies is measured.
      expect([...once].filter((name) => !classes.has(name))).toEqual([]);
      const measured = [...classes]
        .map(([name, kinds]): [string, string] => [
          name,
          kinds.size === 1
            ? [...kinds][0]!
            : [...kinds].every((kind) => kind === "each" || kind === "adjacent")
              ? "adjacent"
              : "some",
        ])
        .filter(([, kind]) => kind !== "each");
      for (const [name, kind] of measured) fieldsSeen.add(`${name}: ${kind}`);
      for (const column of inputs) inputsSeen.add(column).add(column.split("$")[0]!);
      finished += 1;
      expect(
        measured
          .filter(([name, kind]) => NOT_INJECTIVE[name] !== kind)
          .map(([name, kind]) => `${name}: ${kind}`)
          .sort(),
      ).toEqual([]);
    });
  }

  // The neighbors of one Session are ids and two numbers, so no `§n` stamp says which version they are of: this holds the
  // one-transaction half on its own. k70 is never voided by state(n) and its project stays tracked.
  it("getAdjacentSessions", () => {
    const context = world();
    const { id } = context.db.prepare("SELECT id FROM sessions WHERE idempotency_key = 'k70'").get() as { id: string };
    const read = (store: WorkIntelligenceStore) => store.getAdjacentSessions({ sessionId: id, trackedOnly: true });
    const { value, steps } = withInterleavedCommits(context.db, context.commit, context.searchIndex, () =>
      read(context.store),
    );
    const snapshot = steps.filter((step) => step.place === "snapshot");
    expect(steps.filter((step) => step.place !== "sync" && step.place !== "snapshot")).toEqual([]);
    expect(snapshot.length).toBeGreaterThan(1);
    expect(new Set(snapshot.map((step) => step.version)).size).toBe(1);
    expect(value.outcome).toBe("adjacent");
    const atSomeVersion = Array.from({ length: context.commits() }, (_, index) => {
      context.state(index + 1);
      return read(context.store);
    });
    expect(atSomeVersion).toContainEqual(value);
  });

  // The report the Web reads and exports, and a list of it. Its fields are not measured one by one, so this too holds the
  // one-transaction half: the page is not made of a count, a list and a cursor of three versions.
  it.each<[string, (store: WorkIntelligenceStore) => { outcome: string }]>([
    ["getReportPage", (store) => store.getReportPage({ language: "zh-TW", ...month, knowledgeCounts: true })],
    ["getReportList", (store) => store.getReportList("evidence", month)],
    ["exportReport", (store) => store.exportReport({ language: "zh-TW", ...month, format: "json" })],
  ])("%s", (_name, read) => {
    const context = world();
    const { value, steps } = withInterleavedCommits(context.db, context.commit, context.searchIndex, () =>
      read(context.store),
    );
    expect(value.outcome).toMatch(/^report/);
    const snapshot = steps.filter((step) => step.place === "snapshot");
    expect(steps.filter((step) => step.place !== "sync" && step.place !== "snapshot")).toEqual([]);
    expect(snapshot.length).toBeGreaterThan(1);
    expect(new Set(snapshot.map((step) => step.version)).size).toBe(1);
  });

  // Nothing is named that need not be: every entry of the three lists is something an answer above reads or holds.
  it("names no column, table or field that every answer varies", (context) => {
    context.skip(finished < ANSWERS.length, "an answer above is red: what it reads and holds was not all seen");
    expect(Object.keys(NOT_EACH).filter((column) => !inputsSeen.has(column))).toEqual([]);
    expect(
      Object.keys(UNVARIED).filter((table) => ![...inputsSeen].some((column) => column.startsWith(`${table}.`))),
    ).toEqual([]);
    expect(
      Object.entries(NOT_INJECTIVE)
        .map(([name, kind]) => `${name}: ${kind}`)
        .filter((entry) => !fieldsSeen.has(entry)),
    ).toEqual([]);
  });

  // { members of store.ts whose text holds `runReadTransaction(` or `readSessionList(`, which opens one for a list } =
  // { methods in ANSWERS } ∪ { the exclusions below }.
  // It holds what is written in store.ts: a new read there that opens a read transaction must be in the table. It does
  // not hold a read that opens its transaction by another name (an alias of runReadTransaction), a read whose
  // transaction another module opens (store.ts calls it), or a read that opens none; those are for a reviewer.
  it("covers every public read of the store that opens a read transaction", () => {
    const source = readFileSync(new URL("../../packages/storage/src/store.ts", import.meta.url), "utf8");
    const members = source.split(/^ {2}(?=(?:public|private|protected) )/m).slice(1);
    const opening = members
      .filter((member) => /runReadTransaction\(|this\.readSessionList\(/.test(member))
      .map((member) => /^(?:public )?((?:\w+ )?\w+)/.exec(member)![1]!);
    const answered = ANSWERS.map(([label]) => /^\w+/.exec(label)![0]);
    // Not a Sessions list: one Session's detail, two paths, the hotspot ranking (its states and fact checks are in
    // hotspot-projection.test.ts) and the report, whose hotspot read getReportSources' first page makes the same way.
    // Their snapshots are not tested here.
    const excluded = ["getSessionDetailForAgent", "getHotspots", "protected readReport"];
    // The first four are tested on their own above; the last is what the lists read through.
    const alone = [
      ...["getAdjacentSessions", "getReportPage", "getReportList", "exportReport"],
      "private readSessionList",
    ];
    expect([...new Set(opening)].sort()).toEqual([...new Set([...answered, ...alone, ...excluded])].sort());
  });
});
