// Takes the documents' screenshots and walkthrough animations from synthetic data.
//   pnpm build && node tools/docs-shots/shots.mjs [--out=DIR] [--only=name,…]
// Writes <out>/<locale>/*.png and <out>/<locale>/walkthroughs/*.gif; docs/images is never written.
/* global document */
import console from "node:console";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import ts from "typescript";
import { CONTENT } from "./content.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const here = import.meta.dirname;
const repo = resolve(here, "../..");
const out = resolve(option("out", join(tmpdir(), "docs-shots-out")));
const only = option("only", "").split(",").filter(Boolean);
if (out.startsWith(join(repo, "docs"))) throw new Error("The output directory must not be inside docs/.");
// Fixed, because the project folders and the database path are shown on screen.
const work = join(tmpdir(), "docs-shots-work");
const NOW = "2026-12-18T02:00:00.000Z";
const TIME_ZONE = "Asia/Taipei";
const PORT = Number(option("port", "5989"));
const ORIGIN = `http://127.0.0.1:${PORT}`;

// The usage page reads Agent logs under the home directory; the end-to-end fixture answers for them instead.
const usageSource = readFileSync(join(repo, "tests/e2e/helpers/usage-fixture.ts"), "utf8").split("// The unit")[0];
const usage = await import(
  `data:text/javascript,${encodeURIComponent(ts.transpileModule(usageSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText)}`
);

async function serve(locale) {
  rmSync(work, { recursive: true, force: true });
  const home = join(work, "home");
  mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, ["--import", join(here, "fixed-clock.mjs"), join(here, "server.mjs")], {
    env: {
      PATH: process.env.PATH,
      TZ: TIME_ZONE,
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: join(home, ".codex"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence"),
      WORK_INTELLIGENCE_DB: join(work, "demo.sqlite"),
      WORK_INTELLIGENCE_PORT: String(PORT),
      WORK_INTELLIGENCE_BACKUP: "off",
      WORK_INTELLIGENCE_BACKUP_DIR: join(work, "backups"),
      DOCS_SHOTS_DIR: work,
      DOCS_SHOTS_LOCALE: locale,
      DOCS_SHOTS_NOW: NOW,
      DOCS_SHOTS_PORT: String(PORT),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((done, fail) => {
    child.stdout.on("data", (chunk) => String(chunk).includes("READY") && done());
    child.on("exit", (code) => fail(new Error(`fixture server exited with ${code}`)));
  });
  return child;
}

/** Waits until nothing is loading and two screenshots in a row are the same. */
async function settle(page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  let last = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await delay(250);
    const shot = await page.screenshot({ animations: "disabled", caret: "hide" });
    if (last && shot.equals(last)) return;
    last = shot;
  }
  throw new Error(`The page never stopped changing: ${page.url()}`);
}

async function open(page, path) {
  await page.goto(`${ORIGIN}${path}`);
  await settle(page);
}

/** Outlines what the reader of the animation should look at, without moving anything. */
async function highlight(page, locator) {
  await locator.evaluate((element) => element.scrollIntoView({ block: "center", inline: "nearest" }));
  await settle(page);
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Nothing to highlight on ${page.url()}`);
  await page.evaluate(({ x, y, width, height }) => {
    const mark = document.createElement("div");
    mark.id = "docs-shots-mark";
    mark.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;border:3px solid #f5b301;border-radius:8px;box-shadow:0 0 0 4px rgb(245 179 1 / 35%);left:${x - 5}px;top:${y - 5}px;width:${width + 4}px;height:${height + 4}px`;
    document.body.append(mark);
  }, box);
}

const stills = (t) => ({
  overview: (page) => open(page, "/dashboard"),
  "work-history": (page) => open(page, "/sessions"),
  "session-detail": async (page) => {
    await open(page, "/sessions");
    await page.getByTestId("session-row").filter({ hasText: t.sessions[1][0] }).first().click();
    await settle(page);
  },
  "work-reports": (page) => open(page, "/reports"),
  "work-knowledge": (page) => open(page, "/knowledge/list"),
  "work-graph": (page) => open(page, "/graph"),
  projects: (page) => open(page, "/projects"),
  "system-status": (page) => open(page, "/system-status"),
});

