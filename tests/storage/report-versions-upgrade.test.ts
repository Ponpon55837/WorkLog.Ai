// MF4 upgrade (B12, B13 1.7 conversion): a 1.7 database's is_current flags become records, open requests are closed.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { legacyReportReplacements, LEGACY_OPEN_REQUEST_REASON } from "../../packages/storage/src/report-versions.js";

const directories: string[] = [];
const zone = process.env.TZ;

afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Version {
  id: string;
  day: string;
  createdAt: string;
  current: 0 | 1;
}

/** A copy of the schema-46 sample with synthetic report rows in it, as 1.7 wrote them. */
function legacyDatabase(versions: Version[], openRequests: Array<{ id: string; status: string }>) {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-report-upgrade-"));
  directories.push(directory);
  const path = join(directory, "wi.sqlite");
  copyFileSync(resolve(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite"), path);
  const db = new DatabaseSync(path);
  const projectId = (db.prepare("SELECT id FROM projects ORDER BY id LIMIT 1").get() as { id: string }).id;
  // The sample's roots are POSIX paths; on Windows one resolves to another drive's path and the project reads as
  // unregistered. A real folder of this host keeps the policy check about the project, not the host.
  const root = join(directory, "project");
  mkdirSync(root);
  db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(canonicalizeProjectRoot(root), projectId);
  const request = db.prepare(
    `INSERT INTO report_synthesis_requests (id, idempotency_key, scope_type, project_id, period, range_from, range_to,
       status, requested_at) VALUES (?, ?, 'project', ?, 'day', ?, ?, ?, '2026-01-01T00:00:00.000Z')`,
  );
  for (const open of openRequests) request.run(open.id, open.id, projectId, "2026-02-01", "2026-02-01", open.status);
  const summary = db.prepare(
    `INSERT INTO report_summaries (id, request_id, period, range_from, range_to, project_id, title, executive_summary,
       generated_by_agent, prompt_version, created_at, is_current)
     VALUES (?, ?, 'day', ?, ?, ?, 'Fictional', 'A fictional day.', 'claude', 'v', ?, ?)`,
  );
  for (const version of versions) {
    request.run(`r-${version.id}`, `r-${version.id}`, projectId, version.day, version.day, "completed");
    summary.run(version.id, `r-${version.id}`, version.day, version.day, projectId, version.createdAt, version.current);
  }
  db.close();
  return { directory, path, projectId };
}

describe("the 1.7 upgrade of report versions", () => {
  // Gate B13 (1.7 conversion).
  it("turns one flagged older version into records, leaves every other group without records, and fails open requests", () => {
    const at = (day: number) => `2026-01-0${day}T00:00:00.000Z`;
    const versions: Version[] = [
      // G1: the flag names an older version: it stays current.
      { id: "g1-old", day: "2026-01-01", createdAt: at(1), current: 1 },
      { id: "g1-new", day: "2026-01-01", createdAt: at(2), current: 0 },
      { id: "g1-newer", day: "2026-01-01", createdAt: at(3), current: 0 },
      // G2: the flag names the latest: no record is needed.
      { id: "g2-old", day: "2026-01-02", createdAt: at(1), current: 0 },
      { id: "g2-new", day: "2026-01-02", createdAt: at(2), current: 1 },
      // G3: two flags name no winner; G4: none.
      { id: "g3-a", day: "2026-01-03", createdAt: at(1), current: 1 },
      { id: "g3-b", day: "2026-01-03", createdAt: at(2), current: 1 },
      { id: "g4-a", day: "2026-01-04", createdAt: at(1), current: 0 },
      { id: "g4-b", day: "2026-01-04", createdAt: at(2), current: 0 },
      // G5: equal times, IDs compared as UTF-8 bytes (U+FFFF sorts before an astral character there, not in UTF-16).
      { id: "￿", day: "2026-01-05", createdAt: at(1), current: 1 },
      { id: "\u{1F600}", day: "2026-01-05", createdAt: at(1), current: 0 },
    ];
    const legacy = legacyDatabase(versions, [
      { id: "open-pending", status: "pending" },
      { id: "open-processing", status: "processing" },
    ]);
    process.env.TZ = "America/Denver";
    const store = new WorkIntelligenceStore(legacy.path, { backup: { directory: join(legacy.directory, "backups") } });
    try {
      const db = (store as unknown as { db: DatabaseSync }).db;
      const records = db
        .prepare("SELECT id, replaced_id, replaced_by_id, calendar_key FROM report_summary_replacements ORDER BY id")
        .all()
        .map((row) => ({ ...row }));
      expect(records).toEqual(
        [
          { replaced_id: "g1-new", replaced_by_id: "g1-old" },
          { replaced_id: "g1-newer", replaced_by_id: "g1-old" },
          { replaced_id: "\u{1F600}", replaced_by_id: "￿" },
        ]
          .map((record) => ({
            id: JSON.stringify([record.replaced_id, record.replaced_by_id]),
            ...record,
            calendar_key: null,
          }))
          .sort((left, right) => Buffer.compare(Buffer.from(left.id), Buffer.from(right.id))),
      );
      const columns = (
        db.prepare("SELECT name FROM pragma_table_info('report_summaries')").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
      expect(columns).not.toContain("is_current");
      expect(columns).toContain("calendar_key");
      const current = (date: string) => {
        const listed = store.listReportSummaries({ period: "day", date, projectId: legacy.projectId });
        if (listed.outcome !== "report_summaries") throw new Error("Expected summaries.");
        return listed.summaries.map((summary) => summary.id);
      };
      // Legacy versions carry no calendar: they list under the day's dates in whatever zone the process runs.
      expect(current("2026-01-01")).toEqual(["g1-old"]);
      expect(current("2026-01-02")).toEqual(["g2-new"]);
      expect(current("2026-01-03")).toEqual(["g3-b"]);
      expect(current("2026-01-04")).toEqual(["g4-b"]);
      expect(current("2026-01-05")).toEqual(["￿"]);
      for (const id of ["open-pending", "open-processing"]) {
        expect(store.getReportSynthesisRequest(id)).toMatchObject({
          request: { status: "failed", failureReason: LEGACY_OPEN_REQUEST_REASON },
        });
      }
      const calendars = db
        .prepare("SELECT DISTINCT time_zone, calendar_json, calendar_key FROM report_synthesis_requests")
        .all()
        .map((row) => ({ ...row }));
      expect(calendars).toEqual([{ time_zone: null, calendar_json: null, calendar_key: null }]);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      store.close();
    }
  });

  // Gate B13 (1.7 conversion, byte order).
  it("compares legacy versions as SQL does: created_at, then ID, on UTF-8 bytes", () => {
    expect(
      legacyReportReplacements([
        { id: "￿", created_at: "t", is_current: 1 },
        { id: "\u{1F600}", created_at: "t", is_current: 0 },
      ]),
    ).toEqual([{ replaced_id: "\u{1F600}", replaced_by_id: "￿" }]);
    expect(
      legacyReportReplacements([
        { id: "\u{1F600}", created_at: "t", is_current: 1 },
        { id: "￿", created_at: "t", is_current: 0 },
      ]),
    ).toEqual([]);
  });
});
