// node run-history.mjs [steps=20000] [first seed=1] [mutant]: random histories in four processes, then what was compared.
import { spawn } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";

const [steps = "20000", first = "1", mutant = "", shard] = process.argv.slice(2);
const LENGTH = 60;
if (shard === undefined) {
  const { wiredFolder } = await import("./copy.mjs");
  wiredFolder();
  const parts = await Promise.all(
    [0, 1, 2, 3].map(
      (n) =>
        new Promise((done, fail) => {
          const child = spawn(process.execPath, ["--no-warnings", fileURLToPath(import.meta.url), steps, first, mutant, String(n)]);
          let text = "";
          child.stdout.on("data", (chunk) => (text += chunk));
          child.stderr.pipe(process.stderr);
          child.on("close", (code) => (code === 0 ? done(JSON.parse(text)) : fail(new Error(`shard ${n}: ${code}`))));
        }),
    ),
  );
  const sum = (name) => {
    const all = {};
    for (const part of parts) for (const [key, n] of Object.entries(part[name])) all[key] = (all[key] ?? 0) + n;
    return all;
  };
  const tally = sum("tally");
  const wrong = Object.keys(tally).filter((key) => !key.startsWith("disputed"));
  console.log(JSON.stringify({ steps: sum("steps").n, compared: sum("seen"), kinds: sum("kinds"), differences: tally }, null, 1));
  console.log(parts.flatMap(({ examples }) => examples).slice(0, 4).join("\n"));
  console.log(wrong.length ? `RED: ${wrong.join("; ")}` : "GREEN");
  process.exitCode = wrong.length ? 1 : 0;
} else {
  if (mutant) globalThis.p30Mutant = mutant;
  const { World } = await import("./history.mjs");
  const [seen, tally, kinds, examples, done] = [{}, {}, {}, [], { n: 0 }];
  for (let seed = Number(first) + Number(shard); done.n < Number(steps) / 4; seed += 4) {
    const world = new World(seed);
    for (let n = 0; n < LENGTH; n += 1) {
      const writes = () => [world.a, world.b].reduce((n, { db }) => n + db.prepare("SELECT total_changes() AS n").get().n, 0);
      const before = writes();
      world.step();
      if (writes() > before) kinds.wrote = (kinds.wrote ?? 0) + 1;
      for (const side of [world.a, world.b]) {
        world.advance(side);
        world.compare(side, seen);
      }
      done.n += 1;
    }
    for (const side of [world.a, world.b]) world.rest(side);
    world.close();
    for (const entry of world.log) kinds[entry.split(":")[1]] = (kinds[entry.split(":")[1]] ?? 0) + 1;
    for (const [key, n] of Object.entries(world.tally)) tally[key] = (tally[key] ?? 0) + n;
    if (examples.length < 3) examples.push(...world.differences.slice(0, 1));
  }
  process.stdout.write(JSON.stringify({ steps: done, seen, tally, kinds, examples }));
}
