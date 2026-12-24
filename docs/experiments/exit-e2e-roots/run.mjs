// Runs one case and compares what every round did with what the case declares.
//   node docs/experiments/exit-e2e-roots/run.mjs --list
//   node docs/experiments/exit-e2e-roots/run.mjs --case <name> [--rounds 20] [--shards 2]
// A shard is one browser run with its own server and database. `--shards 1 --rounds 1` is the quickest look.
// Exit code: 0 as declared, 1 not, 2 this script failed.
/* global setTimeout, clearTimeout */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { makeTree } from "./tree.mjs";

const LOADING = "shows outstanding-item loading, empty, and error states";
const STATUS = "shows stale MCP connections and refreshes them from the system status API";
const FIRST_RUN = "guides first-run setup only while a project or Session is missing and passes axe @accessibility";
// The two ways a handler ends that was still reading the server when its test ended.
const LEFT_BEHIND = /while running route callback|Response has been disposed/;
const SLOW_DASHBOARD = [{ path: "^/api/dashboard$", ms: [600] }];
const SLOW_PAGE = [{ path: "^/assets/SessionsView-.*js", ms: [950], fresh: true }];
const SLOW_SECOND_STATUS = [{ path: "^/api/system/status", ms: [500], second: true }];
const SLOW_DETAIL = [{ path: "^/api/sessions/[0-9a-f-]+$", ms: [150] }];
const SLOW_HOME = [{ path: "^/assets/DashboardView-.*js", ms: [800, 950, 1100, 1250, 1400], fresh: true }];
const NOT_FOCUSED = "toBe(expected)";
const STILL_OPEN = "toBeHidden() failed";
// The editor opened on the old copy: refused, or, when another writer also saved, the typed text wrongly set aside.
const OLD_COPY = /toBeHidden\(\) failed|toContainText\(expected\) failed[\s\S]*你輸入但沒有儲存的文字/;
const TWO_TABS = { file: "session-editor-two-tabs", rounds: 8 };

