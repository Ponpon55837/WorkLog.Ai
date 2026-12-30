/*
 * Builds the synthetic database of one tier with the OLD build's own store, so the file is one that version wrote, and
 * describes it in `<out>/fixture.json`. A process of its own: it pins the clock and the ids for the whole process.
 * `node fixture.mjs --old=<built checkout> --tier=S --out=<directory>`
 */
import console from "node:console";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { generateScaleDatabase, listTheirOwnRows } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { pinClock, seedRandomUuids } from "../../../packages/storage/bench/lib/work-baseline.mjs";

const option = (name) => process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const tier = option("tier");
const out = option("out");

seedRandomUuids();
pinClock();
const { store, databasePath, refs, spec } = await generateScaleDatabase({
  tier,
  directory: out,
  repositoryRoot: option("old"),
  log: (message) => console.error(`  ${message}`),
});
await listTheirOwnRows({ store, databasePath, repositoryRoot: option("old") });
const newest = store.getSessionById(refs.newestSessionIds[0]);
store.close();
const database = new DatabaseSync(databasePath);
database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
const count = (table) => database.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
const rows = {
  projects: count("projects"),
  sessions: count("sessions"),
  knowledge: count("knowledge"),
  outstandingItems: count("outstanding_items"),
};
database.close();
writeFileSync(
  join(out, "fixture.json"),
  JSON.stringify(
    {
      tier,
      spec,
      rows,
      databasePath,
      bytes: statSync(databasePath).size,
      project: refs.projects[0],
      hotPath: refs.hotPath,
      sessionId: refs.newestSessionIds[0],
      wideSessionId: refs.wideSessionId,
      changedFile: newest.changedFiles.at(-1),
    },
    null,
    2,
  ),
);
