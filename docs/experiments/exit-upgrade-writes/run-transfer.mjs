// node docs/experiments/exit-upgrade-writes/run-transfer.mjs --old <built v1.7.36>
// A database 1.7.36 wrote, exported by 1.7.36 and, after its upgrade, by this build. Both files are imported through
// every entry, with both strategies, into an empty database and into one that holds an earlier copy of the same data.
import { join } from "node:path";
import { operationsOf } from "./operations.mjs";
import { each, Report } from "./report.mjs";
import {
  chainsOf,
  cli,
  emptyWorld,
  exportAll,
  fileDifferences,
  importTwice,
  readText,
  WAY_NAMES,
} from "./transfer.mjs";
import { setDifference } from "./truth.mjs";
import { comparable, NEW, oldBuild, openRest, prepareSample, wording } from "./world.mjs";

const SCHEMA = 46;
const report = new Report("transfer");
const old = oldBuild();

/** Three versions of one item, then the first one made active again: 1.7.36 looks at the next version only. */
async function chainWithTwoActiveItems(entry, projectRoot) {
  let supersedesId;
  const ids = [];
  for (const name of ["first", "second", "third"]) {
    const { value } = await entry.call("POST", "/api/knowledge", {
      projectRoot,
      idempotencyKey: `seal-${name}`,
      kind: "gotcha",
      title: `Seal rule, ${name} version`,
      body: `The ${name} version of the seal rule.`,
      ...(supersedesId ? { supersedesId } : {}),
    });
    supersedesId = value.knowledge.id;
    ids.push(supersedesId);
  }
  const { value } = await entry.call("PATCH", `/api/knowledge/${ids[0]}`, { projectRoot, status: "active" });
  if (value.outcome !== "knowledge_updated") throw new Error(`1.7.36 refused the restore: ${JSON.stringify(value)}`);
}

async function exportBoth(build, world, work = async () => {}) {
  const entry = await openRest(build, world);
  await work(entry);
  const text = await exportAll(entry);
  await entry.close();
  const file = join(world.folder, `export-${build === old ? "old" : "new"}.json`);
  await cli(build, world, ["export", "--all", "--out", file]);
  const differences = fileDifferences(text, readText(file));
  return { text, differences: [...differences].map(([what, count]) => `${what} ×${count}`) };
}

const source = prepareSample(SCHEMA);
const before = await exportBoth(old, source, async (entry) => {
  for (const { send } of operationsOf("rest", source)) await send(entry);
  await chainWithTwoActiveItems(entry, source.roots.alpha);
});
const after = await exportBoth(NEW, source);
report.check("1.7.36: REST and the command line export the same rows", before.differences);
report.check("upgraded: REST and the command line export the same rows", after.differences);
report.check("upgraded: a chain of superseded Knowledge has at most one active item", chainsOf(source.file));

/** What an import into an empty database changes on purpose; anything else that differs is lost or altered. */
const MEANT = new Set([
  "projects.status", // a new project arrives paused
  "knowledge.status", // an earlier version in a chain with a later active one is archived …
  "knowledge.updated_at", // … at the time of the import
  "knowledge_audit: only in the second", // … with an audit row
]);
const sources = [
  ["a 1.7.36 file", before.text],
  ["a file of the upgraded database", after.text],
];
const targets = [
  ["an empty database", emptyWorld],
  ["an earlier copy", () => prepareSample(SCHEMA)],
];
const jobs = sources.flatMap(([from, text]) =>
  ["merge", "newer-wins"].flatMap((strategy) =>
    targets.flatMap(([into, make]) => WAY_NAMES.map((way) => ({ from, text, strategy, into, make, way }))),
  ),
);
await each(jobs, 4, async (job) => {
  const world = job.make();
  Object.assign(job, await importTwice(job.way, world, job.text, job.strategy));
  if (job.into === "an empty database" && job.way === "staged") {
    const entry = await openRest(NEW, world);
    job.returned = fileDifferences(job.text, await exportAll(entry));
    await entry.close();
  }
  // Ids of rows the import makes itself and the place of the folder differ between two runs; nothing else may.
  job.rows = comparable(job.changes, wording(world, new Map())).filter(
    (row) => !row.includes("project_data_import_audits"),
  );
});
for (const [from] of sources)
  for (const strategy of ["merge", "newer-wins"]) {
    const own = jobs.filter((job) => job.from === from && job.strategy === strategy);
    report.check(
      `${from}, ${strategy}: the preview's counts are the import's, chains hold, a second import changes nothing`,
      own.flatMap((job) => job.breaches.map((breach) => `${job.way} into ${job.into}: ${breach}`)),
      own.length,
    );
    const breaches = targets.flatMap(([into]) => {
      const [first, ...rest] = own.filter((job) => job.into === into);
      return rest.flatMap((job) => {
        const { left, right } = setDifference(first.rows, job.rows);
        return [...left, ...right].map((row) => `${into}, ${first.way} and ${job.way} differ: ${row}`);
      });
    });
    report.check(`${from}, ${strategy}: the three entries store the same rows`, breaches, own.length);
    const { returned } = own.find((job) => job.returned);
    report.check(
      `${from}, ${strategy}: an empty database gives back every row of the file`,
      [...returned].filter(([what]) => !MEANT.has(what)).map(([what, count]) => `${what} ×${count}`),
    );
  }
report.finish();
