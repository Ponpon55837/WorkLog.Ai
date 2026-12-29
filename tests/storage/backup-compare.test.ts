import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compareBackup } from "../../packages/storage/src/backup-compare.js";
import { CompareWorld, issueWorld, olderBackup, raw, truthOf, dropRevisionTable } from "../helpers/compare-world.js";

const faults = vi.hoisted(() => ({ opened: undefined as ((path: string) => void) | undefined }));

vi.mock("../../packages/storage/src/database-connection.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../packages/storage/src/database-connection.js")>();
  return {
    ...actual,
    openDatabaseConnection: (...args: Parameters<typeof actual.openDatabaseConnection>) => {
      faults.opened?.(args[0]);
      return actual.openDatabaseConnection(...args);
    },
  };
});

const roots: string[] = [];
const FIXTURE = fileURLToPath(new URL("../fixtures/upgrade/schema-46.sqlite", import.meta.url));

afterEach(() => {
  faults.opened = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const bytes = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

/** The counts shown, checked against the truth read from whole tables as well as against what the case expects. */
function expectCounts(
  world: CompareWorld,
  source: string,
  onlyCurrent: number,
  onlyBackup: number,
  stateChanged: number,
): void {
  const counts = { onlyCurrent, onlyBackup, stateChanged };
  expect(truthOf(world.path, source)).toEqual(counts);
  expect(compareBackup(source, world.path)).toMatchObject({ status: "compared", ...counts });
}

describe("compareBackup counts", () => {
  it("counts the issue's table as 1 / 1 / 1, an old completion date included", () => {
    const { world, source } = issueWorld(roots);
    expectCounts(world, source, 1, 1, 1);
  });

  it("counts one Session whose verification and void both change once", () => {
    const world = CompareWorld.create(roots);
    const a = world.add("failed");
    const source = world.backup("chosen");
    world.verify(a, "passed");
    world.voided(a, true);
    expectCounts(world, source, 0, 0, 1);
  });

  it("counts a pass that gained an open gap, as the lists show it", () => {
    const world = CompareWorld.create(roots);
    const a = world.add("passed");
    const source = world.backup("chosen");
    world.verify(a, "passed", "corrected", ["Not tried on a phone"]);
    expectCounts(world, source, 0, 0, 1);
  });

  it("counts a void alone", () => {
    const world = CompareWorld.create(roots);
    const a = world.add();
    const source = world.backup("chosen");
    world.voided(a, true);
    expectCounts(world, source, 0, 0, 1);
  });

  it("counts a verification given where there was none", () => {
    const world = CompareWorld.create(roots);
    const a = world.add(null);
    world.add(null);
    const source = world.backup("chosen");
    world.verify(a, "passed");
    expectCounts(world, source, 0, 0, 1);
  });

  it("counts nothing when both sides are equal", () => {
    const world = CompareWorld.create(roots);
    world.add();
    world.voided(world.add("failed"), true);
    expectCounts(world, world.backup("chosen"), 0, 0, 0);
  });

  it("does not count another void time, other words of a verification or another title", () => {
    const world = CompareWorld.create(roots);
    const a = world.add("failed");
    world.voided(a, true);
    const b = world.add("passed");
    const source = world.backup("chosen");
    world.voided(a, false);
    world.voided(a, true);
    world.verify(b, "passed", "other words");
    world.retitle(b, "Another title");
    expectCounts(world, source, 0, 0, 0);
  });

  it("counts against an empty side", () => {
    const world = CompareWorld.create(roots);
    const empty = world.backup("empty");
    const a = world.add();
    const full = world.backup("full");
    expectCounts(world, empty, 1, 0, 0);
    world.remove(a);
    expectCounts(world, full, 0, 1, 0);
  });

  it("pairs IDs of every script without order, and reads a verification that is not JSON", () => {
    const world = CompareWorld.create(roots);
    world.add();
    const put = (id: string, verification: string | null): void => {
      raw(world.path, (db) => {
        const columns = (db.prepare("SELECT name FROM pragma_table_info('sessions')").all() as Array<{ name: string }>)
          .map((column) => column.name)
          .filter((name) => !["walk_seq", "change_seq", "content_seq", "vv"].includes(name));
        const given: Record<string, string> = { id: "?1", idempotency_key: "?1", verification_json: "?2" };
        db.prepare(
          `INSERT INTO sessions (${columns}) SELECT ${columns.map((name) => given[name] ?? name)} FROM sessions LIMIT 1`,
        ).run(id, verification);
      });
    };
    // U+FF5E sorts before U+1F600 in UTF-8 and after it in UTF-16.
    put("\u{1F600}", "not json");
    put("a", null);
    const source = world.backup("chosen");
    put("\uFF5E", null);
    put("é", '{"status":"passed"}');
    expectCounts(world, source, 2, 0, 0);
  });

  it("counts committed work that is still in the WAL", () => {
    const world = CompareWorld.create(roots);
    world.add();
    const source = world.backup("chosen");
    world.start();
    raw(world.path, (db) => db.exec("PRAGMA wal_checkpoint(TRUNCATE)"));
    world.add();
    expect(statSync(`${world.path}-wal`).size).toBeGreaterThan(0);
    expectCounts(world, source, 1, 0, 0);
    world.stop();
  });

  it("changes neither file", () => {
    const { world, source } = issueWorld(roots);
    const before = [bytes(world.path), bytes(source)];
    compareBackup(source, world.path);
    expect([bytes(world.path), bytes(source)]).toEqual(before);
  });

  it("matches the truth over random histories", () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      let state = seed;
      const below = (n: number): number => {
        state = (state * 48271) % 2147483647;
        return state % n;
      };
      const world = CompareWorld.create(roots);
      const step = (): void => {
        const ids = world.ids();
        const kind = ids.length < 2 ? 0 : below(5);
        const id = ids[below(Math.max(1, ids.length))] ?? "";
        if (kind === 0)
          world.add((["passed", "failed", "in_progress", "not_run", null] as const)[below(5)], below(900));
        else if (kind === 1) world.verify(id, (["passed", "failed", "not_run"] as const)[below(3)]!, `s${below(99)}`);
        else if (kind === 2) world.voided(id, below(3) > 0);
        else if (kind === 3) world.remove(id);
        else world.retitle(id, `t${below(99)}`);
      };
      for (let i = below(4) + 1; i > 0; i -= 1) step();
      const source = world.backup("chosen");
      for (let i = below(6); i > 0; i -= 1) step();
      expect({ seed, ...compareBackup(source, world.path) }).toMatchObject({
        seed,
        status: "compared",
        ...truthOf(world.path, source),
      });
    }
  }, 120_000);
});

