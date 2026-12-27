import crypto from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "./build.mjs";

/*
 * Two builds' stores that live the same history: the clock stands still between writes, and every id comes from one
 * stream that both sides draw from the same place. So after the same writes their facts are equal, and so are the
 * answers of readers that differ in how they are stored only.
 */

/** @typedef {{ build: import("./build.mjs").Build, directory: string, file: string, store: any, db: any }} Side */

const DATABASE_ID = "00000000-0000-4000-8000-000000000000";
const RealDate = Date;
let clock = RealDate.parse("2026-12-01T12:00:00.000Z");
let ids = 0;

/** Replaces this process's clock and ids; call it before a build is loaded. */
export function pinWorld() {
  globalThis.Date = /** @type {any} */ (
    class extends RealDate {
      constructor(/** @type {any[]} */ ...parts) {
        super(.../** @type {[any]} */ (parts.length === 0 ? [clock] : parts));
      }
      static now() {
        return clock;
      }
    }
  );
  /** @type {any} */ (crypto).randomUUID = () => {
    const hex = crypto
      .createHash("sha256")
      .update(`${(ids += 1)}`)
      .digest("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  };
  syncBuiltinESMExports();
}

export const advanceClock = (/** @type {number} */ ms) => {
  clock += ms;
};

/** Park and Miller: `next(n)` is a number below n, the same ones for the same seed. */
export function randomOf(/** @type {number} */ seed) {
  let state = (Math.imul(seed + 1, 2_654_435_761) >>> 0) % 2_147_483_647 || 1;
  const next = (/** @type {number} */ n) => (state = Number((BigInt(state) * 48_271n) % 2_147_483_647n)) % n;
  const pick = (/** @type {readonly any[]} */ list) => list[next(list.length)];
  const some = (/** @type {number} */ most, /** @type {() => any} */ make) =>
    Array.from({ length: next(most + 1) }, make);
  return { next, pick, some };
}

function connect(/** @type {Side} */ side) {
  side.store = openStore(side.build, side.directory, side.file);
  side.db = side.store.databaseHandle;
  side.db.exec("PRAGMA synchronous = OFF");
}

/** @returns {Side} */
export function openSide(/** @type {import("./build.mjs").Build} */ build, /** @type {string} */ directory) {
  /** @type {Side} */
  const side = { build, directory, file: "w.sqlite", store: undefined, db: undefined };
  connect(side);
  // A cursor binds the database's id, which each new file draws at random.
  side.db.prepare("UPDATE change_revisions SET database_id = ?").run(DATABASE_ID);
  side.store.close();
  connect(side);
  return side;
}

/** The process is killed: the file and its log as they are now, opened again without a close or a checkpoint. */
export function killAndReopen(/** @type {Side} */ side) {
  const next = `w-${(ids += 1)}.sqlite`;
  for (const end of ["", "-wal"]) {
    const from = join(side.directory, side.file + end);
    if (existsSync(from)) copyFileSync(from, join(side.directory, next + end));
  }
  side.store.close();
  for (const end of ["", "-wal", "-shm"]) rmSync(join(side.directory, side.file + end), { force: true });
  side.file = next;
  connect(side);
}

/** Runs `read` while another process holds each file's write lock, so that no read can catch its index up. */
export function whileLocked(/** @type {readonly Side[]} */ sides, /** @type {() => void} */ read) {
  const writers = sides.map(({ db, directory, file }) => {
    db.exec("PRAGMA busy_timeout = 1");
    const writer = new DatabaseSync(join(directory, file));
    writer.exec("BEGIN IMMEDIATE");
    return writer;
  });
  read();
  for (const writer of writers) writer.close();
  for (const { db } of sides) db.exec("PRAGMA busy_timeout = 5000");
}

/** What both sides give for the same call, as text: the ids they draw in it are the same ones. */
export function onBoth(/** @type {readonly Side[]} */ sides, /** @type {(side: Side) => unknown} */ call) {
  const first = ids;
  return sides.map((side) => {
    ids = first;
    try {
      return JSON.stringify(call(side), (key, value) => (key === "serverTime" ? undefined : value)) ?? "undefined";
    } catch (error) {
      return `throw ${/** @type {Error} */ (error).message}`;
    }
  });
}

/** A project of another machine as its export gives it, with the Sessions of `inputs`. */
export function bundleOf(
  /** @type {Side} */ { build, directory },
  /** @type {string} */ root,
  /** @type {readonly object[]} */ inputs,
) {
  const other = openStore(build, directory, `other-${(ids += 1)}.sqlite`);
  try {
    mkdirSync(root, { recursive: true });
    const { id } = other.addProject("elsewhere", root);
    other.updateProject(id, { status: "tracked" });
    for (const input of inputs) other.finalizeSession(input);
    return JSON.parse(JSON.stringify(other.exportProjectData({ type: "project", projectId: id })));
  } finally {
    other.close();
  }
}
