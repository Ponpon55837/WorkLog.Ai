import { type ChildProcess, spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  isProjectionCurrent,
  runProjectionSlice,
  type ProjectionDefinition,
} from "../../packages/storage/src/projector/projector.js";
import { endChildren } from "../helpers/end-children.js";
import { addItem, addRef, checkpointOf, F, openToy, rebuilt, seed, stored } from "../helpers/projector-toy.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const ROOT = resolve(import.meta.dirname, "../..");
const WORKER = join(ROOT, "tests/helpers/projector-worker.ts");
const loader = pathToFileURL(createRequire(join(ROOT, "apps/server/package.json")).resolve("tsx/esm")).href;

const directories: string[] = [];
const connections: DatabaseSync[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  await endChildren(children);
  for (const db of connections.splice(0)) db.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Not the product's default, so a slice that writes a fixed value back shows. */
const BUSY_TIMEOUT = 4321;

/** A file database with F's state row; its own busy_timeout is long. */
function file(): { path: string; db: DatabaseSync } {
  const directory = makeTemporaryDirectory("work-intelligence-projector-");
  directories.push(directory);
  const path = join(directory, "toy.sqlite");
  const db = openToy(path);
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT}`);
  seed(db, F);
  connections.push(db);
  return { path, db };
}

function other(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000");
  connections.push(db);
  return db;
}

/** A worker process, with its output lines in order. */
function worker(mode: string, path: string) {
  const child = spawn(process.execPath, ["--import", loader, WORKER, mode, path], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  children.push(child);
  const lines: string[] = [];
  const waiting: Array<(line: string) => void> = [];
  createInterface({ input: child.stdout! }).on("line", (line) => {
    const next = waiting.shift();
    if (next) next(line);
    else lines.push(line);
  });
  return {
    line: () => new Promise<string>((done) => (lines.length ? done(lines.shift()!) : waiting.push(done))),
    go: () => child.stdin!.write("go\n"),
  };
}

describe("projector across processes", () => {
  it("processes: another writer makes a slice busy at once, the checkpoint stays, and that writer commits", async () => {
    const { path, db } = file();
    addItem(db, "a");
    const before = checkpointOf(db, F);
    const holder = worker("hold", path);
    expect(await holder.line()).toBe("held");
    const started = Date.now();
    expect(runProjectionSlice(db, F, "changes", { maxEntities: 10 })).toEqual({ busy: true });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(checkpointOf(db, F)).toBe(before);
    expect((db.prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout).toBe(BUSY_TIMEOUT);
    holder.go();
    expect(await holder.line()).toBe("committed");
    expect(runProjectionSlice(db, F, "changes", { maxEntities: 10 })).toEqual({ busy: false, units: 2 });
  }, 60_000);

  it("processes: two sweeping processes apply every revision exactly once", async () => {
    const { path, db } = file();
    const ids = Array.from({ length: 60 }, (_, i) => `i${String(i).padStart(2, "0")}`);
    for (const id of ids) {
      addItem(db, id);
      addRef(db, `r${id}`, id, "t");
    }
    const sweepers = [worker("sweep", path), worker("sweep", path)];
    for (const sweeper of sweepers) expect(await sweeper.line()).toBe("held");
    for (const sweeper of sweepers) sweeper.go();
    // Both take part: the run is of no use if one did all of it before the other started.
    for (const sweeper of sweepers) expect(await sweeper.line()).toBe("took");
    for (const sweeper of sweepers) sweeper.go();
    const results = await Promise.all(
      sweepers.map(async (sweeper) => JSON.parse(await sweeper.line()) as { applied: string[]; units: number }),
    );
    expect(results.flatMap(({ applied }) => applied).sort()).toEqual(ids);
    expect(results[0]!.units + results[1]!.units).toBe(ids.length);
    expect(isProjectionCurrent(db, F)).toBe(true);
    expect(stored(db).cites).toEqual(rebuilt(db).cites);
  }, 60_000);

  it("processes: the checkpoint is read inside the lock, after another process's slice", () => {
    const { path, db } = file();
    for (const id of ["a", "b"]) addItem(db, id);
    const applied: string[] = [];
    const recording: ProjectionDefinition = {
      ...F,
      derive: (source, owner) => (applied.push(owner.id), F.derive(source, owner)),
    };
    const second = other(path);
    // The other connection runs a whole slice just before this one asks for the lock.
    const exec = db.exec.bind(db);
    db.exec = (sql: string) => {
      if (sql === "BEGIN IMMEDIATE") runProjectionSlice(second, recording, "changes", { maxEntities: 1 });
      exec(sql);
    };
    expect(runProjectionSlice(db, recording, "changes", { maxEntities: 1 })).toEqual({ busy: false, units: 1 });
    expect(applied).toEqual(["a", "b"]);
  });

  it("processes: two processes start one build, and the second goes on from where the first stands", () => {
    const { path, db } = file();
    for (const id of ["a", "b", "c", "d"]) addItem(db, id);
    db.exec("DELETE FROM projection_state");
    const applied: string[] = [];
    const recording: ProjectionDefinition = {
      ...F,
      derive: (source, owner) => (applied.push(owner.id), F.derive(source, owner)),
    };
    const second = other(path);
    const exec = db.exec.bind(db);
    let first = true;
    db.exec = (sql: string) => {
      // The other connection begins the build and walks one batch just before this one asks for the lock.
      if (first && sql === "BEGIN IMMEDIATE") {
        first = false;
        runProjectionSlice(second, recording, "walk", { maxEntities: 2 });
      }
      exec(sql);
    };
    expect(runProjectionSlice(db, recording, "walk", { maxEntities: 2 })).toEqual({ busy: false, units: 2 });
    expect(applied).toEqual(["a", "b", "c", "d"]);
  });

  it("processes: a build killed between batches goes on from its stored position", () => {
    const { path, db } = file();
    for (const id of ["a", "b", "c", "d"]) addItem(db, id);
    db.exec("DELETE FROM projection_state; DELETE FROM record_changes");
    const applied: string[] = [];
    const recording: ProjectionDefinition = {
      ...F,
      derive: (source, owner) => (applied.push(owner.id), F.derive(source, owner)),
    };
    const early = other(path);
    runProjectionSlice(early, recording, "walk", { maxEntities: 2 });
    early.close();
    connections.splice(connections.indexOf(early), 1);
    runProjectionSlice(db, recording, "walk", { maxEntities: 2 });
    expect(applied).toEqual(["a", "b", "c", "d"]);
    expect(isProjectionCurrent(db, F)).toBe(false);
    runProjectionSlice(db, recording, "walk", { maxEntities: 2 });
    expect(isProjectionCurrent(db, F)).toBe(true);
  });

  it("processes: a slice commits while another process reads an earlier snapshot, which still agrees", () => {
    const { path, db } = file();
    addItem(db, "a");
    const reader = other(path);
    reader.exec("BEGIN");
    const view = () => ({
      checkpoint: checkpointOf(reader, F),
      current: isProjectionCurrent(reader, F),
      ...stored(reader),
    });
    const before = view();
    expect(before.current).toBe(false);
    addRef(db, "r", "a", "t");
    expect(runProjectionSlice(db, F, "changes", { maxEntities: 10 })).toEqual({ busy: false, units: 1 });
    expect(view()).toEqual(before);
    reader.exec("COMMIT");
    expect(view().current).toBe(true);
    expect(view().cites).toEqual([{ src: "a", dst: "t", weight: 1 }]);
  });
});
