// An export says what reading the request lists first would have said:
// export(DB, now) = export(markStalled(DB, now), now), and the export writes nothing.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectDataExportScope } from "../../packages/core/src/index.js";
import { BackupExportStore } from "../../packages/storage/src/backup-export-store.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const roots: string[] = [];
const stores: WorkIntelligenceStore[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const NOW = new Date("2031-05-01T12:00:00.000Z");
const TIMEOUT_MS = 30 * 60 * 1000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const REQUEST_TABLES = [
  "agent_review_requests",
  "knowledge_candidate_requests",
  "metadata_backfill_requests",
  "report_synthesis_requests",
  "outstanding_cleanup_requests",
] as const;

const SCOPED = { scope_type: "project", source_session_ids_json: "[]" };
const COLUMNS: Record<(typeof REQUEST_TABLES)[number], Record<string, string>> = {
  agent_review_requests: { idempotency_key: "review", item_count: "0" },
  knowledge_candidate_requests: {},
  metadata_backfill_requests: { idempotency_key: "backfill", ...SCOPED },
  report_synthesis_requests: {
    idempotency_key: "report",
    ...SCOPED,
    period: "day",
    range_from: "2030-01-01",
    range_to: "2030-01-01",
    time_zone: "UTC",
    calendar_key: "k",
    // Previous day, the day, its five slot hours, the next day.
    calendar_json: JSON.stringify([0, 24, 24, 27, 30, 33, 36, 48].map((hour) => Date.UTC(2029, 11, 31, hour))),
  },
  // A cleanup request is never processing, so it never stalls, however old.
  outstanding_cleanup_requests: { idempotency_key: "cleanup", item_count: "0" },
};

function insert(db: DatabaseSync, table: string, row: Record<string, string>): void {
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...Object.values(row),
  );
}

/** A tracked and a paused project, each with a request of every kind that was last active at `startedAt`. */
function seed(startedAt: string) {
  const root = mkdtempSync(join(tmpdir(), "wi-export-stalled-"));
  roots.push(root);
  const file = join(root, "work.sqlite");
  const store = new WorkIntelligenceStore(file);
  stores.push(store);
  const projects = ["tracked", "paused"].map((status) => {
    const path = join(root, status);
    mkdirSync(path);
    const { id } = store.addProject(status, path);
    store.updateProject(id, { status: "tracked" });
    for (const table of REQUEST_TABLES) {
      const cleanup = table === "outstanding_cleanup_requests";
      insert(store.databaseHandle, table, {
        id: `${table}-${status}`,
        project_id: id,
        status: cleanup ? "pending" : "processing",
        requested_at: startedAt,
        // A completion time left on a processing row is cleared by the marking, so an export clears it too.
        ...(cleanup ? {} : { started_at: startedAt, completed_at: startedAt }),
        ...COLUMNS[table],
        ...(COLUMNS[table].idempotency_key ? { idempotency_key: `${table}-${status}` } : {}),
      });
    }
    if (status === "paused") store.updateProject(id, { status: "paused" });
    return { id, path };
  });
  return { root, file, store, tracked: projects[0]! };
}

function readEveryQueue(store: WorkIntelligenceStore, projectId: string): void {
  store.listAgentReviewRequests({ projectId });
  store.listKnowledgeCandidates({});
  store.listMetadataBackfillRequests({});
  store.listReportSynthesisRequests({});
  store.listOutstandingCleanupRequests({ projectId });
}

const stored = (db: DatabaseSync) =>
  REQUEST_TABLES.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());

/** The file both export paths write, which must be the same text, and nothing written to the database. */
async function exported(file: string, root: string, scope: ProjectDataExportScope, name: string): Promise<string> {
  const lean = new BackupExportStore(file, { expectedSchemaVersion: LATEST_SCHEMA_VERSION });
  const reader = new DatabaseSync(file, { readOnly: true });
  try {
    const version = () => reader.prepare("PRAGMA data_version").get();
    const before = version();
    const target = join(root, `${name}.json`);
    await lean.writeProjectData(scope, target);
    const text = readFileSync(target, "utf8");
    expect(JSON.stringify(await lean.exportProjectData(scope))).toBe(text);
    expect(version()).toEqual(before);
    return text;
  } finally {
    reader.close();
    lean.close();
  }
}

/** What an import of the file into an empty database holds. */
function imported(text: string) {
  const root = mkdtempSync(join(tmpdir(), "wi-export-stalled-target-"));
  roots.push(root);
  const store = new WorkIntelligenceStore(join(root, "work.sqlite"));
  stores.push(store);
  const data = JSON.parse(text) as ProjectDataExport;
  store.importProjectData({ bundle: data });
  return stored(store.databaseHandle);
}

const AGES = [
  { name: "under the timeout", ms: TIMEOUT_MS - 1, stalls: false },
  { name: "exactly at the timeout", ms: TIMEOUT_MS, stalls: false },
  { name: "over the timeout", ms: TIMEOUT_MS + 1, stalls: true },
];

describe("an export of requests that stalled", () => {
  for (const { name, ms, stalls } of AGES) {
    for (const type of ["all", "project"] as const) {
      it(`${name}, ${type} scope, is the same whether the lists were read first`, async () => {
        vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
        const { root, file, store, tracked } = seed(ago(ms));
        const scope: ProjectDataExportScope = type === "all" ? { type } : { type, projectId: tracked.id };
        const untouched = stored(store.databaseHandle);

        const direct = await exported(file, root, scope, "direct");
        // The API's own connection can write, and its export must not either.
        expect(JSON.stringify(store.exportProjectData(scope))).toBe(direct);
        const written = join(root, "store.json");
        store.writeProjectDataExport(scope, written);
        expect(readFileSync(written, "utf8")).toBe(direct);
        expect(stored(store.databaseHandle)).toEqual(untouched);

        readEveryQueue(store, tracked.id);
        const afterReading = await exported(file, root, scope, "read");
        expect(afterReading).toBe(direct);
        expect(imported(afterReading)).toEqual(imported(direct));

        const { tables } = JSON.parse(direct) as ProjectDataExport;
        for (const table of REQUEST_TABLES.slice(0, 4)) {
          const row = tables[table].find((entry) => entry.id === `${table}-tracked`)!;
          expect(row.status).toBe(stalls ? "failed" : "processing");
          if (stalls) expect(row.failure_reason).toContain("超過 30 分鐘");
        }
        if (type === "all") {
          // The backfill queue leaves the requests of a project that is not tracked as they are.
          const paused = tables.metadata_backfill_requests.find((entry) => String(entry.id).endsWith("paused"))!;
          expect(paused.status).toBe("processing");
        }
      });
    }
  }
});
