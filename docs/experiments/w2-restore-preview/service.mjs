// node docs/experiments/w2-restore-preview/service.mjs [--database=FILE]
// The real API server as its own process: while a preview holds its snapshots, reads and writes are answered; the stop of
// the service, which folds the WAL in, leaves key(current) as it was. FILE (a copy is served) makes it a large one.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { option } from "./options.mjs";
import { PRODUCT_ROOT, storage } from "./product.mjs";
import { compareStates, currentKey, preview, sourceKey } from "./model.mjs";
import { raw, World } from "./world.mjs";

const given = option("database");
const world = new World();
if (given) {
  cpSync(given, world.path);
} else {
  world.seed();
  world.add();
}
const source = world.backup("chosen");
world.stop();
raw(world.path, (db) => db.exec("PRAGMA wal_checkpoint(TRUNCATE)"));

const port = await new Promise((done) => {
  const probe = createServer().listen(0, "127.0.0.1", () => {
    const { port: free } = probe.address();
    probe.close(() => done(free));
  });
});
const kept = Object.entries(process.env).filter(([name]) => !/^(WORK_INTELLIGENCE_|npm_)/.test(name));
const home = join(world.root, "home");
mkdirSync(home);
const server = spawn(process.execPath, ["--no-warnings", join(PRODUCT_ROOT, "apps/server/dist/index.js")], {
  env: {
    ...Object.fromEntries(kept),
    HOME: home,
    WORK_INTELLIGENCE_CONFIG_DIR: join(home, "config"),
    WORK_INTELLIGENCE_DB: world.path,
    WORK_INTELLIGENCE_BACKUP_DIR: join(world.root, "served-backups"),
    WORK_INTELLIGENCE_PORT: String(port),
  },
  stdio: ["ignore", "ignore", "inherit"],
});
const ended = new Promise((done) => server.once("exit", (code, signal) => done(code ?? signal)));
const api = async (method, path, body) => {
  const from = performance.now();
  const answer = await globalThis.fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const text = await answer.text();
  return { status: answer.status, ms: Math.round(performance.now() - from), text };
};

let problems = 0;
const say = (good, text) => {
  if (!good) problems += 1;
  console.log(`${good ? "ok " : "BAD"} ${text}`);
};
try {
  for (let i = 0; i < 100; i += 1) {
    if ((await api("GET", "/api/projects").catch(() => undefined))?.status === 200) break;
    await sleep(100);
  }
  const id = world.ids()[0];
  const shown = preview(source, world.path);
  say(shown.status === "compared", `preview of a served database: ${JSON.stringify(shown)}`);

  // Held open across several requests, as a slow preview would be.
  const current = storage.openDatabaseConnection(world.path, { readOnly: true });
  const backup = storage.openDatabaseConnection(source, { readOnly: true });
  current.exec("BEGIN");
  const first = compareStates(current, backup);
  const read = await api("GET", `/api/sessions/${id}`);
  say(read.status === 200, `read during the preview: ${read.status} in ${read.ms} ms`);
  for (const title of ["written during it", "written again"]) {
    const wrote = await api("PATCH", `/api/sessions/${id}/title`, { title });
    say(wrote.status === 200, `write during the preview: ${wrote.status} in ${wrote.ms} ms ${wrote.status === 200 ? "" : wrote.text}`);
  }
  say(JSON.stringify(compareStates(current, backup)) === JSON.stringify(first), "the snapshot still answers the same");
  current.exec("COMMIT");
  current.close();
  backup.close();

  const again = currentKey(world.path);
  say(again !== shown.expected.current, `the write is a change: ${shown.expected.current.split(":")[1]} -> ${again.split(":")[1]}`);
  const wal = () => statSync(`${world.path}-wal`, { throwIfNoEntry: false })?.size ?? 0;
  const before = wal();
  server.kill("SIGTERM");
  const code = await ended;
  say(currentKey(world.path) === again, `the service stopped (${code}), its WAL ${before} -> ${wal()} bytes, the key is the same`);
  say(sourceKey(source) === shown.expected.source, "the backup's key is the same");
} finally {
  server.kill("SIGKILL");
  await ended;
}
process.exitCode = problems ? 1 : 0;
