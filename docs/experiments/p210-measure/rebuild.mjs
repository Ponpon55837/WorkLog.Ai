// Question 3: a whole rebuild on a prepared database, with a reader and optionally a writer beside it.
//   node rebuild.mjs <workDir> <XS|M|L> <command|sweep|bounded> <none|steady|busy> [limitSeconds=100]
// `command` runs the product's `db:projections rebuild`; `sweep` clears the state rows and leaves the build to a process
// that only runs the sweep, which is what an upgrade does. The writer finalizes Sessions in a process of its own:
// `steady` one every 100 ms, `busy` with no pause. `bounded` is the command's loop with another end: it stops once the
// walk over all owners is done, instead of when nothing at all is queued.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { setInterval } from "node:timers";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { copyOf, CORES, maintenance, median, projector, quantile, ROOT, round, storage, TIER_SESSIONS } from "./lib.mjs";

const [work, tier, how, writer, limit = "100"] = process.argv.slice(2);
if (work === "--role") {
  await role(process.argv[3], process.argv[4], process.argv[5]);
} else await run();

/** The child roles: `sweep` only sweeps, `write` finalizes until it is killed. */
async function role(name, path, pause) {
  const store = new storage.WorkIntelligenceStore(path);
  if (name === "sweep") {
    store.startProjectionSweep();
    setInterval(() => {}, 1_000);
    return;
  }
  if (name === "bounded") {
    const db = store.databaseHandle;
    const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    for (const projection of storage.PROJECTIONS) {
      db.exec("BEGIN IMMEDIATE");
      projector.resetProjection(db, projection);
      db.exec("COMMIT");
      const built = () => {
        const [row] = maintenance.readProjectionStatus(db, [projection]);
        return row.state !== undefined && !row.build;
      };
      while (!built()) {
        for (const work of ["changes", "walk"]) {
          const started = performance.now();
          const { busy } = projector.runProjectionSlice(db, projection, work, { maxEntities: 500, budgetMs: 50 });
          wait(busy ? 50 : Math.max(20, performance.now() - started));
        }
      }
    }
    store.close();
    return;
  }
  const root = store.databaseHandle.prepare("SELECT root_path FROM projects LIMIT 1").get().root_path;
  for (let index = 0; ; index += 1) {
    const started = performance.now();
    let ok = true;
    try {
      store.finalizeSession({
        projectRoot: root, idempotencyKey: `writer-${index}`, title: `Writer ${index}`, summary: "Synthetic writer.",
        changedFiles: [`src/writer/${index}.ts`], verification: { status: "passed" }, git: { branch: "synthetic" },
        workSummary: { outcomes: ["x"], scope: [], decisions: [], verification: [], nextSteps: [] },
      });
    } catch {
      ok = false;
    }
    process.stdout.write(`${JSON.stringify({ ms: performance.now() - started, ok })}\n`);
    await sleep(Number(pause));
  }
}

