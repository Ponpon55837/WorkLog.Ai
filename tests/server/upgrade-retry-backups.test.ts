import { copyFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { preflightDatabase } from "../../apps/server/src/database-preflight.js";
import { startApi } from "../../apps/server/src/start-api.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const FIXTURE = join(import.meta.dirname, "../fixtures/upgrade/schema-45.sqlite");
const previousExitCode = process.exitCode;
let root: string;
let path: string;
let backups: string;

const edit = (sql: string): void => {
  const db = new DatabaseSync(path);
  db.exec(sql);
  db.close();
};

/** One start of the server on the file, as the App and the command make it; says whether it came to listen. */
async function start(): Promise<boolean> {
  const { identity } = await preflightDatabase(path);
  const database = { path, identity: identity!, backupDirectory: backups };
  const api = startApi({ database, port: 0, instanceRunId: "synthetic-run-id-0123456789abcdef-retry" });
  const listened = await api.listening.then(
    () => true,
    () => false,
  );
  await api.shutdown();
  return listened;
}
/** Every pre-upgrade backup, oldest first, with the state it holds: the name of its first project. */
const kept = () =>
  readdirSync(backups)
    .filter((name) => name.includes("pre-migration"))
    .map((name) => {
      const db = new DatabaseSync(join(backups, name), { readOnly: true });
      const { name: state } = db.prepare("SELECT name FROM projects ORDER BY id LIMIT 1").get() as { name: string };
      db.close();
      return { name, state, written: statSync(join(backups, name)).mtimeMs };
    })
    .sort((left, right) => left.written - right.written);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  root = makeTemporaryDirectory("wi-upgrade-retry-");
  path = join(root, "work.sqlite");
  backups = join(root, "backups");
  copyFileSync(FIXTURE, path);
  // Migration 46 adds this column, so every start fails to upgrade the file until it is gone.
  edit("ALTER TABLE sessions ADD COLUMN receipt_revision INTEGER; UPDATE projects SET name = 'first'");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  process.exitCode = previousExitCode;
  vi.restoreAllMocks();
});

it("starts that fail to upgrade write one backup of a state and push out no other state's (#676)", async () => {
  for (let index = 0; index < 2; index += 1) expect(await start()).toBe(false);
  const [first, ...more] = kept();
  expect([first?.state, more]).toEqual(["first", []]);

  edit("UPDATE projects SET name = 'second'");
  for (let index = 0; index < 4; index += 1) expect(await start()).toBe(false);
  const both = kept();
  expect(both.map(({ state }) => state)).toEqual(["first", "second"]);
  expect(both[0]).toEqual(first);

  edit("UPDATE projects SET name = 'third'");
  for (let index = 0; index < 2; index += 1) expect(await start()).toBe(false);
  expect(kept()).toEqual(both);

  edit("ALTER TABLE sessions DROP COLUMN receipt_revision");
  expect(await start()).toBe(true);
  expect(kept().map(({ state }) => state)).toEqual(["second", "third"]);
});
