// Everything, four at a time: node docs/experiments/p40-retention/run.mjs (needs `pnpm build`). --all adds the L tier,
// whose database takes a minute or two to make the first time.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { baseDatabase, check, FLAGS, print } from "./world.mjs";

const tiers = FLAGS.all ? ["S", "M", "L"] : ["S"];
// One at a time and before the rest: two scripts would each make it.
for (const tier of tiers) await baseDatabase(tier);
const scripts = [
  ["residue"],
  ["size"],
  ["trash-check"],
  ["trash-sync"],
  ["crash-files"],
  ["backups"],
  ...tiers.slice(1).map((tier) => ["backups", `--tier=${tier}`]),
];
const run = async ([name, ...flags]) => {
  const started = performance.now();
  const file = join(dirname(fileURLToPath(import.meta.url)), `${name}.mjs`);
  const child = spawn(process.execPath, ["--no-warnings", file, ...flags], { stdio: ["ignore", "pipe", "pipe"] });
  let text = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (part) => (text += part));
  const code = await new Promise((resolve) => child.on("close", resolve));
  print(
    `\n## ${[name, ...flags].join(" ")}（${((performance.now() - started) / 1000).toFixed(0)} 秒）\n\n${text.trimEnd()}`,
  );
  check(`${name} 結束碼 0`, code === 0);
};
await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (scripts.length > 0) await run(scripts.shift());
  }),
);
// Alone: these print times.
for (const tier of tiers) await run(["cost", `--tier=${tier}`]);
