// What the run-*.mjs scripts share: a folder that goes away, workers, and checks that end in one exit code.
import { spawn } from "node:child_process";
import console from "node:console";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const args = process.argv.slice(2);
export const option = (name, otherwise) =>
  args.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3) ?? otherwise;

const root = option("folder", undefined) ?? tmpdir();
const folders = [];
process.on("exit", () => folders.forEach((made) => rmSync(made, { recursive: true, force: true })));
export function folder() {
  folders.push(mkdtempSync(join(root, "squash-proof-")));
  return folders.at(-1);
}

/** The database file and what an unfinished write left beside it. */
export function copyDatabase(from, to) {
  for (const part of ["-wal", "-shm", "-journal"]) rmSync(to + part, { force: true });
  copyFileSync(from, to);
  for (const part of ["-wal", "-journal"]) if (existsSync(from + part)) copyFileSync(from + part, to + part);
  return to;
}

export function withDatabase(path, read) {
  const db = new DatabaseSync(path);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

/** Runs this script again once per share of the work, side by side, and gives back the values each worker printed. */
export async function inWorkers(script, shares) {
  const results = await Promise.all(
    shares.map(
      ({ argv, env }) =>
        new Promise((resolve, reject) => {
          const child = spawn(process.execPath, [fileURLToPath(script), ...argv], {
            env: { ...process.env, ...env },
            stdio: ["ignore", "pipe", "inherit"],
          });
          let output = "";
          child.stdout.on("data", (data) => (output += data));
          child.on("error", reject);
          child.on("close", (code) =>
            code === 0
              ? resolve(output.split("\n").filter(Boolean).map((line) => JSON.parse(line)))
              : reject(new Error(`${argv.join(" ")} ended with ${code}\n${output.slice(-2000)}`)),
          );
        }),
    ),
  );
  return results.flat();
}

let failed = 0;
export function check(name, problems, count) {
  if (problems.length > 0) failed += 1;
  console.log(`${problems.length === 0 ? "ok  " : "FAIL"} ${name} (${count})`);
  for (const problem of problems.slice(0, 6)) console.log(`       ${problem}`);
  if (problems.length > 6) console.log(`       and ${problems.length - 6} more`);
}
export function finish() {
  console.log(failed === 0 ? "all as expected" : `${failed} not as expected`);
  process.exitCode = failed === 0 ? 0 : 1;
}
