// Takes the documents' walkthrough animations from synthetic data.
//   pnpm build && node tools/docs-shots/shots.mjs [--out=DIR] [--only=name,…]
// Writes <out>/<locale>/walkthroughs/*.gif and one overview sheet per locale, <out>/overview-<locale>.png;
// docs/images is never written. The fictional user's home (--home) is made and removed by each run.
/* global document */
import console from "node:console";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import ts from "typescript";
import { contentFor } from "./content.mjs";
import { usageScan } from "./usage.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const here = import.meta.dirname;
const repo = resolve(here, "../..");
const out = resolve(option("out", join(tmpdir(), "docs-shots-out")));
const only = option("only", "").split(",").filter(Boolean);
if (out.startsWith(join(repo, "docs"))) throw new Error("The output directory must not be inside docs/.");
// The home of the fictional user. Its path is on screen, so it reads like anyone's and is the same every run.
const home = resolve(option("home", "/home/demo"));
const marker = join(home, ".docs-shots");
// From 1280 pixels the main menu is the column on the left that the user guide describes.
const WINDOW = { width: 1360, height: 860 };
const NOW = "2026-12-18T02:00:00.000Z";
const TIME_ZONE = "Asia/Taipei";
const PORT = Number(option("port", "5989"));
const ORIGIN = `http://127.0.0.1:${PORT}`;

// Without a bold face, titles and numbers are drawn at the regular weight and nothing else would say so.
const boldFace = ["Noto Sans CJK TC:style=Bold", "file"];
if (process.platform === "linux" && !execFileSync("fc-list", boldFace).length)
  throw new Error("Noto Sans CJK TC Bold is not installed (Debian/Ubuntu: apt-get install fonts-noto-cjk).");

// The usage page reads Agent logs under the home directory; the end-to-end fixture answers for them instead.
const usageSource = readFileSync(join(repo, "tests/e2e/helpers/usage-fixture.ts"), "utf8").split("// The unit")[0];
const usage = await import(
  `data:text/javascript,${encodeURIComponent(ts.transpileModule(usageSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText)}`
);

/** Empties the fictional home, and refuses a folder this script did not make. */
function clearHome() {
  if (existsSync(home) && !existsSync(marker)) throw new Error(`${home} exists and was not made by this script.`);
  rmSync(home, { recursive: true, force: true });
}

