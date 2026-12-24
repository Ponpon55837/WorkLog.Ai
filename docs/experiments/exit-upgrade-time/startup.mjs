import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

/*
 * node docs/experiments/exit-upgrade-time/startup.mjs [--fixture=<schema 46 file>] [--browser] [--mistake=late-clock]
 *
 * What the App waits for between its launch and a usable page, with the real desktop child of this build (`pnpm build`
 * first), on Windows, macOS or Linux. It prints numbers and sets no threshold; no workflow runs it. Without --fixture
 * the tier S file is built. The parts of an update's first launch, as `apps/desktop` runs them:
 *
 *   refused   the launch itself: a child starts, reads the file's version and is stopped (SCHEMA_UPDATE_NOT_APPROVED)
 *   preview   the person agreed: a second child reads the file again
 *   upgrade   a third child starts, upgrades and serves
 *   again     the next launch of the same file
 *
 * With --browser (Playwright's Chromium; WI_CHROMIUM names another binary) each serving part ends at the usable page: the
 * page's view is there and its last answer has come. Without it, it ends when the page's files are read.
 * Electron's own start, the bundled runtime's check and the browser's start are not in it.
 *
 * Checks, by clocks that are not this process's: a child's process start (its own `performance.timeOrigin`) lies between
 * the spawn and its hello, and every migration's `applied_at` between `start` and `database-opened`.
 */
const root = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..");
const option = (name) =>
  process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const workspace = mkdtempSync(join(tmpdir(), "wi-startup-"));
const database = join(workspace, "old.sqlite");
const problems = [];
const CLOCK_TOLERANCE_MS = 20;

function fixture() {
  const given = option("fixture");
  if (given) return given;
  const bench = join(root, "packages", "storage", "bench", "upgrade-scale.bench.mjs");
  const built = spawnSync(process.execPath, [bench, "--tier=S", "--fixture-only", `--workspace=${workspace}`], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const file = join(workspace, "variant-T.sqlite");
  if (built.status !== 0 || !existsSync(file)) throw new Error("The schema 46 file could not be built.");
  return file;
}

const freePort = () =>
  new Promise((resolvePort, reject) => {
    const server = createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });

/** The desktop child, with the time each message arrived in milliseconds since its spawn. */
function startChild() {
  const directory = mkdtempSync(join(workspace, "child-"));
  const entry = join(directory, "desktop-child.mjs");
  const originFile = join(directory, "origin");
  const module = pathToFileURL(join(root, "apps", "server", "dist", "desktop-child.js")).href;
  writeFileSync(
    entry,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(originFile)}, String(performance.timeOrigin));\n` +
      `const { runDesktopChild } = await import(${JSON.stringify(module)});\nprocess.exitCode = await runDesktopChild();\n`,
  );
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^WORK_INTELLIGENCE_/i.test(name)),
  );
  const epoch = performance.timeOrigin + performance.now();
  const child = spawn(process.execPath, [entry], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: {
      ...inherited,
      HOME: directory,
      USERPROFILE: directory,
      WORK_INTELLIGENCE_CONFIG_DIR: join(directory, "config"),
      WORK_INTELLIGENCE_WEB_DIST: join(root, "apps", "web", "dist"),
      NODE_OPTIONS: "--disable-warning=ExperimentalWarning",
    },
  });
  const now = () => performance.timeOrigin + performance.now();
  const received = [];
  let wake = () => undefined;
  child.on("message", (message) => {
    received.push({ message, at: now() });
    wake();
  });
  child.once("exit", (code) => {
    received.push({ message: { type: "exited", code }, at: now() });
    wake();
  });
  const next = async (type) => {
    for (;;) {
      const found = received.find((entry_) => [type, "failed", "exited"].includes(entry_.message.type));
      if (found?.message.type === type) return found;
      if (found) throw new Error(`The child ended before ${type}: ${JSON.stringify(found.message)}`);
      await new Promise((resolveWake) => (wake = resolveWake));
    }
  };
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  const stop = async () => {
    child.send({ type: "shutdown" });
    await exited;
  };
  return { child, epoch, now, next, stop, origin: () => Number(readFileSync(originFile, "utf8")) };
}

async function toPage(port, now) {
  const base = `http://127.0.0.1:${port}`;
  if (!process.argv.includes("--browser")) {
    const html = await (await globalThis.fetch(`${base}/`)).text();
    const files = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((match) => match[1]);
    await Promise.all(files.map(async (file) => (await globalThis.fetch(`${base}${file}`)).arrayBuffer()));
    return { at: now(), what: "the page's files read" };
  }
  const { chromium } = createRequire(join(root, "package.json"))("playwright");
  const browser = await chromium.launch(process.env.WI_CHROMIUM ? { executablePath: process.env.WI_CHROMIUM } : {});
  try {
    const page = await browser.newPage();
    const answers = [];
    const from = now();
    page.on("requestfinished", (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith("/api/")) answers.push({ pathname, at: now() });
    });
    await page.goto(`${base}/`);
    await page.getByTestId("page-view").waitFor();
    const view = now();
    await page.waitForLoadState("networkidle");
    const last = Math.max(view, ...answers.map((answer) => answer.at));
    return { at: last, from, view, answers: answers.length, what: "view shown and its answers in" };
  } finally {
    await browser.close();
  }
}

