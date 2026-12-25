import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

/** Values of TZ under which Node reports a fixed offset, a slashless name, nothing or `Etc/Unknown`. */
const HOSTS = ["GMT", "EST5EDT", "CST-8", "UTC0", ""];
/** The newest schema a released 1.7 build wrote. */
const RELEASED_SAMPLE = resolve(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const hostZone = process.env.TZ;
const directories: string[] = [];

afterEach(() => {
  process.env.TZ = hostZone;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function upgradedCopy(): string {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-local-zone-"));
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
