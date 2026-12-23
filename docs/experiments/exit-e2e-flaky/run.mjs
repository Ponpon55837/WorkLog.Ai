// Runs one case many times and compares every verdict with the one its test declares.
//   node docs/experiments/exit-e2e-flaky/run.mjs --case <name> [--repeat 5] [--browser firefox] [--variant store]
// With a variant, the web app is built with that repair first (variants.mjs); the reds of the case are then expected green.
// Exit code: 0 every run as declared, 1 some run was not, 2 this script failed or ran out of time.
/* global fetch, AbortSignal, setTimeout, clearTimeout */
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { build, VARIANTS } from "./variants.mjs";

const LIMIT_MS = 52_000;
const FOLDER = resolve("docs/experiments/exit-e2e-flaky");
const cases = readdirSync(FOLDER).flatMap((file) => /^(.+)\.spec\.mjs$/.exec(file)?.[1] ?? []);
const children = new Set();
let current = "reading the arguments";
let stopped = false;

function option(name, fallback) {
  const given = process.argv.slice(2);
  const at = given.indexOf(`--${name}`);
  return at < 0 ? fallback : given[at + 1];
}

async function freePort() {
  const probe = createServer();
  await new Promise((done, fail) => probe.once("error", fail).listen(0, "127.0.0.1", done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

function start(args, env, cwd) {
  // Its own process group, so its workers and browsers end with it.
  const child = spawn(process.execPath, args, { env, cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  child.output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (child.output += chunk));
  child.ended = new Promise((done) =>
    child.once("exit", (code) => {
      children.delete(child);
      done(code);
    }),
  );
  return child;
}

function signal(child, name) {
  try {
    process.kill(-child.pid, name);
  } catch {
    // Already gone.
  }
}

/** Browsers live in groups of their own, so the runner is asked first and closes them; the kill is for what is left. */
async function stopAll() {
  stopped = true;
  const running = [...children];
  for (const child of running) signal(child, "SIGINT");
  const ended = Promise.all(running.map((child) => child.ended));
  let patience;
  await Promise.race([ended, new Promise((done) => (patience = setTimeout(done, 4_000)))]);
  clearTimeout(patience);
  for (const child of running) signal(child, "SIGKILL");
  await ended;
}

function serverEnv(temp, port) {
  const home = join(temp, "home");
  return {
    ...process.env,
    WORK_INTELLIGENCE_PORT: String(port),
    WORK_INTELLIGENCE_DB: join(temp, "db.sqlite"),
    WORK_INTELLIGENCE_BACKUP: "off",
    WORK_INTELLIGENCE_BACKUP_DIR: join(temp, "backups"),
    WORK_INTELLIGENCE_ALLOWED_ORIGINS: "",
    WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence"),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
  };
}

async function healthy(baseUrl, server) {
  const until = Date.now() + 15_000;
  while (Date.now() < until && server.exitCode === null) {
    const answer = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1_000) }).catch(() => undefined);
    if (answer?.ok) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`the server is not healthy: ${server.output.slice(-500)}`);
}

const plain = (text) => text.replaceAll(new RegExp(`${String.fromCodePoint(27)}\\[[0-9;]*m`, "g"), "");

function verdicts(report) {
  const all = [];
  const walk = (suite) => {
    for (const inner of suite.suites ?? []) walk(inner);
    for (const spec of suite.specs ?? []) {
      for (const run of spec.tests) {
        const wanted = run.annotations.find((note) => note.type.startsWith("expect-"));
        const [result] = run.results;
        const errors = (result?.errors ?? []).map((error) => plain(error.message ?? ""));
        const red = wanted?.type === "expect-red";
        // A red run counts only with the words of the CI failure, never for a step of the reproduction that ran late.
        const asDeclared = red
          ? result?.status === "failed" &&
            errors.some((text) => text.includes(wanted.description)) &&
            !errors.some((text) => text.includes("STEP TIMEOUT"))
          : wanted?.type === "expect-green" && result?.status === "passed";
        const measured = run.annotations.flatMap((note) => (note.type === "measured" ? [note.description] : []));
        all.push({
          title: spec.title,
          red,
          asDeclared,
          measured,
          status: result?.status ?? "not run",
          error: errors[0],
          stack: errors.join("\n"),
        });
      }
    }
  };
  for (const suite of report.suites) walk(suite);
  return all;
}

function print(all) {
  for (const [title, runs] of Map.groupBy(all, (run) => run.title)) {
    const good = runs.filter((run) => run.asDeclared).length;
    const label = runs[0].red ? "red  " : "green";
    console.log(
      `${good === runs.length ? "as declared" : "NOT AS DECLARED"}  ${label} ${good}/${runs.length}  ${title}`,
    );
    for (const line of runs[0].measured) console.log(`    ${line}`);
    if (process.env.EXIT_FLAKY_VERBOSE) for (const run of runs) if (run.error) console.log(run.stack);
    const sample = runs.find((run) => !run.asDeclared) ?? runs.find((run) => run.red);
    if (sample?.error) console.log(`    ${sample.status}: ${sample.error.split("\n").slice(0, 3).join(" | ")}`);
  }
}

async function main(temp) {
  const name = option("case", "");
  const repeat = Number(option("repeat", "5"));
  if (!cases.includes(name)) throw new Error(`--case takes one of ${cases.join(", ")}`);
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error("--repeat takes a positive integer");
  const browser = option("browser", "chromium");
  if (!["chromium", "firefox", "webkit"].includes(browser))
    throw new Error("--browser takes chromium, firefox or webkit");
  const variant = option("variant", "");
  if (variant && !VARIANTS.includes(variant)) throw new Error(`--variant takes one of ${VARIANTS.join(", ")}`);
  current = `building ${variant}`;
  const served = variant ? await build(variant, temp) : process.cwd();
  current = "starting the server";
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const server = start([resolve("tests/e2e/server.mjs")], serverEnv(temp, port), served);
  await healthy(baseUrl, server);
  current = `running ${name} ${repeat} times`;
  const reportPath = join(temp, "report.json");
  const config = join(FOLDER, "playwright.config.mjs");
  const runner = start(
    [resolve("node_modules/@playwright/test/cli.js"), "test", `${name}.spec.mjs`, "-c", config].concat([
      "--reporter",
      "json",
      "--repeat-each",
      String(repeat),
    ]),
    {
      ...process.env,
      EXIT_FLAKY_BASE_URL: baseUrl,
      EXIT_FLAKY_TEMP: temp,
      EXIT_FLAKY_BROWSER: browser,
      EXIT_FLAKY_VARIANT: variant || "head",
      PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath,
    },
  );
  await runner.ended;
  if (stopped) return 2;
  current = "reading the results";
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, "utf8"));
  } catch (error) {
    throw new Error(`no report: ${runner.output.slice(-1_000)}`, { cause: error });
  }
  const all = verdicts(report);
  if (all.length === 0) throw new Error(`no test ran: ${JSON.stringify(report.errors)}`);
  print(all);
  return all.every((run) => run.asDeclared) ? 0 : 1;
}

const temp = mkdtempSync(join(tmpdir(), "exit-e2e-flaky-"));
let timer;
const late = new Promise((_, reject) => {
  timer = setTimeout(() => reject(new Error(`no result after ${LIMIT_MS} ms`)), LIMIT_MS);
});
try {
  process.exitCode = await Promise.race([main(temp), late]);
} catch (error) {
  console.error(`FAILED while ${current}: ${error.message}`);
  process.exitCode = 2;
} finally {
  clearTimeout(timer);
  await stopAll();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