async function serve(locale) {
  clearHome();
  const data = join(home, ".work-intelligence");
  mkdirSync(data, { recursive: true });
  writeFileSync(marker, "");
  const child = spawn(process.execPath, ["--import", join(here, "fixed-clock.mjs"), join(here, "server.mjs")], {
    env: {
      PATH: process.env.PATH,
      TZ: TIME_ZONE,
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: join(home, ".codex"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      WORK_INTELLIGENCE_CONFIG_DIR: data,
      WORK_INTELLIGENCE_DB: join(data, "work.sqlite"),
      WORK_INTELLIGENCE_PORT: String(PORT),
      WORK_INTELLIGENCE_BACKUP_DIR: join(data, "backups"),
      DOCS_SHOTS_DIR: home,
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
async function highlight(page, locator, block = "nearest") {
  await locator.evaluate((element, to) => element.scrollIntoView({ block: to, inline: "nearest" }), block);
  await settle(page);
  // The whole row or control the text belongs to: an outline round the first line alone crosses out the second.
  const box = await locator.evaluate((element) =>
    (element.closest(".ui-box-row, .today-row") ?? element.closest("a, button") ?? element)
      .getBoundingClientRect()
      .toJSON(),
  );
  if (!box.width) throw new Error(`Nothing to highlight on ${page.url()}`);
  await page.evaluate(({ x, y, width, height }) => {
    const mark = document.createElement("div");
    mark.id = "docs-shots-mark";
    mark.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:3px solid #f5b301;border-radius:8px;box-shadow:0 0 0 4px rgb(245 179 1 / 35%);left:${x - 5}px;top:${y - 5}px;width:${width + 10}px;height:${height + 10}px`;
    document.body.append(mark);
  }, box);
}

// Each step is one frame: go there, then outline the thing to use next.
const walkthroughs = (t, say) => {
  const tab = (page, name) => page.getByRole("tab", { name }).first();
  const link = (page, value) => page.getByText(value, { exact: false }).filter({ visible: true }).first();
  const button = (page, key) =>
    page
      .getByRole("button", { name: say(key) })
      .filter({ visible: true })
      .first();
  const frame = async (page, shoot, locator, block) => {
    if (locator) await highlight(page, locator, block);
    await shoot();
    await page.evaluate(() => document.getElementById("docs-shots-mark")?.remove());
  };
  const click = (target) => ({ target, act: (locator) => locator.click() });
  const type = (target, value) => ({ target, act: (locator) => locator.fill(value) });
  const look = (target) => ({ target, block: "center", act: () => {} });
  const route =
    (path, ...steps) =>
    async (page, shoot) => {
      await open(page, path);
      for (const { target, block, act } of steps) {
        const locator = target(page);
        await frame(page, shoot, locator, block);
        await act(locator);
        await settle(page);
      }
      await frame(page, shoot);
    };
  return {
    // Centred: the row is the last of a list, which would otherwise cut its second line.
    // The catalog text holds a count, so only the words around it are matched.
    overview: route("/dashboard", {
      ...click((page) =>
        page.getByText(new RegExp(say("attention.outstanding.more").replaceAll("{count}", "\\d+"))).first(),
      ),
      block: "center",
    }),
    history: route(
      "/sessions",
      click((page) => button(page, "sessions.moreFilters")),
      type((page) => page.getByRole("searchbox", { name: say("sessions.searchWorkHistory") }), t.query),
      click((page) => page.getByTestId("session-row").filter({ hasText: t.searched }).first()),
    ),
    "open-items": route(
      "/sessions/outstanding",
      click((page) => link(page, t.openItem)),
      click((page) => button(page, "outstanding.markDoneAction")),
    ),
    reports: route(
      "/reports",
      look((page) => page.getByRole("heading", { name: t.report.works.at(-1).title })),
      click((page) => button(page, "common.export")),
    ),
    knowledge: route(
      "/knowledge/list",
      click((page) => tab(page, say("common.knowledgePages"))),
      click((page) => link(page, t.pages[0].title)),
      click((page) => link(page, t.pageSource)),
    ),
    graph: route(
      "/graph",
      click((page) => page.getByText(say("threads.hotspotsTab"), { exact: true }).first()),
    ),
    projects: route(
      "/projects",
      click((page) => link(page, say("projects.dataBackup"))),
    ),
    usage: route(
      "/usage",
      click((page) => page.getByText(say("usage.range30d"), { exact: true }).first()),
      click((page) => button(page, "usage.scan")),
    ),
    "system-status": route(
      "/system-status",
      click((page) => link(page, say("systemStatus.agentConnections"))),
    ),
  };
};

const LOCALES = ["zh-TW", "en-US"];
const framesRoot = join(out, ".frames");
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
for (const locale of LOCALES) {
  const t = contentFor(locale);
  const catalog = JSON.parse(readFileSync(join(repo, `apps/web/src/i18n/locales/${locale}.json`), "utf8"));
  const say = (key) => key.split(".").reduce((node, part) => node[part], catalog);
  const server = await serve(locale);
  // An interrupted run must not leave the fixture server holding the port.
  running = server;

  const capture = async (name, task) => {
    const context = await browser.newContext({
      viewport: WINDOW,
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
    await page.route("**/api/usage/scan", (r) =>
      r.fulfill({ json: usageScan(usage.usageScanFixture(new Date(NOW)), r.request().postDataJSON().range) }),
    );
    try {
      await task(page);
    } catch (error) {
      failures.push(`${locale}/${name}: ${error.message.split("\n")[0]}`);
    } finally {
      await context.close();
    }
  };

  for (const [name, play] of Object.entries(walkthroughs(t, say))) {
    if (only.length && !only.includes(name)) continue;
    const folder = join(framesRoot, locale, name);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    let count = 0;
    await capture(name, async (page) => {
      await play(page, () =>
        page.screenshot({
          path: join(folder, `${String((count += 1)).padStart(2, "0")}.png`),
          animations: "disabled",
          caret: "hide",
        }),
      );
    });
  }
  server.kill();
  await new Promise((done) => server.on("exit", done));
}
await browser.close();
clearHome();
// Encoded once both languages are drawn: the two share one palette per animation.
execFileSync("python3", [join(here, "encode.py"), framesRoot, out, ...LOCALES], { stdio: "inherit" });
console.log(`output: ${out}`);
if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
}
