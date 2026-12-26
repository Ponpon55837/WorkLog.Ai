/*
 * What a user or an Agent waits for, in two builds, on one synthetic file: the released 1.7.36 beside this checkout.
 * The old build writes the file (fixture.mjs); each build then works on its own copy through what a user runs: the
 * server of `pnpm start`, the Dashboard in Chromium, and the MCP launcher over stdio. Runs alternate between the
 * builds, and nothing else runs meanwhile. It only reports; it gates nothing. See README.md for how to run it.
 * `node compare.mjs --old=<built 1.7.36 checkout> --tier=S --stage=fixture|start|http|screen|agent --work=<directory>`
 */
import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

const option = (name, fallback) =>
  process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const newRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const oldRoot = resolve(option("old"));
const tier = option("tier", "S");
const stage = option("stage");
const work = join(resolve(option("work")), tier);
const runs = Number(option("runs", "15"));
const BUILDS = [
  { name: "old", root: oldRoot, port: 4811 },
  { name: "new", root: newRoot, port: 4812 },
];
const fixturePath = join(work, "fixture.json");
const readFixture = () => JSON.parse(readFileSync(fixturePath, "utf8"));

const round = (value) => Number(value.toFixed(1));
function summary(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  return { median: round(sorted[Math.floor((sorted.length - 1) / 2)]), slowest: round(sorted.at(-1)), runs: sorted.length };
}
/** The builds in turn, the first one changing each run, so a slow moment of the machine falls on both. */
const turns = (run) => (run % 2 === 0 ? BUILDS : [...BUILDS].reverse());
/** A long tier is measured a few runs per command: `--append` adds this command's samples to the stage's earlier ones. */
const samplesPath = join(work, `${stage}-samples.json`);
const earlierSamples = (none) =>
  process.argv.slice(2).includes("--append") && existsSync(samplesPath)
    ? JSON.parse(readFileSync(samplesPath, "utf8"))
    : none;
const settledPath = (build) => join(work, `${build.name}-settled.sqlite`);

function environment(build, home, database) {
  mkdirSync(home, { recursive: true });
  return {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    WORK_INTELLIGENCE_CONFIG_DIR: join(home, "config"),
    WORK_INTELLIGENCE_DB: database,
    WORK_INTELLIGENCE_BACKUP_DIR: join(home, "backups"),
    WORK_INTELLIGENCE_PORT: String(build.port),
    NODE_OPTIONS: "--disable-warning=ExperimentalWarning",
  };
}