describe("compareBackup reasons", () => {
  const notComparable = (reason: string) => ({ status: "not-comparable", reason });

  it("says there is no current database", () => {
    const { world, source } = issueWorld(roots);
    rmSync(world.path);
    const shown = compareBackup(source, world.path);
    expect(shown).toMatchObject({ ...notComparable("no-current"), expected: { current: "absent" } });
    expect(shown).not.toHaveProperty("onlyCurrent");
  });

  it("says the current database cannot be read, and still keys it", () => {
    const { world, source } = issueWorld(roots);
    writeFileSync(world.path, "not a database at all, only text".repeat(200));
    expect(compareBackup(source, world.path)).toMatchObject({
      ...notComparable("current-unreadable"),
      expected: { current: "unreadable" },
    });
  });

  it.each([
    ["no revision table", dropRevisionTable],
    ["no revision row", (path: string) => raw(path, (db) => db.exec("DELETE FROM change_revisions"))],
  ])("gives no key to a current database with %s, and still keys the backup", (_name, strip) => {
    const { world, source } = issueWorld(roots);
    strip(world.path);
    const { expected } = compareBackup(source, world.path);
    expect(expected).not.toHaveProperty("current");
    expect(expected.source).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    [
      "an older backup",
      "source",
      "DELETE FROM schema_migrations WHERE version = (SELECT max(version) FROM schema_migrations)",
    ],
    [
      "a newer current database",
      "current",
      "INSERT INTO schema_migrations (version, name, applied_at) SELECT max(version) + 1, 'future', '2027-01-01T00:00:00.000Z' FROM schema_migrations",
    ],
    [
      "an older current database",
      "current",
      "DELETE FROM schema_migrations WHERE version = (SELECT max(version) FROM schema_migrations)",
    ],
  ])("says %s of the same database is not in this version's format", (_name, side, sql) => {
    const { world, source } = issueWorld(roots);
    raw(side === "source" ? source : world.path, (db) => db.exec(sql));
    expect(compareBackup(source, world.path)).toMatchObject(notComparable("other-schema"));
  });

  it("says a backup of another database is one before it says anything about its format", () => {
    const { world } = issueWorld(roots);
    expect(compareBackup(olderBackup(world, FIXTURE), world.path)).toMatchObject(notComparable("different-lineage"));
  });

  it("says a backup of another database cannot be compared", () => {
    const { world } = issueWorld(roots);
    const { source } = issueWorld(roots);
    raw(source, (db) => db.exec("UPDATE schema_migrations SET applied_at = '2020-01-01T00:00:00.000Z'"));
    expect(compareBackup(source, world.path)).toMatchObject(notComparable("different-lineage"));
  });

  it("throws for a backup that cannot be read, rather than giving counts", () => {
    const { world } = issueWorld(roots);
    const broken = join(world.root, "broken.bak");
    writeFileSync(broken, "not a database at all, only text".repeat(200));
    expect(() => compareBackup(broken, world.path)).toThrow();
  });

  it("keys the backup before it reads it, so a file changed meanwhile no longer matches", () => {
    const { world, source } = issueWorld(roots);
    const before = bytes(source);
    faults.opened = (path) => {
      if (path === world.path) appendFileSync(source, "changed while compared");
    };
    expect(compareBackup(source, world.path).expected.source).toBe(before);
    expect(bytes(source)).not.toBe(before);
  });

  it("keys a backup by its bytes and a non-empty WAL only", () => {
    const { world, source } = issueWorld(roots);
    const first = compareBackup(source, world.path).expected;
    writeFileSync(`${source}-wal`, "");
    expect(compareBackup(source, world.path).expected).toEqual(first);
    const other = join(world.root, "copy.bak");
    copyFileSync(source, other);
    expect(compareBackup(other, world.path).expected.source).toBe(first.source);
  });
});