// `leak`: a round that ran to its end left a request behind, and Playwright failed the next round for it, so at most
// every second round is red.
// `blames`: the one failure is that, and it is filed under this test. `red`: the words every round must fail with. `flaky`: some rounds fail with them, and none with others. Else all pass.
const CASES = {
  "focus-minimal": {
    file: "roots",
    grep: "minimal: .* with autofocus",
    browser: "webkit",
    red: NOT_FOCUSED,
    rounds: 20,
  },
  "focus-minimal-no-attribute": { file: "roots", grep: "minimal: .* without autofocus", browser: "webkit", rounds: 20 },
  "focus-minimal-firefox": { file: "roots", grep: "minimal: ", browser: "firefox", rounds: 10 },
  "focus-minimal-chromium": { file: "roots", grep: "minimal: ", rounds: 10 },
  "focus-app": { file: "roots", grep: "app: focus", browser: "webkit", red: NOT_FOCUSED, rounds: 10 },
  "focus-app-chromium": { file: "roots", grep: "app: focus", rounds: 10 },
  "focus-app-repaired": {
    file: "roots",
    grep: "app: focus",
    browser: "webkit",
    variant: "autofocus-marker",
    rounds: 10,
  },
  "focus-suite-repaired": { file: "keyboard-layers", browser: "webkit", variant: "autofocus-marker", rounds: 5 },
  "reopen-app": { file: "roots", grep: "app: the editor", red: STILL_OPEN, rounds: 5 },
  "reopen-app-repaired": { file: "roots", grep: "app: the editor", variant: "saved-version", rounds: 10 },
  "reopen-app-wrong-repair": {
    file: "roots",
    grep: "app: the editor",
    variant: "saved-stale",
    red: STILL_OPEN,
    rounds: 5,
  },
  "reopen-suite": { ...TWO_TABS, delays: SLOW_DETAIL, flaky: OLD_COPY },
  "reopen-suite-repaired": { ...TWO_TABS, delays: SLOW_DETAIL, variant: "saved-version" },
  loading: { loop: LOADING, delays: SLOW_PAGE, flaky: "outstanding-items-loading", rounds: 3 },
  "loading-patched": { loop: LOADING, delays: SLOW_PAGE, patched: true, rounds: 8 },
  "loading-patched-broken-app": {
    ...{ loop: LOADING, patched: true, variant: "no-skeleton", red: "outstanding-items-loading", rounds: 2 },
  },
  // The same writing elsewhere, under the same pressure: none of these went red.
  // A loading state of 500 ms, looked for by polling.
  "same-insights-loading": {
    file: "dashboard-insights",
    grep: "distinguish loading, failure and empty",
    delays: SLOW_HOME,
    rounds: 10,
  },
  // Handlers elsewhere that read the server and are not waited for at the end; every other answer is late.
  "same-git-source": {
    file: "project-git-source",
    grep: "does not reopen it when it comes back|cannot be used is highlighted",
    delays: [{ path: "^/api/projects$", ms: [600, 0] }],
    rounds: 5,
  },
  "same-outstanding-focus": {
    file: "outstanding-focus",
    grep: "old rows are drawn once more",
    delays: [{ path: "^/api/outstanding-items", ms: [600, 0] }],
    rounds: 5,
  },
  "same-report-presentation": {
    file: "report-presentation",
    grep: "long summary preserves",
    delays: [{ path: "^/api/reports/(summaries|synthesis-state)", ms: [600, 0] }],
    rounds: 5,
  },
  // One test after the other, as the suite runs them: the first leaves a request behind, the second is the one that fails.
  "status-blamed": { grep: `${FIRST_RUN}|${STATUS}`, delays: SLOW_DASHBOARD, blames: STATUS, rounds: 1 },
  "status-blamed-patched": { grep: `${FIRST_RUN}|${STATUS}`, delays: SLOW_DASHBOARD, patched: true, rounds: 1 },
  "first-run": { loop: FIRST_RUN, delays: SLOW_DASHBOARD, leak: true, rounds: 4 },
  "first-run-patched": { loop: FIRST_RUN, delays: SLOW_DASHBOARD, patched: true, rounds: 4 },
  "first-run-broken-app": {
    loop: FIRST_RUN,
    delays: SLOW_DASHBOARD,
    variant: "checklist-stuck",
    leak: true,
    rounds: 2,
  },
  "first-run-patched-broken-app": {
    loop: FIRST_RUN,
    patched: true,
    variant: "checklist-stuck",
    red: "first-run-checklist",
    rounds: 2,
  },
  status: { loop: STATUS, delays: SLOW_SECOND_STATUS, leak: true, rounds: 8 },
  "status-patched": { loop: STATUS, delays: SLOW_SECOND_STATUS, patched: true, rounds: 10 },
  "status-patched-broken-app": {
    loop: STATUS,
    patched: true,
    variant: "refresh-dead",
    red: "agent-mcp-reconnect",
    rounds: 2,
  },
};

