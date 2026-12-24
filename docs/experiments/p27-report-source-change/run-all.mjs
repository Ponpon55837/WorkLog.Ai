// Every runner at once, each in its own process: `node docs/experiments/p27-report-source-change/run-all.mjs`.
// `--verbose` prints what they printed; without it, the failed lines and the last one. Exit code 1 when any is not 0.
import { execFile } from "node:child_process";
import { join } from "node:path";
import process from "node:process";

const RUNNERS = ["run-gap", "run-receipt", "run-candidates", "run-random", "run-similar", "run-work"];
const verbose = process.argv.includes("--verbose");

const results = await Promise.all(
  RUNNERS.map(
    (runner) =>
      new Promise((done) => {
        const file = join(import.meta.dirname, `${runner}.mjs`);
        execFile(process.execPath, [file], { maxBuffer: 1 << 26 }, (error, stdout, stderr) =>
          done({ runner, code: error ? (error.code ?? 2) : 0, stdout, stderr }),
        );
      }),
  ),
);
for (const { runner, code, stdout, stderr } of results) {
  const lines = stdout.trimEnd().split("\n");
  console.log(`\n# ${runner}（結束碼 ${code}）`);
  const passed = lines.filter((line) => line.startsWith("ok  ")).length;
  console.log(
    verbose ? stdout : [...lines.filter((line) => line.startsWith("FAIL")), `${passed} 項 ok`, lines.at(-1)].join("\n"),
  );
  if (code !== 0) console.error(stderr);
}
process.exitCode = results.every(({ code }) => code === 0) ? 0 : 1;
