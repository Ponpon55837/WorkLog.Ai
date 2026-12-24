// Runs every script and writes what each printed to results/. `node run.mjs` after `pnpm build`; about four minutes.
// The scripts that use four workers run alone, the others together.
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
mkdirSync(`${here}results`, { recursive: true });

const run = ([script, argument]) =>
  new Promise((resolve) => {
    const name = `${script}${argument ? `-${argument}` : ""}`;
    const child = spawn(process.execPath, [`${script}.mjs`, ...(argument ? [argument] : [])], { cwd: here });
    const file = createWriteStream(`${here}results/${name}.txt`);
    child.stdout.pipe(file, { end: false });
    child.stderr.pipe(file, { end: false });
    child.on("close", (code) => {
      file.end();
      console.log(`${code === 0 ? "PASS" : "FAIL"} ${name}`);
      resolve(code === 0);
    });
  });

const answers = await Promise.all([["a-backfill"], ["c-old-files"], ["d-correction"]].map((job) => run(job)));
for (const mode of [undefined, "index", "wrong"]) answers.push(await run(["e-readers", mode]));
for (const part of ["1", "2", "starts", "mutants"]) answers.push(await run(["b-converge", part]));
process.exitCode = answers.every(Boolean) ? 0 : 1;
