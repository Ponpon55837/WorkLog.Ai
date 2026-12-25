// Question 4: product processes beside the stress suite's writers (tests/stress), on a copy of the M database.
//   node --import <tsx/esm> processes.mjs <workDir> <mcp1|mcp2|mcp4|api+mcp|api-killed> [loadSeconds=8] [burst=3000]
// Two stress writers that run no sweep write for the load; then they stop, one transaction retitles `burst` Sessions in
// a random order, and the slices until every projection is current are counted. `api-killed` ends the API with SIGKILL
// 600 ms after that. Slices and busy slices come from lock-probe.mjs in each product process.
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { BarrierSandbox, freePort } from "../../../tests/helpers/old-writer-barrier.ts";
import { CORES, maintenance, median, projector, ROOT, round, shuffled, storage } from "./lib.mjs";

const [work, scenario, load = "8", burst = "3000"] = process.argv.slice(2);
const sandbox = new BarrierSandbox();
const probeFile = join(sandbox.root, "probe.jsonl");
writeFileSync(probeFile, "");
copyFileSync(join(work, "M", "scale-M.sqlite"), sandbox.databasePath);
const store = new storage.WorkIntelligenceStore(sandbox.databasePath);
store.updateProject(store.addProject("Stress", sandbox.projectRoot).id, { status: "tracked" });
store.close();
const db = new DatabaseSync(sandbox.databasePath);
db.exec("PRAGMA busy_timeout = 5000");
const current = () => storage.PROJECTIONS.every((projection) => projector.isProjectionCurrent(db, projection));
const pending = () =>
  Math.max(
    ...storage.PROJECTIONS.map(({ name, entityTypes }) =>
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM record_changes WHERE revision > (SELECT last_revision FROM projection_state WHERE name = ?)
             AND entity_type IN (${entityTypes.map(() => "?").join(", ")})`,
        )
        .get(name, ...entityTypes).n,
    ),
  );
const events = () => readFileSync(probeFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const probe = pathToFileURL(join(import.meta.dirname, "lock-probe.mjs")).href;
const environment = { PROBE_FILE: probeFile, NODE_OPTIONS: `--import ${probe}` };

try {
  const mcps = { mcp1: 1, mcp2: 2, mcp4: 4, "api+mcp": 1, "api-killed": 1 }[scenario];
  const products = [];
  for (let i = 0; i < mcps; i += 1) products.push(["mcp", sandbox.spawnEntry("apps/mcp/src/index.ts", [], environment)]);
  let api;
  if (scenario.startsWith("api")) {
    api = sandbox.spawnEntry("apps/server/src/index.ts", [], { ...environment, WORK_INTELLIGENCE_PORT: `${await freePort()}` });
    products.push(["api", api]);
  }
  await Promise.all(products.map(([kind, child]) => child.waitForLine(kind === "api" ? /listening on/ : /connected using/)));
  const writers = [2, 3].map((writer) => {
    const waiter = sandbox.spawnIpc(join(ROOT, "tests/stress/stress-worker.ts"), [
      "writer",
      JSON.stringify({ databasePath: sandbox.databasePath, projectRoot: sandbox.projectRoot, seed: 659, writer, startSeq: 1 }),
    ]);
    const state = { waiter, acked: 0, failed: 0, busy: 0 };
    waiter.child.on("message", (message) => {
      if (message.type === "ack") {
        state.acked += 1;
        if (!stopping) waiter.send({ type: "go" });
      } else if (message.type === "ack-failed") state.failed += 1;
      else if (message.type === "final") state.busy = message.busy;
    });
    return state;
  });
  let stopping = false;
  await Promise.all(writers.map(({ waiter }) => waiter.waitFor("ready")));
  const loadFrom = Date.now();
  for (const { waiter } of writers) waiter.send({ type: "go" });
  await sleep(Number(load) * 1000);
  stopping = true;
  for (const { waiter } of writers) waiter.send({ type: "stop" });
  await Promise.all(writers.map(({ waiter }) => waiter.exited));
  const pendingAtStop = pending();

  const ids = shuffled(db.prepare("SELECT id FROM sessions WHERE voided_at IS NULL AND id LIKE 's-%'").all().map((row) => row.id));
  const update = db.prepare("UPDATE sessions SET title = ? WHERE id = ?");
  db.exec("BEGIN IMMEDIATE");
  ids.slice(0, Number(burst)).forEach((id, index) => update.run(`Burst title ${index}`, id));
  db.exec("COMMIT");
  const stopped = Date.now();
  const stoppedMonotonic = performance.now();
  let killedAt;
  while (!current()) {
    if (Date.now() - stopped > 60_000) {
      console.log(
        JSON.stringify({
          cores: CORES, scenario, stuck: true, pendingAtStop, pendingNow: pending(),
          elapsedMonotonicMs: round(performance.now() - stoppedMonotonic),
          status: maintenance.readProjectionStatus(db, storage.PROJECTIONS),
          products: products.map(([kind, { child, stderr }]) => ({ kind, pid: child.pid, exit: child.exitCode, signal: child.signalCode, stderr: stderr().slice(-1500) })),
          lastEvents: events().slice(-12).map((e) => ({ ...e, t: e.t - stopped })),
        }),
      );
      throw new Error("not current after 60 s");
    }
    if (scenario === "api-killed" && killedAt === undefined && Date.now() - stopped > 600) {
      api.child.kill("SIGKILL");
      await api.exited;
      killedAt = Date.now() - stopped;
    }
    await sleep(10);
  }
  const zeroAt = Date.now();
  await sleep(300);
  db.exec("INSERT INTO search_fts (search_fts, rank) VALUES ('integrity-check', 0)");
  const all = events();
  const during = all.filter((e) => e.t >= loadFrom && e.t < stopped);
  const after = all.filter((e) => e.t >= stopped && e.t <= zeroAt + 50);
  const count = (list, kind) => list.filter((e) => e.kind === kind).length;
  const holds = after.filter((e) => e.kind === "slice").map((e) => e.ms);
  console.log(
    JSON.stringify({
      cores: CORES, scenario, sweepers: products.length, writes: writers.reduce((n, w) => n + w.acked, 0),
      writerBusy: writers.reduce((n, w) => n + w.busy, 0), writerFailed: writers.reduce((n, w) => n + w.failed, 0),
      load: { slices: count(during, "slice"), busy: count(during, "busy"), pendingAtStop },
      drain: {
        ms: zeroAt - stopped, slices: holds.length, busy: count(after, "busy"), holdMedianMs: round(median(holds)), holdMaxMs: round(Math.max(...holds)),
        processes: new Set(after.filter((e) => e.kind === "slice").map((e) => e.pid)).size,
      },
      ...(killedAt === undefined ? {} : { killedAt }),
      skipped: maintenance.readProjectionStatus(db, storage.PROJECTIONS).reduce((n, row) => n + row.skipped, 0),
    }),
  );
} finally {
  db.close();
  await sandbox.stopAll();
  rmSync(sandbox.root, { recursive: true, force: true });
}