async function run() {
  const path = copyOf(work, tier);
  const probeFile = join(dirname(path), "probe.jsonl");
  writeFileSync(probeFile, "");
  mkdirSync(join(dirname(path), "home"));
  const environment = {
    PATH: process.env.PATH, HOME: join(dirname(path), "home"), PROBE_FILE: probeFile, WORK_INTELLIGENCE_DB: path,
    WORK_INTELLIGENCE_BACKUP: "off",
  };
  const start = (args, probed) => {
    const probe = ["--import", pathToFileURL(join(import.meta.dirname, "lock-probe.mjs")).href];
    const child = spawn(process.execPath, [...(probed ? probe : []), ...args], { env: environment, stdio: ["ignore", "pipe", "pipe"] });
    const out = { text: "" };
    child.stdout.on("data", (chunk) => (out.text += chunk));
    child.stderr.on("data", (chunk) => (out.text += chunk));
    return { child, out, closed: new Promise((done) => child.once("exit", done)) };
  };
  const store = new storage.WorkIntelligenceStore(path);
  const reads = { search: [], list: [] };
  const read = (into) => {
    for (const [name, operation] of [
      ["search", () => store.search("renderer")],
      ["list", () => store.listSessions({ page: 1, pageSize: 20 })],
    ]) {
      const started = performance.now();
      operation();
      into[name].push(performance.now() - started);
    }
  };
  const quiet = { search: [], list: [] };
  for (let i = 0; i < 20; i += 1) read(quiet);

  if (how === "sweep") {
    const db = new DatabaseSync(path);
    db.exec("PRAGMA busy_timeout = 5000; DELETE FROM projection_state");
    db.close();
  }
  const children = [];
  if (writer !== "none") {
    children.push(start([import.meta.filename, "--role", "write", path, writer === "steady" ? "100" : "0"], false));
    await sleep(500);
  }
  const main =
    how === "command"
      ? start([join(ROOT, "apps/server/dist/cli.js"), "projections", "rebuild"], true)
      : start([import.meta.filename, "--role", how, path], true);
  children.push(main);
  const began = performance.now();
  let walPeak = 0;
  let done = false;
  const db = new DatabaseSync(path, { readOnly: true });
  const current = () => {
    try {
      return storage.PROJECTIONS.map((projection) => projector.isProjectionCurrent(db, projection));
    } catch {
      return [false];
    }
  };
  const built = () => maintenance.readProjectionStatus(db, storage.PROJECTIONS).every((row) => row.state && !row.build);
  let builtAt;
  for (let turn = 0; performance.now() - began < Number(limit) * 1000; turn += 1) {
    walPeak = Math.max(walPeak, statSync(`${path}-wal`).size);
    if (turn % 5 === 0) read(reads);
    if (how !== "sweep" ? main.child.exitCode !== null : performance.now() - began > 200 && current().every(Boolean)) {
      done = true;
      break;
    }
    if (how === "sweep" && builtAt === undefined && performance.now() - began > 200 && built()) builtAt = performance.now() - began;
    await sleep(20);
  }
  const seconds = (performance.now() - began) / 1000;
  const status = maintenance.readProjectionStatus(db, storage.PROJECTIONS);
  db.close();
  for (const { child } of children) if (child.exitCode === null) child.kill("SIGKILL");
  await Promise.all(children.map(({ closed }) => closed));
  const events = readFileSync(probeFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const slices = events.filter((e) => e.kind === "slice").map((e) => e.ms);
  const first = events[0]?.t ?? 0;
  const longest = events
    .filter((e) => e.kind === "slice")
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5)
    .map((e) => ({ atSeconds: round((e.t - first) / 1000), ms: round(e.ms) }));
  const checkpoints = events.map((e) => e.checkpointMs);
  const busy = events.filter((e) => e.kind === "busy").length;
  const summary = (values) => ({ medianMs: round(median(values)), p95Ms: round(quantile(values, 0.95)), maxMs: round(Math.max(...values)) });
  const writes = writer === "none" ? [] : children[0].out.text.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
  console.log(
    JSON.stringify({
      cores: CORES, tier, sessions: TIER_SESSIONS[tier], how, writer, done, seconds: round(seconds),
      ...(builtAt === undefined ? {} : { builtSeconds: round(builtAt / 1000) }),
      ...(how !== "sweep" ? { exitCode: main.child.exitCode, output: main.out.text.trim().slice(-120) } : {}),
      hold: slices.length ? { n: slices.length, ...summary(slices), over100: slices.filter((ms) => ms > 100).length } : null, longest, busy, checkpointMaxMs: round(Math.max(...checkpoints)),
      walPeakMiB: round(walPeak / 2 ** 20),
      quietSearch: summary(quiet.search), search: summary(reads.search), quietList: summary(quiet.list), list: summary(reads.list),
      ...(writer === "none" ? {} : { writes: writes.length, writeFailures: writes.filter((w) => !w.ok).length, write: summary(writes.map((w) => w.ms)) }),
      ...(done ? {} : { left: status.map(({ name, build, state }) => ({ name, build, gap: state?.revisionGap })) }),
    }),
  );
  store.close();
  rmSync(dirname(path), { recursive: true, force: true });
}
