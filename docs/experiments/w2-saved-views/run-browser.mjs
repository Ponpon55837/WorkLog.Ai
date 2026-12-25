/* global document */
// node docs/experiments/w2-saved-views/run-browser.mjs <repository root> <baseline|prototype>
// Drives the built product of that root in Chromium against its own API and a temporary database of fictional work.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, URL, URLSearchParams } from "node:url";
import * as model from "./model.mjs";
import { rangeOf, sessionsOf } from "./truth.mjs";

const root = resolve(process.argv[2] ?? ".");
const prototype = process.argv[3] === "prototype";
const { chromium } = createRequire(import.meta.url)("playwright");
const load = (path) => import(pathToFileURL(join(root, path)).href);
const { WorkIntelligenceStore } = await load("packages/storage/dist/index.js");
const { createApiHandler } = await load("apps/server/dist/server.js");

const directory = mkdtempSync(join(tmpdir(), "saved-views-browser-"));
const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
const world = { projects: [], sessions: [] };
for (const name of ["Orchard", "Harbor", "Quarry"]) {
  const folder = join(directory, name);
  mkdirSync(folder);
  const { id } = store.addProject(name, folder);
  store.updateProject(id, { status: "tracked" });
  world.projects.push({ id, name, folder, status: "tracked" });
}
const [orchard, harbor, quarry] = world.projects;
const days = Array.from({ length: 24 }, (_, index) => `2026-11-${String(index + 7).padStart(2, "0")}`);
for (const day of days)
  for (const [project, agent, word] of [
    [orchard, "codex", "release"],
    [orchard, "claude-code", "graph"],
    [harbor, "codex", "graph"],
    [quarry, "codex", "release"],
  ]) {
    const title = `${project.name} ${agent} ${word} ${day}`;
    const saved = store.finalizeSession(
      {
        projectRoot: project.folder,
        idempotencyKey: title,
        title,
        summary: "Fictional record.",
        completedAt: `${day}T04:00:00.000Z`,
        changedFiles: [],
        workSummary: { outcomes: ["Done."], scope: ["Dates."], decisions: [], verification: [], nextSteps: [] },
      },
      { agentClient: agent },
    );
    assert.equal(saved.outcome, "finalized");
    world.sessions.unshift({ id: title, title, project: project.id, agent, voided: false, day });
  }

const server = createServer(createApiHandler(store, { webDirectory: join(root, "apps/web/dist") }));
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const profile = join(directory, "profile");
const source = readFileSync(new URL("./model.mjs", import.meta.url), "utf8").replace(/^export /gm, "");
/** Runs one of the prototype's storage functions in the page, on its real localStorage. */
const inPage = (page, call) => page.evaluate(`(() => { ${source}\n return ${call}; })()`);

async function openBrowser(now) {
  const context = await chromium.launchPersistentContext(profile, {
    timezoneId: "Asia/Taipei",
    locale: "zh-TW",
    viewport: { width: 1280, height: 900 },
  });
  await context.clock.setFixedTime(new Date(now));
  const page = context.pages()[0];
  page.setDefaultTimeout(5_000);
  page.asked = [];
  page.errors = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/sessions") page.asked.push(url.searchParams);
  });
  page.on("pageerror", (error) => page.errors.push(error.message));
  return { context, page };
}

async function settle(page) {
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(350);
  await page.waitForLoadState("networkidle");
}

async function look(page) {
  await settle(page);
  const url = new URL(page.url());
  const asked = page.asked.at(-1);
  const chips = await page.locator(".ui-filter-chips").allInnerTexts();
  return {
    address: Object.fromEntries([...url.searchParams].filter(([key]) => key !== "project")),
    asked: asked && { from: asked.get("from") ?? "", to: asked.get("to") ?? "", page: asked.get("page") },
    trigger: await page.locator(".ui-date-range__trigger").innerText(),
    chips: chips.join(" ").replace(/\s+/g, " "),
    total: (await page.locator("#sessions-panel-sessions").innerText()).match(/(\d+) Sessions/)?.[1],
  };
}

