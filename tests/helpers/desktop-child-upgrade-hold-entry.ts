import { renameSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { runDesktopChild } from "../../apps/server/src/desktop-child.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";

// The real desktop child, held inside the upgrade's transaction: right after the last migration is recorded and before
// COMMIT. The marker file names the pid once the hold is reached, so a test can kill the child exactly there. With
// WI_TEST_UPGRADE_HOLD_MS the hold ends after that long and the upgrade goes on to COMMIT, standing for a long
// synchronous upgrade the App dies during; `<marker>.continued` is written when it does.
const MAX_HOLD_MS = 120_000;
const marker = process.env.WI_TEST_UPGRADE_HOLD_MARKER;
if (!marker) throw new Error("WI_TEST_UPGRADE_HOLD_MARKER must name the marker file.");
const holdMs = process.env.WI_TEST_UPGRADE_HOLD_MS === undefined ? null : Number(process.env.WI_TEST_UPGRADE_HOLD_MS);

function hold(path: string): void {
  writeFileSync(`${path}.tmp`, String(process.pid));
  renameSync(`${path}.tmp`, path);
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const started = Date.now();
  if (holdMs !== null) {
    Atomics.wait(cell, 0, 0, holdMs);
    writeFileSync(`${path}.continued`, String(Date.now()));
    return;
  }
  // A test that dies without killing the child must not leave it behind.
  while (Date.now() - started < MAX_HOLD_MS) Atomics.wait(cell, 0, 0, 1000);
  process.exit(3);
}

const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
  const statement = prepare.call(this, sql);
  if (!/^\s*INSERT INTO schema_migrations\b/.test(sql)) return statement;
  const connection = this;
  return new Proxy(statement, {
    get(target, property) {
      const member = Reflect.get(target, property, target) as unknown;
      if (property !== "run") return typeof member === "function" ? member.bind(target) : member;
      return (...parameters: never[]) => {
        const result = target.run(...parameters);
        if (connection.isTransaction && Number(parameters[0]) === LATEST_SCHEMA_VERSION) hold(marker);
        return result;
      };
    },
  });
};

process.exitCode = await runDesktopChild();
