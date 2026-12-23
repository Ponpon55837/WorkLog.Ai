// node docs/experiments/exit-upgrade-writes/run-readers.mjs
// A reader on another connection, at every row of every write to an upgraded file. The write waits for it, so no moment
// between two rows is missed. What it sees must be the file before the write, and after the answer the file after it.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { operationsOf } from "./operations.mjs";
import { each, Report } from "./report.mjs";
import { digester, installLooks } from "./watch.mjs";
import { NEW, openMcp, openRest, prepareBeforePrints, prepareSample, SAMPLE_VERSIONS } from "./world.mjs";

const report = new Report("readers");

async function watch(kind, prepare, patch) {
  const world = await prepare();
  world.watchLog = join(world.folder, "looks.txt");
  writeFileSync(world.watchLog, "");
  const entry = await (kind === "mcp" ? openMcp : openRest)(NEW, world, { patch });
  installLooks(world.file);
  const reader = digester(world.file);
  const breaches = [];
  let looks = 0;
  let writes = 0;
  let before = reader.digest();
  for (const { name, expected, send } of operationsOf(kind, world)) {
    writeFileSync(world.watchLog, "");
    await send(entry);
    const after = reader.digest();
    const seen = readFileSync(world.watchLog, "utf8").split("\n").filter(Boolean);
    const part = seen.findIndex((digest) => digest !== before);
    if (part >= 0) breaches.push(`${name}: at row ${part + 1} of ${seen.length} the reader saw a part of the write`);
    if (expected === "write" && seen.length === 0) breaches.push(`${name}: nobody looked`);
    if (expected === "write" && after === before) breaches.push(`${name}: the reader does not see it after the answer`);
    looks += seen.length;
    writes += expected === "write" ? 1 : 0;
    before = after;
  }
  reader.close();
  await entry.close();
  return { breaches, looks, writes };
}

const from = (version) => [`schema ${version}`, () => prepareSample(version)];
const files = [
  from(SAMPLE_VERSIONS[0]),
  from(SAMPLE_VERSIONS.at(-1)),
  ["the schema before prints", prepareBeforePrints],
];
const runs = files.flatMap(([name, prepare]) => ["mcp", "rest"].map((kind) => ({ name, kind, prepare })));
const wrong = { name: "wrong version", kind: "rest", prepare: files[1][1], patch: "write-in-two-parts" };
await each([...runs, wrong], 4, async (run) => Object.assign(run, await watch(run.kind, run.prepare, run.patch)));
for (const { name, kind, breaches, looks, writes } of runs)
  report.check(`${kind}, ${name}: nobody sees half of a write (${writes} writes)`, breaches, looks);
console.log(`\nwrong version, what came before an event is committed first: ${wrong.breaches[0]}`);
report.check("wrong version: a write that commits in two parts is seen", wrong.breaches.length > 0 ? [] : ["not seen"]);
report.finish();
