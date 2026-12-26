/*
 * An ordinary start of a server on a file it has already upgraded, in parts: Node.js and the modules (until the first
 * SQL), opening the file and building the services (until it listens), and the sweep's look at the projections. The
 * builds take turns. `cached` is this build with Node's own compile cache, filled by one start that is not counted.
 * `node startup.mjs --work=<directory> --tier=S --old=<built 1.7.36> [--runs=12]`
 */
import console from "node:console";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { environment, fixture, median, option, root, round, work } from "./lib.mjs";

const marks = pathToFileURL(fileURLToPath(new URL("./startup-marks.mjs", import.meta.url))).href;
const runs = Number(option("runs", "12"));
const cache = join(work, "compile-cache");
const BUILDS = {
  old: { root: resolve(option("old")), data: fixture.databasePath, env: {} },
  new: { root, data: join(work, "new.sqlite"), env: {} },
  cached: { root, data: join(work, "new.sqlite"), env: { NODE_COMPILE_CACHE: cache } },
};
rmSync(cache, { recursive: true, force: true });
const samples = {};
const homes = {};
for (const [name, build] of Object.entries(BUILDS)) {
  const home = join(work, `start-${name}`);
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  copyFileSync(build.data, join(home, "data.sqlite"));
  homes[name] = { home, database: join(home, "data.sqlite") };
}
for (let run = -2; run < runs; run += 1) {
  const order = Object.entries(BUILDS);
  if (run % 2) order.reverse();
  for (const [name, build] of order) {
    const out = join(homes[name].home, "marks.jsonl");
    rmSync(out, { force: true });
    const env = { ...environment(homes[name], 4877), ...build.env, WI_MARKS_OUT: out };
    env.NODE_OPTIONS += ` --import ${marks}`;
    const begun = performance.now();
    const child = spawn(process.execPath, [join(build.root, "scripts/start.mjs")], { env, stdio: "ignore" });
    const exited = new Promise((done) => child.once("exit", done));
    while (!(await globalThis.fetch("http://127.0.0.1:4877/api/health").then((r) => r.ok, () => false))) await sleep(3);
    const ready = performance.now() - begun;
    await sleep(120);
    child.kill("SIGTERM");
    await exited;
    const mark = JSON.parse(readFileSync(out, "utf8").split("\n")[0]);
    if (run < 0) continue;
    const add = (part, value) => ((samples[name] ??= {})[part] ??= []).push(value);
    add("ready", ready);
    add("Node.js, before the server's own files", mark.preload);
    add("modules", mark.firstSql - mark.preload);
    add("open and build the services", mark.listen - mark.firstSql);
    add("of that, SQL", mark.sqlMs);
    add("projection look", mark.projectionMs ?? 0);
  }
}
for (const { home } of Object.values(homes)) rmSync(home, { recursive: true, force: true });
rmSync(cache, { recursive: true, force: true });
const report = Object.fromEntries(
  Object.entries(samples).map(([name, parts]) => [name, Object.fromEntries(Object.entries(parts).map(([part, list]) => [part, { median: round(median(list)), slowest: round(Math.max(...list)) }]))]),
);
writeFileSync(join(work, "startup.json"), `${JSON.stringify({ runs, ...report }, null, 1)}\n`);
console.table(Object.fromEntries(Object.keys(report.new).map((part) => [part, Object.fromEntries(Object.entries(report).map(([name, parts]) => [name, `${parts[part].median} / ${parts[part].slowest}`]))])));