async function startServer(build, home, database) {
  const started = performance.now();
  const child = spawn(process.execPath, [join(build.root, "scripts", "start.mjs")], {
    env: environment(build, home, database),
    stdio: "ignore",
  });
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  for (;;) {
    if (child.exitCode !== null) throw new Error(`The ${build.name} server exited with ${child.exitCode}.`);
    const healthy = await globalThis.fetch(`http://127.0.0.1:${build.port}/api/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (healthy) break;
    await sleep(5);
  }
  const readyMs = performance.now() - started;
  const stop = async () => {
    child.kill("SIGTERM");
    await exited;
  };
  return { readyMs, started, stop };
}

/** Until the new build's sweep has built every projection (search, paths): what a read right after the upgrade waits for. */
async function waitForProjections(database, started) {
  const dist = (path) => import(pathToFileURL(join(newRoot, "packages", "storage", "dist", path)).href);
  const { PROJECTIONS } = await dist("index.js");
  const { isProjectionCurrent } = await dist("projector/projector.js");
  const { SEARCH } = await dist("projector/search.js");
  let searchMs;
  for (;;) {
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      if (searchMs === undefined && isProjectionCurrent(db, SEARCH)) searchMs = performance.now() - started;
      if (PROJECTIONS.every((projection) => isProjectionCurrent(db, projection)))
        return { searchMs, allMs: performance.now() - started };
    } finally {
      db.close();
    }
    await sleep(50);
  }
}

function fileSize(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const page = db.prepare("PRAGMA page_size").get().page_size;
    const free = db.prepare("PRAGMA freelist_count").get().freelist_count;
    return { bytes: statSync(path).size, reusableBytes: free * page };
  } finally {
    db.close();
  }
}

/* The start: each build on a fresh copy of the old file (the new one upgrades it), then the new one again on its own. */
async function measureStart(fixture) {
  const samples = earlierSamples({ old: [], upgrade: [], searchIndexed: [], allIndexed: [], again: [] });
  const first = samples.old.length;
  const sizes = {};
  for (let run = 0; run < runs; run += 1) {
    for (const build of turns(first + run)) {
      const home = join(work, `start-${build.name}`);
      rmSync(home, { recursive: true, force: true });
      mkdirSync(home, { recursive: true });
      const database = join(home, "data.sqlite");
      copyFileSync(fixture.databasePath, database);
      const server = await startServer(build, home, database);
      if (build.name === "old") {
        samples.old.push(server.readyMs);
        await server.stop();
      } else {
        samples.upgrade.push(server.readyMs);
        const indexed = await waitForProjections(database, server.started);
        samples.searchIndexed.push(indexed.searchMs);
        samples.allIndexed.push(indexed.allMs);
        await server.stop();
        const again = await startServer(build, home, database);
        samples.again.push(again.readyMs);
        await again.stop();
      }
      if (run === runs - 1) {
        sizes[build.name] = fileSize(database);
        copyFileSync(database, settledPath(build));
        const backups = join(home, "backups");
        if (existsSync(backups))
          sizes[build.name].backups = readdirSync(backups, { recursive: true })
            .map((name) => ({ name: String(name), bytes: statSync(join(backups, String(name))).size }))
            .filter((entry) => entry.name.endsWith(".sqlite"));
      }
      rmSync(home, { recursive: true, force: true });
    }
  }
  writeFileSync(samplesPath, JSON.stringify(samples));
  return { start: Object.fromEntries(Object.entries(samples).map(([name, list]) => [name, summary(list)])), sizes };
}

/* In the page: does what `action` names, and says when. */
const act = (action) => {
  const begun = performance.now();
  if (action === "next") [...globalThis.document.querySelectorAll("button")].find((b) => b.textContent.includes("下一頁")).click();
  if (action === "open")
    [...globalThis.document.querySelectorAll("a, button, h2, h3, h4, strong, span, div")]
      .find((node) => node.children.length === 0 && /^Synthetic session \d+ /.test(node.textContent.trim()))
      .click();
  return begun;
};

/* In the page: the data requests made since `since`, and when the last of them was answered; `only` picks among them. */
const answered = ({ since, only }) => {
  const entries = performance
    .getEntriesByType("resource")
    .filter((entry) => new RegExp(only).test(entry.name) && !entry.name.includes("/api/events"))
    .filter((entry) => entry.startTime >= since);
  if (entries.length === 0) throw new Error(`Nothing was asked for (${only}).`);
  return {
    ms: Math.max(...entries.map((entry) => entry.responseEnd)) - since,
    requests: entries.length,
    bytes: entries.reduce((sum, entry) => sum + entry.decodedBodySize, 0),
    paths: entries.map((entry) => entry.name.replace(/^https?:\/\/[^/]+/, "")),
    each: entries.map((entry) => ({
      path: new globalThis.URL(entry.name).pathname,
      from: entry.startTime - since,
      took: entry.responseEnd - entry.startTime,
    })),
  };
};

/**
 * Waits until no data request is under way and none has started for 600 ms. The requests under way are counted here,
 * because the page's own list shows a request only once it was answered: a slow one would look like silence.
 */
function watchRequests(page) {
  const underWay = new Set();
  let changed = performance.now();
  const isData = (request) => request.url().includes("/api/") && !request.url().includes("/api/events");
  page.on("request", (request) => {
    if (!isData(request)) return;
    underWay.add(request);
    changed = performance.now();
  });
  for (const event of ["requestfinished", "requestfailed"])
    page.on(event, (request) => {
      if (underWay.delete(request)) changed = performance.now();
    });
  return async () => {
    const begun = performance.now();
    changed = begun;
    while (underWay.size > 0 || performance.now() - changed < 600) {
      if (performance.now() - begun > 30_000) throw new Error("The page never stopped asking.");
      await sleep(20);
    }
  };
}

/** Runs `measure` beside a server of each build, each on its own upgraded copy. */
async function withServers(measure) {
  const servers = {};
  try {
    for (const build of BUILDS) {
      const home = join(work, `web-${build.name}`);
      rmSync(home, { recursive: true, force: true });
      mkdirSync(home, { recursive: true });
      copyFileSync(settledPath(build), join(home, "data.sqlite"));
      servers[build.name] = await startServer(build, home, join(home, "data.sqlite"));
    }
    // Past each server's own start-up work (its daily backup, its sweep), so no sample shares the disk with it.
    await sleep(tier === "S" ? 5_000 : 12_000);
    return await measure();
  } finally {
    for (const server of Object.values(servers)) await server.stop();
    for (const build of BUILDS) rmSync(join(work, `web-${build.name}`), { recursive: true, force: true });
  }
}

const keep = (table, item, build, value) => ((table[item] ??= { old: [], new: [] })[build.name].push(value));

async function measureHttp(fixture) {
  const api = {};
  const requests = {
    "總覽的彙總": "/api/dashboard",
    待處理提醒: "/api/attention?page=1&pageSize=10",
    "歷程第 1 頁": "/api/sessions?page=1&pageSize=20",
    "歷程第 40 頁": "/api/sessions?page=40&pageSize=20",
    "歷程搜尋（常見字）": "/api/sessions?q=billing&page=1&pageSize=20",
    "歷程搜尋（找不到的字）": "/api/sessions?q=zzqxnomatch&page=1&pageSize=20",
    "知識搜尋": "/api/knowledge?q=billing&page=1&pageSize=20",
    "工作細節": `/api/sessions/${fixture.sessionId}`,
    "檔案熱點": `/api/insights/hotspots?projectId=${fixture.project.id}&from=2026-01-01&groupBy=file&limit=50&timeZone=UTC`,
    "月時間軸": "/api/insights/timeline?from=2026-11-01&to=2026-11-28&timeZone=UTC",
    "圖譜第 1 頁": `/api/graph?projectId=${fixture.project.id}&pageSize=180`,
    "週報": "/api/reports?period=week&date=2026-11-25&timeZone=UTC&evidencePageSize=20",
  };
  const answers = {};
  await withServers(async () => {
    for (let run = -1; run < runs; run += 1)
      for (const [item, path] of Object.entries(requests))
        for (const build of turns(run + 1)) {
          const begun = performance.now();
          const response = await globalThis.fetch(`http://127.0.0.1:${build.port}${path}`);
          const text = await response.text();
          if (!response.ok) throw new Error(`${build.name} ${path}: ${response.status} ${text.slice(0, 200)}`);
          // The first pass warms both builds and is not a sample.
          if (run >= 0) keep(api, item, build, performance.now() - begun);
          (answers[item] ??= {})[build.name] = text.length;
        }
  });
  return { api: summarize(api), answerCharacters: answers };
}