/** One child from spawn to stop; `serve` also starts it. Returns [step, milliseconds] rows that add up to the total. */
async function launch(part, serve) {
  const run = startChild();
  const start = process.argv.includes("--mistake=late-clock") ? (await run.next("hello")).at : run.epoch;
  const rows = [];
  let last = start;
  const mark = (step, at) => {
    rows.push([step, at - last]);
    last = at;
  };
  const hello = await run.next("hello");
  mark("process start to hello", hello.at);
  if (!(run.origin() >= start - CLOCK_TOLERANCE_MS && run.origin() <= hello.at + CLOCK_TOLERANCE_MS))
    problems.push(`${part}: the child says it started ${(run.origin() - start).toFixed(0)} ms after the clock did`);
  run.child.send({ type: "preflight", path: database });
  const preflight = await run.next("preflight-result");
  if (preflight.message.status !== "ok") throw new Error(`Preflight: ${JSON.stringify(preflight.message)}`);
  mark("preflight (version, identity)", preflight.at);
  if (serve) {
    const port = await freePort();
    const sent = run.now();
    run.child.send({
      type: "start",
      runId: `startup-${randomUUID()}`,
      port,
      database: { path: database, identity: preflight.message.identity },
      backupDirectory: join(workspace, "backups"),
    });
    const opened = await run.next("database-opened");
    mark("open the database (the upgrade, when there is one)", opened.at);
    if (part === "upgrade") checkRecord(sent, opened.at);
    mark("web files, worker, listen, ready", (await run.next("ready")).at);
    const health = await globalThis.fetch(`http://127.0.0.1:${port}/api/health`);
    if (!health.ok) throw new Error(`Health: ${health.status}`);
    await health.arrayBuffer();
    mark("first HTTP answer", run.now());
    const page = await toPage(port, run.now);
    if (page.from) {
      mark("(this script starts a browser)", page.from);
      mark("page view shown", page.view);
    }
    mark(`${page.what}${page.answers ? ` (${page.answers} API answers)` : ""}`, page.at);
  }
  await run.stop();
  mark("(stop)", run.now());
  return { part, rows };
}

/** The product's own clock: each migration ended while the file was being opened, in ascending order. */
function checkRecord(sent, opened) {
  const db = new DatabaseSync(database, { readOnly: true });
  const applied = db.prepare("SELECT version, applied_at FROM schema_migrations WHERE version > 46 ORDER BY version").all();
  db.close();
  if (applied.length === 0) problems.push("upgrade: no migration was recorded");
  for (const { version, applied_at } of applied) {
    const at = Date.parse(applied_at);
    if (at < sent - CLOCK_TOLERANCE_MS || at > opened + CLOCK_TOLERANCE_MS)
      problems.push(`upgrade: migration ${version} was recorded outside the opening`);
  }
}

try {
  copyFileSync(fixture(), database);
  mkdirSync(join(workspace, "backups"));
  console.log(`node ${process.version}, sqlite ${process.versions.sqlite}, ${process.platform} ${process.arch}, ${cpus().length} x ${cpus()[0]?.model.trim()}`);
  console.log("| part | step | ms |\n| --- | --- | ---: |");
  for (const [part, serve] of [
    ["refused", false],
    ["preview", false],
    ["upgrade", true],
    ["again", true],
  ]) {
    const { rows } = await launch(part, serve);
    for (const [step, ms] of rows) console.log(`| ${part} | ${step} | ${ms.toFixed(0)} |`);
    const waited = rows.filter(([step]) => !step.startsWith("(this") && !(serve && step === "(stop)")).reduce((sum, [, ms]) => sum + ms, 0);
    console.log(`| ${part} | **total** | ${waited.toFixed(0)} |`);
  }
  console.log(problems.length === 0 ? "clocks agree: ok" : `FAIL\n  ${problems.join("\n  ")}`);
  process.exitCode = problems.length === 0 ? 0 : 1;
} finally {
  rmSync(workspace, { recursive: true, force: true, maxRetries: 5 });
}
