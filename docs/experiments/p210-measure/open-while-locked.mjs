// Question 2, the times: another connection holds the write lock for HOLD ms while the built API or MCP server opens.
//   node open-while-locked.mjs <workDir> <api|mcp> [hold=6000]
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { CORES, projector, ROOT, round, storage } from "./lib.mjs";

const [work, kind, hold = "6000"] = process.argv.slice(2);
const directory = mkdtempSync(join(work, "open-"));
const path = join(directory, "copy.sqlite");
copyFileSync(join(work, "XS", "scale-XS.sqlite"), path);
const db = new DatabaseSync(path);
db.exec("UPDATE sessions SET title = 'Wisteria ' || id WHERE rowid % 4 = 0");
const current = () => storage.PROJECTIONS.every((projection) => projector.isProjectionCurrent(db, projection));
const root = db.prepare("SELECT root_path FROM projects LIMIT 1").get().root_path;

const port = await new Promise((done) => {
  const probe = createServer().listen(0, "127.0.0.1", () => {
    const { port: free } = probe.address();
    probe.close(() => done(free));
  });
});
const probeFile = join(directory, "probe.jsonl");
writeFileSync(probeFile, "");
mkdirSync(join(directory, "home"));
const holder = new DatabaseSync(path);
holder.exec("BEGIN IMMEDIATE");
const start = performance.now();
const at = () => round(performance.now() - start, 0);
const child = spawn(
  process.execPath,
  [
    "--import", pathToFileURL(join(import.meta.dirname, "lock-probe.mjs")).href,
    join(ROOT, kind === "api" ? "apps/server/dist/index.js" : "apps/mcp/dist/index.js"),
  ],
  {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH, HOME: join(directory, "home"), WORK_INTELLIGENCE_DB: path, PROBE_FILE: probeFile,
      WORK_INTELLIGENCE_PORT: String(port), WORK_INTELLIGENCE_BACKUP: "off",
      WORK_INTELLIGENCE_CONFIG_DIR: join(directory, "home", "config"),
    },
  },
);
let output = "";
child.stderr.on("data", (chunk) => (output += chunk));
child.stdout.on("data", (chunk) => (output += chunk));
const until = async (test) => {
  while (!test()) {
    if (child.exitCode !== null) throw new Error(`exited: ${output}`);
    await sleep(5);
  }
};
let id = 0;
const rpc = async (method, params) => {
  id += 1;
  const mine = id;
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: mine, method, params })}\n`);
  let answer;
  await until(() => (answer = output.split("\n").find((line) => line.startsWith("{") && line.endsWith("}") && line.includes(`"id":${mine}`))));
  return JSON.parse(answer);
};
const search = async () => {
  const asked = performance.now();
  const body =
    kind === "api"
      ? await (await globalThis.fetch(`http://127.0.0.1:${port}/api/search?q=wisteria`)).json()
      : JSON.parse(
          (await rpc("tools/call", { name: "work_read", arguments: { operation: "work_search", arguments: { q: "wisteria", projectRoot: root } } }))
            .result.content[0].text,
        );
  return { answeredAt: at(), tookMs: round(performance.now() - asked, 0), completeness: body.completeness ?? "complete" };
};

const result = { cores: CORES, kind, holdMs: Number(hold) };
try {
  if (kind === "api") await until(() => output.includes("listening on"));
  else {
    await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "p210", version: "0" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  }
  result.readyAt = at();
  result.firstRead = await search();
  result.secondRead = await search();
  await sleep(Math.max(0, Number(hold) - (performance.now() - start)));
  const releasedAt = Date.now();
  result.heldForMs = at();
  result.currentBeforeRelease = current();
  holder.exec("ROLLBACK");
  const released = performance.now();
  while (!current()) await sleep(5);
  result.currentAfterReleaseMs = round(performance.now() - released, 0);
  result.lastRead = await search();
  const events = readFileSync(probeFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  result.slicesBusyWhileHeld = events.filter((e) => e.kind === "busy" && e.t < releasedAt).length;
  result.waitsMs = events.filter((e) => e.kind === "wait").map((e) => e.ms);
  console.log(JSON.stringify(result));
} finally {
  child.kill("SIGKILL");
  await new Promise((done) => child.once("exit", done));
  holder.close();
  db.close();
  rmSync(directory, { recursive: true, force: true });
}