async function measureScreen() {
  const { chromium } = createRequire(join(newRoot, "package.json"))("@playwright/test");
  const browser = await chromium.launch(
    process.env.WI_CHROMIUM ? { executablePath: process.env.WI_CHROMIUM } : {},
  );
  const screen = earlierSamples({});
  const first = Object.values(screen)[0]?.old.length ?? 0;
  const asked = {};
  const measureRun = async (run, build) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-TW" });
    const page = await context.newPage();
    const settled = watchRequests(page);
    const origin = `http://127.0.0.1:${build.port}`;
    const timed = async (action) => {
      const since = await page.evaluate(act, action);
      await settled();
      return page.evaluate(answered, { since, only: "/api/" });
    };
    await page.goto(`${origin}/dashboard`);
    await settled();
    const overview = await page.evaluate(answered, { since: 0, only: "/api/" });
    const largest = await page.evaluate(
      () =>
        new Promise((done) => {
          new globalThis.PerformanceObserver((list) => done(list.getEntries().at(-1).startTime)).observe({
            type: "largest-contentful-paint",
            buffered: true,
          });
        }),
    );
    await page.goto(`${origin}/sessions`);
    await settled();
    const next = await timed("next");
    const open = await timed("open");
    await page.goto(`${origin}/sessions`);
    await settled();
    await page.keyboard.press("Control+k");
    await page.waitForTimeout(700);
    const since = await page.evaluate(act, "type");
    await page.keyboard.insertText("billing");
    await settled();
    // The Sessions and Knowledge both builds list; this checkout also searches the Knowledge pages' text after them.
    const search = await page.evaluate(answered, { since, only: "/api/(sessions|knowledge)\\?" });
    await context.close();
    if (run < 0) {
      // The first pass warms both builds and is not a sample.
      asked[build.name] = { overview: overview.paths, next: next.paths, open: open.paths, search: search.paths };
      return;
    }
    keep(screen, "開啟總覽：主要內容畫出", build, largest);
    keep(screen, "開啟總覽：全部資料到齊", build, overview.ms);
    keep(screen, "翻到歷程下一頁", build, next.ms);
    keep(screen, "點開一筆工作", build, open.ms);
    keep(screen, "Ctrl+K 搜尋（含停字等待）", build, search.ms);
    keep(screen, "（資料量）總覽請求數", build, overview.requests);
    keep(screen, "（資料量）總覽回應 KB", build, overview.bytes / 1024);
    // Where the overview's time goes: each request of the page, when it was sent and how long its answer took.
    for (const { path, from, took } of overview.each) {
      keep(screen, `（總覽的請求）${path} 送出`, build, from);
      keep(screen, `（總覽的請求）${path} 耗時`, build, took);
    }
  };
  try {
    await withServers(async () => {
      for (let run = -1; run < runs; run += 1) for (const build of turns(first + run + 1)) await measureRun(run, build);
    });
  } finally {
    await browser.close();
  }
  writeFileSync(samplesPath, JSON.stringify(screen));
  return { screen: summarize(screen), asked };
}

