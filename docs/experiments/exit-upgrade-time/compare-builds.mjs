import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

/*
 * node docs/experiments/exit-upgrade-time/compare-builds.mjs [--tier=L]
 *
 * The same schema 46 file upgraded by the build of schema 57 and by this one, on one machine: the stored results of
 * run-stages.mjs beside each other, the segments of 100 ms or more, and the rest added up.
 */
const tier = process.argv.slice(2).find((argument) => argument.startsWith("--tier="))?.slice(7) ?? "L";
const read = (name) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./results/stages-${tier}-T${name}.json`, import.meta.url)), "utf8"));
const [then, now] = [read("-schema57"), read("")];
const plain = (run) => [...run.plainMs].sort((left, right) => left - right)[Math.floor(run.plainMs.length / 2)];
console.log(`tier ${tier}: plain ${then.plainMs.join("/")} ms then, ${now.plainMs.join("/")} ms now (x ${(plain(now) / plain(then)).toFixed(2)}); lock ${then.lockHeldMs} -> ${now.lockHeldMs} ms\n`);
console.log("| segment | ms, schema 57 | ms, now | difference | steps, schema 57 | steps, now |\n| --- | ---: | ---: | ---: | ---: | ---: |");
const names = [...new Set([...now.segments, ...then.segments].map((segment) => segment.name))];
const at = (run, name) => run.segments.find((segment) => segment.name === name) ?? { ms: 0, vmSteps: 0 };
const rest = { then: 0, now: 0 };
const total = { then: 0, now: 0 };
for (const name of names) {
  const [left, right] = [at(then, name), at(now, name)];
  total.then += left.ms;
  total.now += right.ms;
  if (Math.max(left.ms, right.ms) < 100) {
    rest.then += left.ms;
    rest.now += right.ms;
    continue;
  }
  console.log(
    `| ${name} | ${left.ms.toFixed(0)} | ${right.ms.toFixed(0)} | ${(right.ms - left.ms).toFixed(0)} | ${left.vmSteps} | ${right.vmSteps} |`,
  );
}
console.log(`| (segments under 100 ms) | ${rest.then.toFixed(0)} | ${rest.now.toFixed(0)} | ${(rest.now - rest.then).toFixed(0)} | | |`);
console.log(`| **sum** | ${total.then.toFixed(0)} | ${total.now.toFixed(0)} | ${(total.now - total.then).toFixed(0)} | | |`);