const given = process.argv.slice(2);
function option(name, fallback) {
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

const plain = (text) => text.replaceAll(new RegExp(`${String.fromCodePoint(27)}\\[[0-9;]*m`, "g"), "");

/** One entry a round: its errors, those raised after its end included (Playwright files them under no test). */
function rounds(report) {
  const all = [];
  const walk = (suite) => {
    for (const inner of suite.suites ?? []) walk(inner);
    for (const spec of suite.specs ?? [])
      for (const { results } of spec.tests)
        all.push({
          title: spec.title,
          status: results[0]?.status ?? "not run",
          errors: (results[0]?.errors ?? []).map((one) => plain(one.message ?? "")),
        });
  };
  for (const suite of report.suites) walk(suite);
  return { all, outside: report.errors.map((one) => plain(one.message ?? "")) };
}

async function shard(one, count, temp, index) {
  const root = join(temp, `tree-${index}`);
  await makeTree(root, { ...one, rounds: count });
  const port = await freePort();
  const reportPath = join(temp, `report-${index}.json`);
  const args = [resolve("node_modules/@playwright/test/cli.js"), "test", `${one.file ?? "work-intelligence"}.spec`];
  args.push("-c", resolve("docs/experiments/exit-e2e-roots/suite.config.mjs"), "--reporter", "json", "--workers", "1");
  args.push("--project", one.browser ?? "chromium", "--grep", one.loop ?? one.grep ?? ".");
  if (!one.loop) args.push("--repeat-each", String(count));
  const child = spawn(process.execPath, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      CI: "",
      EXIT_ROOTS_TREE: root,
      EXIT_ROOTS_OUT: join(temp, `out-${index}`),
      EXIT_ROOTS_DELAYS: JSON.stringify(one.delays ?? []),
      WORK_INTELLIGENCE_E2E_WEB_PORT: String(port),
      WORK_INTELLIGENCE_E2E_DB: join(temp, `db-${index}.sqlite`),
      PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath,
    },
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output += chunk));
  // Asked to stop, Playwright closes its browsers and the server; killed, it would leave them.
  const timer = setTimeout(() => child.kill("SIGINT"), Number(option("limit", "100")) * 1_000);
  await new Promise((done) => child.once("exit", done));
  clearTimeout(timer);
  try {
    return rounds(JSON.parse(readFileSync(reportPath, "utf8")));
  } catch (error) {
    throw new Error(`no report: ${output.slice(-1_500)}`, { cause: error });
  }
}

async function main(temp) {
  const name = option("case", "");
  const one = CASES[name];
  if (!one) {
    console.log(Object.keys(CASES).join("\n"));
    return given.includes("--list") ? 0 : 2;
  }
  const shards = Number(option("shards", "2"));
  const count = Number(option("rounds", String(one.rounds)));
  const started = Date.now();
  const parts = await Promise.all(Array.from({ length: shards }, (_, index) => shard(one, count, temp, index)));
  const all = parts.flatMap((part) => part.all);
  const outside = parts.flatMap((part) => part.outside);
  const words = one.red ?? one.flaky ?? (one.leak || one.blames ? LEFT_BEHIND : undefined);
  const hit = (errors) =>
    words !== undefined && errors.some((text) => (words instanceof RegExp ? words.test(text) : text.includes(words)));
  const failed = all.filter((round) => hit(round.errors));
  const red = failed.length + outside.filter((text) => hit([text])).length;
  const other = [
    ...all
      .filter((round) => round.status !== "passed" && !hit(round.errors))
      .map((round) => round.errors[0] ?? round.status),
    ...outside.filter((text) => !hit([text])),
  ];
  const [wanted, met] = one.red
    ? ["every round red", red === all.length]
    : one.flaky
      ? ["some rounds red", red > 0]
      : one.leak
        ? ["some rounds fail the next", red > 0]
        : one.blames
          ? [
              `only "${one.blames}" red`,
              red === shards && failed.length === red && failed.every((round) => round.title === one.blames),
            ]
          : ["every round green", red === 0];
  const good = all.length > 0 && other.length === 0 && met;
  const seconds = Math.round((Date.now() - started) / 1_000);
  console.log(
    `${good ? "as declared" : "NOT AS DECLARED"}  ${name}: ${red}/${all.length} red, declared ${wanted} (${seconds} s)`,
  );
  if (red > 0) console.log(`    red with: ${words}`);
  for (const text of [...new Set(other)].slice(0, 3))
    console.log(`    other: ${text.split("\n").slice(0, 6).join(" | ")}`);
  return good ? 0 : 1;
}

const temp = mkdtempSync(join(tmpdir(), "exit-e2e-roots-"));
try {
  process.exitCode = await main(temp);
} catch (error) {
  console.error(`FAILED: ${error.message}`);
  process.exitCode = 2;
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
