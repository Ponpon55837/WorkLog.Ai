// node docs/experiments/exit-upgrade-writes/run-roundtrip.mjs [--samples 31-38]
// Every sample: upgraded, written to through REST, exported, and imported into an empty database.
import { operationsOf } from "./operations.mjs";
import { each, Report } from "./report.mjs";
import { emptyWorld, exportAll, fileDifferences, importTwice } from "./transfer.mjs";
import { chosenSamples, NEW, openRest, prepareSample } from "./world.mjs";

const report = new Report("roundtrip");
const counted = [];
const kept = [];
const samples = chosenSamples();
await each(samples, 4, async (version) => {
  const source = prepareSample(version);
  const entry = await openRest(NEW, source);
  for (const { send } of operationsOf("rest", source)) await send(entry);
  const text = await exportAll(entry);
  await entry.close();
  const target = emptyWorld();
  const { breaches } = await importTwice("body", target, text, "merge");
  counted.push(...breaches.map((breach) => `schema ${version}: ${breach}`));
  const other = await openRest(NEW, target);
  const differences = fileDifferences(text, await exportAll(other));
  await other.close();
  // A new project arrives paused; every other value of every row comes back.
  differences.delete("projects.status");
  kept.push(...[...differences].map(([what, count]) => `schema ${version}: ${what} ×${count}`));
});
report.check(
  "the preview's counts are the import's, chains hold, a second import changes nothing",
  counted,
  samples.length,
);
report.check("an empty database gives back every row of the file", kept, samples.length);
report.finish();
