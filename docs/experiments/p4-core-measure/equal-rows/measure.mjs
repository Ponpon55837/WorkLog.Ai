/*
 * The shortcut beside the builds without it, one process per cell, builds taking turns in each round.
 * node measure.mjs <work directory> <rounds> <label>=<built root>=<db>=<request> ...
 * <db> and <request> are what ../ci4/count.mjs reads; the two variants below are made from them by each build.
 *   preview, reimport  the file is the database's own export
 *   new                the same file into an empty database
 *   half               every second Session, event and decision was edited here since the export
 */
import { execFileSync } from "node:child_process";
import console from "node:console";
import { copyFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const [directory, rounds, ...specs] = process.argv.slice(2);
const counter = join(dirname(fileURLToPath(import.meta.url)), "../ci4/count.mjs");

const builds = await Promise.all(
  specs.map(async (spec) => {
    const [label, root, database, request] = spec.split("=");
    const { WorkIntelligenceStore } = await import(pathToFileURL(join(root, "packages/storage/dist/index.js")).href);
    const empty = join(directory, `empty-${label}.sqlite`);
    rmSync(empty, { force: true });
    new WorkIntelligenceStore(empty).close();
    const half = join(directory, `half-${label}.sqlite`);
    copyFileSync(database, half);
    new WorkIntelligenceStore(half).close();
    const db = new DatabaseSync(half);
    for (const [table, column] of [
      ["sessions", "title"],
      ["work_events", "summary"],
      ["session_decisions", "text"],
    ]) {
      db.exec(`UPDATE ${table} SET ${column} = ${column} || ' (edited here)' WHERE rowid % 2 = 0`);
    }
    db.close();
    const cells = {
      preview: [database, "preview"],
      reimport: [database, "reimport"],
      new: [empty, "reimport"],
      half: [half, "reimport"],
    };
    return { label, root, request, cells };
  }),
);

const measure = ({ root, request, cells }, cell, mode) => {
  const [database, operation] = cells[cell];
  const out = execFileSync(process.execPath, [counter, root, database, operation, request, mode], { encoding: "utf8" });
  return JSON.parse(out.trim().split("\n").at(-1));
};
const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];

for (const cell of ["preview", "reimport", "new", "half"]) {
  const times = new Map(builds.map((build) => [build, []]));
  for (let round = 0; round < Number(rounds); round += 1) {
    for (const build of round % 2 ? builds.toReversed() : builds) times.get(build).push(measure(build, cell, "time"));
  }
  for (const build of builds) {
    const ms = times.get(build).map((run) => run.ms);
    const counts = measure(build, cell, "count");
    const { allocatedMiB } = measure(build, cell, "alloc");
    console.log(
      JSON.stringify({
        cell,
        build: build.label,
        ms: median(ms),
        msRange: [Math.min(...ms), Math.max(...ms)],
        peakMiB: median(times.get(build).map((run) => run.peakMiB)),
        statements: counts.statements,
        vmSteps: counts.vmSteps,
        changes: counts.changes,
        parse: counts.parse,
        stringify: counts.stringify,
        allocatedMiB,
      }),
    );
  }
}
