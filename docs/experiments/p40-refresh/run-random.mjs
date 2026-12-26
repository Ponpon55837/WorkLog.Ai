// node run-random.mjs <幾台> <幾步> <每段幾步> [第一個種子]。分成幾個行程同時跑：WHOLE_JOBS（預設 4）。
// WHOLE_AS_RULED／WHOLE_OFF／WHOLE_WRONG：分號分開的名稱（rules.mjs）；結束碼 1 = 有違反。
import { performance } from "node:perf_hooks";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const [computers = 2, total = 15000, length = 60, first = 1] = process.argv.slice(2).map(Number);
/** 每次都跑：第一個種子是取回規則的反例。 */
const seeds = [
  1029,
  ...Array.from({ length: Math.ceil(total / length) }, (_, n) => first + n).filter((n) => n !== 1029),
];
const jobs = Number(process.env.WHOLE_JOBS ?? 4);
if (process.env.WHOLE_WORKER === undefined) {
  const started = performance.now();
  const results = await Promise.all(
    Array.from(
      { length: jobs },
      (_, index) =>
        new Promise((resolve, reject) => {
          const child = spawn(
            process.execPath,
            [fileURLToPath(import.meta.url), ...[computers, total, length, first].map(String)],
            { env: { ...process.env, WHOLE_WORKER: String(index) }, stdio: ["ignore", "pipe", "inherit"] },
          );
          let text = "";
          child.stdout.on("data", (chunk) => (text += chunk));
          child.on("close", (code) =>
            code === 0 ? resolve(JSON.parse(text)) : reject(new Error(`worker ${index}: ${code}`)),
          );
        }),
    ),
  );
  const add = (name) =>
    results.flatMap((r) => r[name]).reduce((map, [key, n]) => map.set(key, (map.get(key) ?? 0) + n), new Map());
  const sum = (name) => results.reduce((n, r) => n + r[name], 0);
  console.log(
    `${computers} computers: ${sum("histories")} histories, ${sum("steps")} steps, ${sum("imports")} imports, ${sum("listed")} rows listed, ${((performance.now() - started) / 1000).toFixed(0)} s, seeds 1029, ${first}..${first + Math.ceil(total / length) - 1}`,
  );
  console.log(
    `steps: ${[...add("done")]
      .sort((x, y) => y[1] - x[1])
      .map(([k, n]) => `${k} ${n}`)
      .join(", ")}`,
  );
  if (process.env.VERBOSE) console.log(`outcomes: ${[...add("refused")].map(([k, n]) => `${k} ${n}`).join(", ")}`);
  console.log(
    `rounds to settle: ${[...add("rounds")]
      .sort()
      .map(([k, n]) => `${k}: ${n}`)
      .join(", ")}`,
  );
  console.log(
    `verdicts: ${[...add("verdicts")].map(([k, n]) => `${k} ${n}`).join(", ")}; rows an import wrote otherwise than the copy it took: ${sum("rewritten")}`,
  );
  const faults = add("faults");
  for (const [kind, n] of [...faults].sort()) {
    console.log(`BAD ${kind}: ${n}`);
    const examples = results
      .flatMap((r) => r.examples.filter(([k]) => k === kind))
      .slice(0, Number(process.env.EXAMPLES ?? 2));
    for (const [, seed, text] of examples) console.log(`      seed ${seed} ${text}`);
  }
  if (faults.size === 0) console.log("no violation");
  process.exitCode = faults.size > 0 ? 1 : 0;
} else {
  const { whole } = await import("./lab.mjs");
  for (const [name, set] of [
    ["WHOLE_AS_RULED", whole.asRuled],
    ["WHOLE_OFF", whole.off],
    ["WHOLE_WRONG", whole.wrong],
  ])
    for (const each of (process.env[name] ?? "").split(";").filter(Boolean)) set.add(each);
  const { done, history, refused } = await import("./histories.mjs");
  const out = { histories: 0, steps: 0, imports: 0, listed: 0, faults: new Map(), rounds: new Map(), examples: [] };
  for (let n = Number(process.env.WHOLE_WORKER); n < seeds.length; n += jobs) {
    const world = history(seeds[n], computers, length);
    out.histories += 1;
    out.steps += length;
    out.imports += world.tally.imports;
    out.listed += world.tally.listed;
    out.rounds.set(String(world.rounds), (out.rounds.get(String(world.rounds)) ?? 0) + 1);
    for (const [kind, list] of world.faults) {
      out.faults.set(kind, (out.faults.get(kind) ?? 0) + list.length);
      out.examples.push([kind, seeds[n], list[0].slice(0, 500)]);
    }
  }
  console.log(
    JSON.stringify({
      ...out,
      faults: [...out.faults],
      rounds: [...out.rounds],
      done: [...done],
      refused: [...refused],
      verdicts: [...whole.verdicts],
      rewritten: whole.rewritten.length,
    }),
  );
}
