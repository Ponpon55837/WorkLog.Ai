// The texts a person wrote in every field of the editor, on a computer that takes in a newer file of the same Session.
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { backupDatabase, restoreDatabase } from "../../packages/storage/src/backup.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { EDITOR_FIELDS, editorParts, heldIn } from "../helpers/editor-text-fields.js";
import { carry, entryComputer, tick, workSummary, type EntryComputer } from "../helpers/entry-computer.js";
import { initializeStaging } from "../helpers/restore-world.js";
import { countByTime } from "../helpers/row-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const KEPT_IN = [
  "SELECT * FROM sessions WHERE id = ?",
  "SELECT * FROM work_events WHERE session_id = ? ORDER BY id",
  "SELECT * FROM session_verification_updates WHERE session_id = ? ORDER BY id",
];
const recordAndHistory = (db: DatabaseSync, id: string) =>
  JSON.stringify(KEPT_IN.map((sql) => db.prepare(sql).all(id)));

/** The person's texts that neither the record nor its history holds. */
const gone = (db: DatabaseSync, id: string) => {
  const kept = recordAndHistory(db, id);
  return EDITOR_FIELDS.filter(({ path }) => !kept.includes(`human-${path}`)).map(({ path }) => path);
};
const sections = (word: string) =>
  workSummary(
    Object.fromEntries(["outcomes", "scope", "decisions", "verification", "nextSteps"].map((name) => [name, [word]])),
  );

/** Two computers with one Session: the person wrote every field of it on the second, and an Agent all of it later on the first. */
async function replacedByAFile() {
  const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
  const status = { verification: { status: "in_progress", summary: "Agent check" } };
  const id = await one.finalize("work", { ...sections("Start"), ...status });
  await carry(one, two);
  const { session } = await two.person("GET", `/sessions/${id}`);
  const parts = editorParts(({ path }) => `human-${path}`);
  const saved = await two.person("PUT", `/sessions/${id}/edits`, {
    idempotencyKey: "person",
    baseVersion: session.writeRevision,
    ...parts,
    verification: { status: "in_progress", ...(parts.verification as object) },
  });
  expect(saved.outcome, JSON.stringify(saved)).toBe("session_edits_saved");
  tick();
  await one.finalize("work", { ...sections("Done"), verification: { status: "passed", summary: "Agent check again" } });
  countByTime(one.store, two.store);
  const bundle = await one.file();
  await carry(one, two);
  return { one, two, id, bundle };
}

const importInto = (to: EntryComputer, from: EntryComputer, bundle: object) =>
  to.person("POST", "/import", { bundle, remap: [{ from: from.root, to: to.root }], strategy: "newer-wins" });

it("are all in its history, once, and stay there when the file comes again", async () => {
  const { one, two, id, bundle } = await replacedByAFile();
  const db = two.store.databaseHandle;
  const session = two.store.getSessionById(id)!;
  // Every one of them was replaced, so what is kept is in the history.
  for (const field of EDITOR_FIELDS) expect(heldIn(session, field), field.path).not.toContain("human-");
  expect(gone(db, id)).toEqual([]);
  const before = recordAndHistory(db, id);
  await importInto(two, one, bundle);
  expect(recordAndHistory(db, id)).toBe(before);
});

it("are found on another computer that takes the history in, and after a backup is restored", async () => {
  const { two, id } = await replacedByAFile();
  const third = await entryComputer({ tracked: false });
  await carry(two, third);
  expect(gone(third.store.databaseHandle, id)).toEqual([]);

  const directory = makeTemporaryDirectory("wi-human-text-");
  try {
    const databasePath = join(directory, "data.sqlite");
    const backup = { directory: join(directory, "backups") };
    const { created } = backupDatabase(two.store.databaseHandle, join(two.root, "..", "data.sqlite"), backup);
    const source = join(backup.directory, created.fileName);
    restoreDatabase({
      source,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      backup,
      initializeStaging,
    });
    const restored = new WorkIntelligenceStore(databasePath);
    expect(gone(restored.databaseHandle, id)).toEqual([]);
    restored.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
