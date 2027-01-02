import { copyFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localTimeZone } from "../../packages/shared/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/** Values of TZ under which Node reports a fixed offset, a slashless name, nothing or `Etc/Unknown`. */
const HOSTS = ["GMT", "EST5EDT", "CST-8", "UTC0", ""];
/** The newest schema a released 1.7 build wrote. */
const RELEASED_SAMPLE = resolve(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const hostZone = process.env.TZ;
const directories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (hostZone === undefined) delete process.env.TZ;
  else process.env.TZ = hostZone;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function upgradedCopy(): string {
  const directory = makeTemporaryDirectory("work-intelligence-local-zone-");
  directories.push(directory);
  const path = join(directory, "work.db");
  copyFileSync(RELEASED_SAMPLE, path);
  return path;
}

describe("a host whose time zone name is unusual", () => {
  it.each(HOSTS)("opens, upgrades and reads dated pages when TZ is %j", (tz) => {
    process.env.TZ = tz;
    for (const path of [":memory:", upgradedCopy()]) {
      const store = new WorkIntelligenceStore(path);
      try {
        expect(store.getReport({ language: "zh-TW", period: "day", date: "2026-01-02" }).outcome).toBe("report");
        expect(store.getTimeline({}).outcome).toBe("timeline");
      } finally {
        store.close();
      }
    }
  });
});

// Windows reads `TZ` by its own rules, so the expected day and zone are what the host itself says.
describe("a host set to a fixed whole-hour offset without a zone name", () => {
  it.each([":memory:", "upgraded"])("files work of 19:00 UTC under the host's own day (%s)", (database) => {
    process.env.TZ = "CST-8";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-01T19:00:00.000Z"));
    const path = database === "upgraded" ? upgradedCopy() : ":memory:";
    const root = makeTemporaryDirectory("work-intelligence-local-zone-project-");
    directories.push(root);
    const store = new WorkIntelligenceStore(path);
    try {
      store.updateProject(store.addProject("Synthetic orchard", root).id, { status: "tracked" });
      store.finalizeSession({ projectRoot: root, idempotencyKey: "night", title: "Night", summary: "Synthetic." });
      const sessionsOn = (date: string) => {
        const result = store.getReport({ language: "zh-TW", period: "day", date });
        return result.outcome === "report" ? result.totals.sessions : result.outcome;
      };
      const today = new Date().getDate();
      expect([sessionsOn("2026-07-01"), sessionsOn("2026-07-02")]).toEqual(today === 2 ? [0, 1] : [1, 0]);
    } finally {
      store.close();
    }
  });

  // The upgrade from 1.7 writes the zone (migration 50) and a later step clears it again with the request's calendar,
  // so the written value is read where it is bound.
  it("upgrades a 1.7 synthesis request, writing that zone on the way", () => {
    process.env.TZ = "CST-8";
    const path = upgradedCopy();
    const before = new DatabaseSync(path);
    before.exec(`INSERT INTO report_synthesis_requests
      (id, idempotency_key, scope_type, period, range_from, range_to, status, requested_at, source_session_ids_json)
      VALUES ('request-1', 'key-1', 'all', 'day', '2026-07-02', '2026-07-02', 'pending', '2026-07-01T19:00:00.000Z', '[]')`);
    before.close();
    const written: unknown[] = [];
    const prepare = DatabaseSync.prototype.prepare;
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql: string) {
      const statement = prepare.call(this, sql);
      if (sql.startsWith("UPDATE report_synthesis_requests SET time_zone = ?")) {
        const run = statement.run.bind(statement);
        statement.run = ((zone: string) => {
          written.push(zone);
          return run(zone);
        }) as typeof statement.run;
      }
      return statement;
    });

    new WorkIntelligenceStore(path).close();

    expect(written).toEqual([localTimeZone()]);
    const after = new DatabaseSync(path, { readOnly: true });
    expect(after.prepare("SELECT status, time_zone FROM report_synthesis_requests").get()).toEqual({
      status: "failed",
      time_zone: null,
    });
    after.close();
  });
});
