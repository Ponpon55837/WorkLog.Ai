import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { truncateWal } from "../../packages/storage/src/sqlite-transaction.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const REPOSITORY = join(import.meta.dirname, "../..");
const cleanups: Array<() => void> = [];

function productSources(): string[] {
  return ["packages", "apps"].flatMap((group) =>
    readdirSync(join(REPOSITORY, group)).flatMap((name) => {
      const source = join(REPOSITORY, group, name, "src");
      try {
        return readdirSync(source, { recursive: true, encoding: "utf8" })
          .filter((file) => /\.(ts|mts|vue|mjs)$/.test(file))
          .map((file) => join(source, file));
      } catch {
        return [];
      }
    }),
  );
}

function busyTimeoutOf(db: DatabaseSync): unknown {
  return db.prepare("PRAGMA busy_timeout").get()?.timeout;
}

function world() {
  const directory = makeTemporaryDirectory("work-intelligence-wal-truncation-");
  const file = join(directory, "a.sqlite");
  const writer = new DatabaseSync(file);
  writer.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; CREATE TABLE t (x); INSERT INTO t VALUES (1)");
  const reader = new DatabaseSync(file);
  cleanups.push(() => {
    reader.close();
    writer.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { writer, reader };
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("truncateWal", () => {
  it("is the only checkpoint the product runs", () => {
    const sources = productSources();
    const calls = sources.flatMap((file) =>
      Array.from(readFileSync(file, "utf8").matchAll(/wal_checkpoint/gi), () =>
        relative(REPOSITORY, file).replaceAll("\\", "/"),
      ),
    );
    expect(sources.length).toBeGreaterThan(500);
    expect(calls).toEqual(["packages/storage/src/sqlite-transaction.ts"]);
  });

  it("answers at once while a reader holds the WAL up, without the connection's wait, and puts the wait back", () => {
    const { writer, reader } = world();
    reader.exec("BEGIN");
    reader.prepare("SELECT x FROM t").all();
    writer.exec("INSERT INTO t VALUES (2)");
    const prepare = writer.prepare.bind(writer);
    const waits: unknown[] = [];
    writer.prepare = (sql: string) => {
      if (sql.includes("wal_checkpoint")) waits.push(prepare("PRAGMA busy_timeout").get()?.timeout);
      return prepare(sql);
    };

    expect(truncateWal(writer)).toBe(false);
    expect(waits).toEqual([0]);
    expect(busyTimeoutOf(writer)).toBe(5000);

    reader.exec("COMMIT");
    expect(truncateWal(writer)).toBe(true);
  });
});