// Each step is one frame: go there, then outline the thing to press next.
const walkthroughs = (t, say) => {
  const tab = (page, key) => page.getByRole("tab", { name: say(key) }).first();
  const link = (page, value) => page.getByText(value, { exact: false }).filter({ visible: true }).first();
  const press = async (page, locator) => {
    await locator.click();
    await settle(page);
  };
  const frame = async (page, shoot, locator) => {
    if (locator) await highlight(page, locator);
    await shoot();
    await page.evaluate(() => document.getElementById("docs-shots-mark")?.remove());
  };
  const route =
    (path, ...targets) =>
    async (page, shoot) => {
      await open(page, path);
      for (const [index, target] of targets.entries()) {
        const locator = target(page);
        await frame(page, shoot, locator);
        await press(page, locator);
        if (index === targets.length - 1) await frame(page, shoot);
      }
    };
  return {
    // The catalog text holds a count, so only the words around it are matched.
    overview: route("/dashboard", (page) =>
      page.getByText(new RegExp(say("attention.outstanding.more").replaceAll("{count}", "\\d+"))).first(),
    ),
    history: route("/sessions", (page) => link(page, t.sessions[1][0])),
    "open-items": route(
      "/sessions/outstanding",
      (page) => link(page, t.nextSteps[0]),
      (page) => page.getByRole("button", { name: say("outstanding.markDoneAction") }).first(),
    ),
    reports: route("/reports", (page) => page.getByRole("button", { name: say("common.export") }).first()),
    knowledge: route(
      "/knowledge/list",
      (page) => tab(page, "common.knowledgePages"),
      (page) => link(page, t.sessions[2][0]),
    ),
    graph: route("/graph", (page) => page.getByText(say("threads.hotspotsTab"), { exact: true }).first()),
    projects: route("/projects", (page) => link(page, say("projects.dataBackup"))),
    usage: route(
      "/usage",
      (page) => page.getByText(say("usage.range30d"), { exact: true }).first(),
      (page) =>
        page
          .getByRole("button", { name: say("usage.scan") })
          .filter({ visible: true })
          .first(),
    ),
    "system-status": route("/system-status", (page) => link(page, say("systemStatus.agentConnections"))),
  };
};

// No output may be larger than the committed image of the same name.
const committed = (locale, ...rest) => join(repo, "docs/images", locale, ...rest);
const failures = [];
let running;
process.on("exit", () => running?.kill());
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));
// A preinstalled browser whose build differs from the package's is named here.
const executablePath = process.env.DOCS_SHOTS_CHROMIUM ?? "/opt/pw-browsers/chromium";
const browser = await chromium.launch({
  ...(existsSync(executablePath) ? { executablePath } : {}),
  // One raster thread and whole-tile repaints: without them a glyph's edge can differ between two runs.
  args: [
    "--font-render-hinting=none",
    "--disable-lcd-antialiasing",
    "--force-color-profile=srgb",
    "--disable-gpu",
    "--disable-partial-raster",
    "--disable-skia-runtime-opts",
    "--num-raster-threads=1",
  ],
});
for (const locale of ["zh-TW", "en-US"]) {
  const t = CONTENT[locale];
  const catalog = JSON.parse(readFileSync(join(repo, `apps/web/src/i18n/locales/${locale}.json`), "utf8"));
  const say = (key) => key.split(".").reduce((node, part) => node[part], catalog);
  const server = await serve(locale);
  // An interrupted run must not leave the fixture server holding the port.
  running = server;
  const target = join(out, locale);
  const frames = join(out, ".frames", locale);
  mkdirSync(join(target, "walkthroughs"), { recursive: true });

  const capture = async (name, size, task) => {
    const context = await browser.newContext({
      viewport: size,
      deviceScaleFactor: 1,
      locale,
      timezoneId: TIME_ZONE,
      colorScheme: "dark",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    await page.clock.setFixedTime(new Date(NOW));
    await page.route("**/api/usage/projects", (r) => r.fulfill({ json: usage.USAGE_PROJECTS }));
    await page.route("**/api/usage/scan", (r) => r.fulfill({ json: usage.usageScanFixture(new Date(NOW)) }));
    try {
      await task(page);
    } catch (error) {
      failures.push(`${locale}/${name}: ${error.message.split("\n")[0]}`);
    } finally {
      await context.close();
    }
  };

  for (const [name, show] of Object.entries(stills(t))) {
    if (only.length && !only.includes(name)) continue;
    await capture(name, { width: 1440, height: 900 }, async (page) => {
      await show(page);
      await page.screenshot({
        path: join(target, `${name}.png`),
        animations: "disabled",
        caret: "hide",
        fullPage: true,
      });
    });
  }
  for (const [name, play] of Object.entries(walkthroughs(t, say))) {
    if (only.length && !only.includes(name)) continue;
    const folder = join(frames, name);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    let count = 0;
    await capture(name, { width: 1088, height: 768 }, async (page) => {
      await play(page, () =>
        page.screenshot({
          path: join(folder, `${String((count += 1)).padStart(2, "0")}.png`),
          animations: "disabled",
          caret: "hide",
        }),
      );
      const gif = join(target, "walkthroughs", `${name}.gif`);
      execFileSync("python3", [join(here, "encode.py"), "gif", folder, gif, committed(locale, "walkthroughs")]);
    });
  }
  execFileSync("python3", [join(here, "encode.py"), "png", target, committed(locale)]);
  server.kill();
  await new Promise((done) => server.on("exit", done));
}
await browser.close();
console.log(`output: ${out}`);
if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
}
