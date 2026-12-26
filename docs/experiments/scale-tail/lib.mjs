/* What the scripts here share: the fixture of a tier, a server or an MCP process on its own copy, and medians. */
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

export const option = (name, fallback) =>
  process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
/** The checkout whose build runs: this one, or a built copy with a patch applied (`--root=`). */
export const root = resolve(option("root", fileURLToPath(new URL("../../..", import.meta.url))));
export const tier = option("tier", "S");
export const work = join(resolve(option("work")), tier);
export const fixture = JSON.parse(readFileSync(join(work, "fixture.json"), "utf8"));
export const round = (value) => Number(value.toFixed(1));
export const median = (list) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)];
export const dist = (path) => import(pathToFileURL(join(root, path)).href);
export const probe = fileURLToPath(new URL("./probe.mjs", import.meta.url));

/** A copy of the upgraded file (or `--database=`) in a home of its own. */
export function copyOfData(name) {
  const home = join(work, name);
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  const database = join(home, "data.sqlite");
  copyFileSync(option("database", join(work, "new.sqlite")), database);
  return { home, database, remove: () => rmSync(home, { recursive: true, force: true }) };
}
export function environment({ home, database }, port, preload) {
  return {
    PATH: process.env.PATH,
    HOME: home,
    WORK_INTELLIGENCE_CONFIG_DIR: join(home, "config"),
    WORK_INTELLIGENCE_DB: database,
    WORK_INTELLIGENCE_BACKUP_DIR: join(home, "backups"),
    WORK_INTELLIGENCE_PORT: String(port),
    NODE_OPTIONS: `--disable-warning=ExperimentalWarning${preload ? ` --import ${pathToFileURL(preload).href}` : ""}`,
  };
}
export async function startServer(copy, port, { preload, env = {} } = {}) {
  const begun = performance.now();
  const child = spawn(process.execPath, [join(root, "scripts", "start.mjs")], {
    env: { ...environment(copy, port, preload), ...env },
    stdio: "ignore",
  });
  const exited = new Promise((done) => child.once("exit", done));
  for (;;) {
    if (child.exitCode !== null) throw new Error(`The server exited with ${child.exitCode}.`);
    if (await globalThis.fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false)) break;
    await sleep(5);
  }
  return { readyMs: performance.now() - begun, stop: async () => (child.kill("SIGTERM"), exited) };
}