const summarize = (table) =>
  Object.fromEntries(
    Object.entries(table).map(([item, { old, new: current }]) => [
      item,
      // A request only one build sends has no samples in the other.
      { ...(old.length ? { old: summary(old) } : {}), ...(current.length ? { new: summary(current) } : {}) },
    ]),
  );

async function measureAgent(fixture) {
  const requireMcp = createRequire(join(newRoot, "apps", "mcp", "package.json"));
  const load = (path) => import(pathToFileURL(requireMcp.resolve(`@modelcontextprotocol/sdk/client/${path}.js`)).href);
  const { Client } = await load("index");
  const { StdioClientTransport } = await load("stdio");
  const clients = {};
  const table = {};
  const characters = {};
  const connect = {};
  for (const build of BUILDS) {
    const home = join(work, `agent-${build.name}`);
    rmSync(home, { recursive: true, force: true });
    mkdirSync(home, { recursive: true });
    copyFileSync(settledPath(build), join(home, "data.sqlite"));
    const begun = performance.now();
    const client = new Client({ name: "readme-facts", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(build.root, "apps", "mcp", "dist", "launcher.js")],
        env: environment(build, home, join(home, "data.sqlite")),
        stderr: "ignore",
      }),
    );
    const { tools } = await client.listTools();
    connect[build.name] = { ms: round(performance.now() - begun), toolDefinitionCharacters: JSON.stringify(tools).length };
    clients[build.name] = client;
  }
  const projectRoot = fixture.project.root;
  const operations = {
    "開工取得脈絡（帶任務）": () => ["work_read", "work_get_context", { projectRoot, task: "billing sync" }],
    "開工取得脈絡（帶任務與檔案）": () => [
      "work_read",
      "work_get_context",
      { projectRoot, task: "billing sync", paths: [fixture.hotPath] },
    ],
    "查檔案歷史（常改的檔案）": () => ["work_read", "work_get_file_history", { projectRoot, paths: [fixture.hotPath] }],
    "查檔案歷史（少改的檔案）": () => [
      "work_read",
      "work_get_file_history",
      { projectRoot, paths: [fixture.changedFile] },
    ],
    "搜尋": () => ["work_read", "work_search", { q: "billing sync", projectRoot }],
    "讀一筆工作": () => ["work_read", "work_get_session", { sessionId: fixture.sessionId, view: "handoff" }],
    "保存一筆工作": (run) => [
      "work_write_idempotent",
      "work_finalize_session",
      {
        projectRoot,
        idempotencyKey: `readme-facts-${run}`,
        title: `Synthetic saved work ${run}`,
        summary: "Synthetic Session the comparison saves.",
        changedFiles: [fixture.hotPath, fixture.changedFile, `src/bench/new-${run}.ts`],
        workSummary: {
          outcomes: ["Synthetic outcome"],
          scope: ["src"],
          decisions: [],
          verification: ["pnpm test passed"],
          nextSteps: [`Synthetic follow-up ${run}`],
        },
        verification: { status: "passed", summary: "synthetic" },
      },
    ],
  };
  try {
    await sleep(3_000);
    for (const [item, input] of Object.entries(operations))
      for (let run = -1; run < runs; run += 1)
        for (const build of turns(run + 1)) {
          const [name, operation, parameters] = input(run + 1);
          const begun = performance.now();
          const result = await clients[build.name].callTool({ name, arguments: { operation, arguments: parameters } });
          const took = performance.now() - begun;
          const text = result.content.map((part) => part.text ?? "").join("");
          const outcome = JSON.parse(text).outcome;
          if (result.isError || ["skipped", "rejected", "not_found"].includes(outcome))
            throw new Error(`${build.name} ${operation}: ${text.slice(0, 400)}`);
          if (run >= 0) (table[item] ??= { old: [], new: [] })[build.name].push(took);
          (characters[item] ??= {})[build.name] = text.length;
        }
  } finally {
    for (const client of Object.values(clients)) await client.close();
    for (const build of BUILDS) rmSync(join(work, `agent-${build.name}`), { recursive: true, force: true });
  }
  return { connect, agent: summarize(table), answerCharacters: characters };
}

mkdirSync(work, { recursive: true });
if (stage === "fixture") {
  const built = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("fixture.mjs", import.meta.url)), `--old=${oldRoot}`, `--tier=${tier}`, `--out=${work}`],
    { stdio: "inherit" },
  );
  if (built.status !== 0) throw new Error("Building the fixture failed.");
} else {
  const measure = { start: measureStart, http: measureHttp, screen: measureScreen, agent: measureAgent }[stage];
  if (!measure) throw new Error("--stage takes fixture, start, http, screen or agent.");
  const fixture = readFixture();
  // The commit of the product: the ones that only change this folder are left out.
  const git = (root) => spawnSync("git", ["log", "-1", "--format=%H", "--", ".", ":!docs/experiments/readme-facts"], {
    cwd: root,
    encoding: "utf8",
  }).stdout.trim();
  const report = {
    machine: { node: process.version, sqlite: process.versions.sqlite, platform: process.platform, cpus: cpus().length },
    builds: { old: git(oldRoot), new: git(newRoot) },
    tier,
    rows: fixture.rows,
    fixtureBytes: fixture.bytes,
    ...(await measure(fixture)),
  };
  writeFileSync(join(work, `${stage}.json`), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}