const go = (page, address) => page.goto(`${origin}/sessions${address ? `?${address}` : ""}`);
const show = (name, value) => console.log(`${name}\n     ${typeof value === "string" ? value : JSON.stringify(value)}`);
let browser = await openBrowser("2026-11-18T10:00:00+08:00");
try {
  let { page } = browser;
  await go(page, `project=${orchard.id}&page=1`);
  await settle(page);
  await page.locator(".ui-date-range__trigger").click();
  await page.getByRole("dialog").getByRole("button", { name: "近 7 天", exact: true }).click();
  let seen = await look(page);
  show("1. 18 Nov, preset clicked", seen);
  assert.deepEqual([seen.address.from, seen.address.to, seen.total], ["2026-11-12", "2026-11-18", "14"]);
  const fixedAddress = new URL(page.url()).search.slice(1);

  await browser.context.clock.setFixedTime(new Date("2026-11-19T10:00:00+08:00"));
  await go(page, fixedAddress);
  seen = await look(page);
  show("2. 19 Nov, same address", seen);
  assert.deepEqual([seen.asked.from, seen.asked.to], ["2026-11-12", "2026-11-18"]);

  await go(page, `project=${orchard.id}&from=today-6&to=today`);
  seen = await look(page);
  show("3. 19 Nov, relative address", { ...seen, alert: await page.locator(".ui-flash").allInnerTexts() });
  assert.equal(seen.total, prototype ? "14" : undefined);

  await go(page, "from=abc");
  seen = await look(page);
  show("4. a day that is no day", { ...seen, alert: await page.locator(".ui-flash").allInnerTexts() });
  assert.equal(seen.total, undefined);
  await page.locator(".ui-date-range__trigger").click();
  await page.waitForTimeout(200);
  show("   its date menu opened", { errors: page.errors, open: await page.getByRole("dialog").count() });

  await go(page, "size=20&page=2");
  await settle(page);
  await page.locator(".ui-date-range__trigger").click();
  await page.getByRole("dialog").getByRole("button", { name: "今天", exact: true }).click();
  seen = await look(page);
  show("5. a filter changed on page 2", seen);
  assert.equal(seen.address.page, undefined);

  store.updateProject(quarry.id, { status: "paused" });
  for (const [name, id] of [
    ["paused", quarry.id],
    ["unknown", "no-such-project"],
  ]) {
    await go(page, `project=${id}`);
    seen = await look(page);
    show(`6. project ${name}`, {
      ...seen,
      empty: (await page.locator(".ui-empty").allInnerTexts()).join(" ").replace(/\s+/g, " "),
    });
    assert.equal(seen.total, "0");
  }
  store.updateProject(quarry.id, { status: "tracked" });

  await go(page, "");
  await settle(page);
  const screens = {
    daily: { mode: "last7", query: { project: orchard.id, agent: "codex", from: "2026-11-12", to: "2026-11-18" } },
    release: { mode: "fixed", query: { q: "graph", project: harbor.id, from: "2026-11-12", to: "2026-11-18" } },
  };
  for (const [name, { mode, query }] of Object.entries(screens))
    assert.equal(
      await inPage(page, `saveView(localStorage, ${JSON.stringify(name)}, addressFor(${JSON.stringify(query)}, "${mode}", "2026-11-18"))`),
      "saved",
    );
  await browser.context.close();
  browser = await openBrowser("2026-12-01T10:00:00+08:00");
  ({ page } = browser);
  await go(page, "");
  await settle(page);
  const views = await inPage(page, "readViews(localStorage)");
  show("7. views after the browser restarted", views.map((view) => view.name + ": " + view.address.replace(/project=[^&]+/, "project=…")).join(" | "));
  assert.deepEqual(views.map((view) => view.name), ["daily", "release"]);

  if (prototype) {
    for (const { name, address } of [...views, ...views]) {
      const { mode, query } = screens[name];
      const target = model.openedQuery({ page: "3", size: "50" }, address);
      await go(page, new URLSearchParams(target).toString());
      seen = await look(page);
      const today = "2026-12-01";
      const range = rangeOf(mode === "last7" ? { kind: "last7" } : { kind: "fixed", ...query }, today);
      const truth = sessionsOf(world, { q: "", project: "", agent: "", voided: "exclude", ...query }, range);
      show(`8. "${name}" opened on 1 Dec`, seen);
      assert.deepEqual([seen.asked.from, seen.asked.to, seen.asked.page], [range.from, range.to, "1"]);
      assert.equal(Number(seen.total), truth.length);
      assert.ok(seen.chips.includes(`${range.from} – ${range.to}`.replaceAll("-", "/")));
      const shown = await inPage(page, `matchingViews(readViews(localStorage), Object.fromEntries(new URLSearchParams(location.search)))`);
      assert.deepEqual(shown, [name]);
    }
    await go(page, `project=${harbor.id}&size=10&page=2&itemProject=${quarry.id}`);
    await settle(page);
    for (const { name, address } of views) {
      page.asked = [];
      const current = Object.fromEntries(new URL(page.url()).searchParams);
      await page.evaluate(
        (query) => document.querySelector("#app").__vue_app__.config.globalProperties.$router.push({ query }),
        model.openedQuery(current, address),
      );
      seen = await look(page);
      const requests = page.asked.map((asked) => `q=${asked.get("q") ?? ""} ${asked.get("from")}..${asked.get("to")} page ${asked.get("page")}`);
      show(`8b. "${name}" switched to without a reload`, { address: seen.address, total: seen.total, requests });
      assert.equal(seen.address.page, undefined);
      assert.deepEqual([seen.asked.page, seen.total], ["1", name === "daily" ? "6" : "7"]);
    }
    await browser.context.close();
    browser = await openBrowser("2026-11-18T10:00:00+08:00");
    ({ page } = browser);
    await page.clock.install({ time: new Date("2026-11-18T23:55:00+08:00") });
    await go(page, `project=${orchard.id}&from=today-6&to=today`);
    await page.waitForTimeout(500);
    await page.clock.runFor("15:00");
    await page.waitForTimeout(500);
    const asked = page.asked.at(-1);
    show("9. left open across midnight", { address: new URL(page.url()).search.replace(/project=[^&]+/, "project=…"), asked: [asked.get("from"), asked.get("to")] });
    assert.deepEqual([asked.get("from"), asked.get("to")], ["2026-11-13", "2026-11-19"]);
    assert.ok(page.url().includes("from=today-6"));
  }

  await inPage(page, `(() => { Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; })()`);
  show("10. a full storage", await inPage(page, `[saveView(localStorage, "third", "q=x"), readViews(localStorage).map((view) => view.name)]`));
  console.log("ok");
} finally {
  await browser.context.close();
  await new Promise((done) => server.close(done));
  store.close();
  rmSync(directory, { recursive: true, force: true });
}
