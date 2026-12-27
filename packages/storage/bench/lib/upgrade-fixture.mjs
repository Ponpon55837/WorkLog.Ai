import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

/*
 * The upgrade bench's old database as a pure function of (base ref, tier, variant, Node version) (#701): the same
 * inputs give the same bytes, whatever the workspace, the day or the machine's random source. The inputs that are not
 * in that list are fixed here, in the process that builds the file, before it opens one:
 *
 * - `randomUUID` counts, and SQLite's `randomblob` (a migration's `database_id`) hashes a counter;
 * - the clock starts at a fixed instant and advances 1 ms per reading, so rows written one after another stay ordered;
 * - the project roots, which the file stores, are under one directory that does not depend on the workspace.
 *
 * Only a process that exits after building may pin: the measured upgrades run with the real clock and random source.
 */

/** The synthetic timeline (lib/synthetic-scale.mjs) ends on 2026-11-30; the writes that ask for "now" come after it. */
export const FIXTURE_EPOCH_MS = Date.parse("2026-12-01T00:00:00.000Z");

/** Where the project roots live. One build at a time: the builder creates it and fails when it exists. */
export const FIXTURE_ROOT = join(process.platform === "win32" ? tmpdir() : "/tmp", "wi-upgrade-fixture");

/**
 * The index columns of a schema 46 file that copy a stored time (`TimeColumnCopy`): a fact of that file, so it is listed
 * here. The current build's `TIME_COLUMN_COPIES` names its own tables, which the old file does not have.
 */
export const SCHEMA_46_TIME_COPIES = ["search_chunks", "search_paths"].flatMap((table) =>
  [
    { value: "session", source: { table: "sessions", column: "completed_at", key: "id" } },
    { value: "knowledge", source: { table: "knowledge", column: "updated_at", key: "id" } },
  ].map(({ value, source }) => ({
    table,
    column: "doc_date",
    key: "doc_id",
    docType: { column: "doc_type", value },
    source,
  })),
);

/** Replaces this process's clock and random sources; `restart(epochMs)` starts both over. */
export function pinFixtureInputs() {
  const require = createRequire(import.meta.url);
  const crypto = require("node:crypto");
  let ids = 0;
  let blobs = 0;
  let now = FIXTURE_EPOCH_MS;

  crypto.randomUUID = () => {
    ids += 1;
    return `10000000-0000-4000-8000-${ids.toString(16).padStart(12, "0")}`;
  };

  const RealDate = globalThis.Date;
  const tick = () => now++;
  globalThis.Date = class FixtureDate extends RealDate {
    constructor(...parts) {
      if (parts.length === 0) super(tick());
      else super(...parts);
    }

    static now() {
      return tick();
    }
  };

  // Registered on a connection before its first statement, so the value is drawn where the built-in would draw it and
  // no random bytes ever reach a page (overwriting the id afterwards could leave the old one in a page's free space).
  // The methods are on the prototype: `node:sqlite` exports do not follow `syncBuiltinESMExports`.
  const registered = new WeakSet();
  const randomblob = (length) => {
    blobs += 1;
    return createHash("shake256", { outputLength: Number(length) })
      .update(`blob ${blobs}`)
      .digest();
  };
  for (const method of ["exec", "prepare"]) {
    const original = DatabaseSync.prototype[method];
    DatabaseSync.prototype[method] = function pinned(...parts) {
      if (!registered.has(this)) {
        registered.add(this);
        this.function("randomblob", randomblob);
      }
      return original.apply(this, parts);
    };
  }
  syncBuiltinESMExports();

  return {
    restart(epochMs = FIXTURE_EPOCH_MS) {
      ids = 0;
      blobs = 0;
      now = epochMs;
    },
  };
}

export function fileSha256(path) {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(1 << 20);
  const descriptor = openSync(path, "r");
  try {
    for (let read; (read = readSync(descriptor, buffer, 0, buffer.length, null)) > 0;)
      hash.update(buffer.subarray(0, read));
  } finally {
    closeSync(descriptor);
  }
  return hash.digest("hex");
}
