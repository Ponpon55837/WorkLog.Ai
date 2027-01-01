import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { generateScaleDatabase, listTheirOwnRows } from "../lib/synthetic-scale.mjs";
import { FIXTURE_ROOT, pinFixtureInputs } from "../lib/upgrade-fixture.mjs";

/*
 * node facts.mjs <root of the old build> <tier> <file>: the synthetic facts of a tier as that build writes them, with
 * words that a known share of the Sessions hold, for the list search.
 */

/** A word in the title of every n-th Session. The template Sessions, the oldest, are the first of each project. */
const MARKED = { onehundredth: 100, onetenth: 10, everyone: 1 };

const [root, tier, file] = process.argv.slice(2);
if (!root || !tier || !file) throw new Error("facts.mjs <root> <tier> <file>");
pinFixtureInputs();
rmSync(FIXTURE_ROOT, { recursive: true, force: true });
mkdirSync(FIXTURE_ROOT);
const repositoryRoot = resolve(root);
const generated = await generateScaleDatabase({ tier, directory: FIXTURE_ROOT, repositoryRoot });
await listTheirOwnRows({ ...generated, repositoryRoot });
const { store, databasePath } = generated;
store.close();
const db = new DatabaseSync(databasePath);
for (const [word, every] of Object.entries(MARKED)) {
  db.prepare("UPDATE sessions SET title = title || ' ' || ? WHERE rowid % ? = 0").run(word, every);
}
db.exec("PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA journal_mode = DELETE");
db.close();
renameSync(databasePath, join(file));
