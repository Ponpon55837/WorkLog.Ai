// Question 5: one import through the product's API, with the triggers and the sweep on.
//   node import.mjs bundle <workDir> <S|M>             exports the prepared database once to <workDir>/<tier>.bundle.json
//   node import.mjs run <workDir> <S|M> <builtRepo>    imports it into a new database with the build of that checkout
// M holds 310 work_events more than one import may (200,000), so its bundle leaves the newest ones out.
// `importMs` is the request; `settledMs` runs on until no projection of that build has anything left, which is when the
// two builds have done the same work. Memory is the server's resident set, sampled every 25 ms.
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { clearInterval, setInterval } from "node:timers";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { copyOf, CORES, ROOT, round } from "./lib.mjs";

const MAX_ROWS = 200_000;
const [mode, work, tier, target = ROOT] = process.argv.slice(2);
const repo = resolve(target);
const bundlePath = join(work, `${tier}.bundle.json`);
const directory = mkdtempSync(join(work, "run-"));
process.once("exit", () => rmSync(directory, { recursive: true, force: true }));

async function serve(databasePath) {
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address();
      probe.close(() => done(free));
    });
  });
  mkdirSync(join(directory, "home"), { recursive: true });
  // The flags the desktop App gives its backend, as in packages/storage/bench/export-import-memory.bench.mjs.
  const flags = ["--max-old-space-size=1024", "--max-semi-space-size=2"];
  const child = spawn(process.execPath, [...flags, join(repo, "apps/server/dist/index.js")], {
    env: {
      PATH: process.env.PATH, HOME: join(directory, "home"), TMPDIR: directory, WORK_INTELLIGENCE_DB: databasePath,
      WORK_INTELLIGENCE_PORT: `${port}`, WORK_INTELLIGENCE_BACKUP: "off",
    },
    stdio: "ignore",
  });
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const up = await globalThis.fetch(`${base}/api/health`).then(({ ok }) => ok, () => false);
    if (up) return { child, base };
    await sleep(100);
  }
  child.kill("SIGKILL");
  throw new Error("The server did not start.");
}

async function post(base, path, body) {
  const response = await globalThis.fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${(await response.text()).slice(0, 300)}`);
  return Buffer.from(await response.arrayBuffer());
}

const rssMiB = (pid) => Number(/^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))[1]) / 1024;

if (mode === "bundle") {
  const path = copyOf(work, tier);
  const db = new DatabaseSync(path);
  const extra = db.prepare("SELECT COUNT(*) AS n FROM work_events").get().n - (MAX_ROWS - 1_000);
  if (extra > 0) db.prepare("DELETE FROM work_events WHERE rowid IN (SELECT rowid FROM work_events ORDER BY rowid DESC LIMIT ?)").run(extra);
  db.close();
  const { child, base } = await serve(path);
  try {
    writeFileSync(bundlePath, await post(base, "/api/export", JSON.stringify({ scope: "all" })));
  } finally {
    child.kill("SIGKILL");
  }
  console.log(JSON.stringify({ tier, bundleMiB: round(statSync(bundlePath).size / 2 ** 20), leftOut: Math.max(0, extra) }));
} else {
  const dist = (file) => import(pathToFileURL(join(repo, "packages/storage/dist", file)).href);
  const { PROJECTIONS } = await dist("projector/projections.js");
  const { isProjectionCurrent } = await dist("projector/projector.js");
  const path = join(directory, "import.sqlite");
  const { child, base } = await serve(path);
  try {
    await sleep(2_500);
    const db = new DatabaseSync(path, { readOnly: true });
    const baseline = rssMiB(child.pid);
    let peak = baseline;
    let walPeak = 0;
    const timer = setInterval(() => {
      peak = Math.max(peak, rssMiB(child.pid));
      walPeak = Math.max(walPeak, statSync(`${path}-wal`).size);
    }, 25);
    const body = Buffer.concat([Buffer.from('{"bundle":'), readFileSync(bundlePath), Buffer.from("}")]);
    const started = performance.now();
    await post(base, "/api/import", body);
    const importMs = performance.now() - started;
    const importPeak = peak;
    while (!PROJECTIONS.every((projection) => isProjectionCurrent(db, projection))) await sleep(20);
    const settledMs = performance.now() - started;
    clearInterval(timer);
    const sessions = db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n;
    const indexed = db.prepare("SELECT COUNT(*) AS n FROM search_fts_docsize").get().n;
    db.close();
    console.log(
      JSON.stringify({
        cores: CORES, tier, build: repo === ROOT ? "new" : "old", projections: PROJECTIONS.map(({ name }) => name).join("+"),
        sessions, indexed, importMs: round(importMs), settledMs: round(settledMs),
        baselineMiB: round(baseline), importPeakMiB: round(importPeak), settledPeakMiB: round(peak), walPeakMiB: round(walPeak / 2 ** 20),
      }),
    );
  } finally {
    child.kill("SIGKILL");
    await new Promise((done) => (child.exitCode === null && child.signalCode === null ? child.once("exit", done) : done()));
  }
}
