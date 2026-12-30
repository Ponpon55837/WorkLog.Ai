/* global localStorage */
// `node shots.mjs <built tree> <out folder> <scratch folder>`: the prototype on the built page, over a database of invented work. What a
// decision's follow-up would answer is laid over the product's own answers here, since no field stores it yet.
import process from "node:process";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { DECISIONS, LEGACY, SESSIONS, UNMARKED } from "./synthetic.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const [tree, out, scratch] = process.argv.slice(2).map((path) => resolve(path));
const PORT = 5991;
const PAGE = `http://127.0.0.1:${PORT}`;
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
const PASSED = { zh: "npm test 通過", en: "npm test passed" };
const LANGUAGES = { zh: "zh-TW", en: "en-US" };

const { WorkIntelligenceStore } = await import(pathToFileURL(join(tree, "packages/storage/dist/index.js")));
rmSync(scratch, { recursive: true, force: true });
for (const folder of [out, scratch, join(scratch, "cedar-shop"), join(scratch, "backups")])
  mkdirSync(folder, { recursive: true });

function seed(language, database) {
  const store = new WorkIntelligenceStore(database);
  const root = join(scratch, "cedar-shop");
  const project = store.addProject("Cedar Shop", root);
  store.updateProject(project.id, { status: "tracked" });
  const itemId = store.databaseHandle.prepare("SELECT id FROM outstanding_items WHERE text = ?");
  const ids = SESSIONS.map(({ key, at, title, decisions = [], nextSteps = [], closes = [], summary }) => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: title[language],
      summary: summary[language],
      startedAt: at,
      completedAt: at,
      workSummary: {
        outcomes: [summary[language]],
        scope: [],
        decisions: decisions.map(({ text, origin = "user_requested" }) => ({ text: text[language], origin })),
        verification: [],
        nextSteps: nextSteps.map((step) => step[language]),
      },
      verification: { status: "passed", summary: PASSED[language], gaps: [] },
      resolvedOutstandingItemIds: closes.map((step) => itemId.get(step[language]).id),
    });
    return [key, saved.session?.id ?? saved.sessionId];
  });
  store.close();
  return Object.fromEntries(ids);
}

/** The follow-up of a decision as the read would give it. */
function followUpOf({ followUp }, ids, language) {
  const { basis, parts = [], ...rest } = followUp;
  const title = SESSIONS.find(({ key }) => key === basis)?.title[language];
  return {
    ...rest,
    parts: parts.map(({ text, status }) => ({ text: text[language], status })),
    ...(basis ? { basis: { sessionId: ids[basis], title } } : {}),
  };
}

function decisionList(ids, language, legacy) {
  const listed = [...DECISIONS, ...UNMARKED, ...(legacy ? LEGACY : [])].map((decision, at) => {
    const session = SESSIONS.find(({ key }) => key === decision.session);
    return {
      id: `d${at}`,
      sessionId: ids[session.key],
      projectId: "p",
      projectName: "Cedar Shop",
      position: 0,
      text: decision.text[language],
      origin: decision.origin ?? "user_requested",
      reviewStatus: "confirmed",
      sessionTitle: session.title[language],
      sessionCompletedAt: decision.at ?? session.at,
      ...(decision.followUp ? { followUp: followUpOf(decision, ids, language) } : {}),
    };
  });
  const counts = Object.fromEntries(
    ["open", "unknown", "done", "not_needed", "rule"].map((state) => [
      state,
      listed.filter(({ followUp }) => followUp?.state === state).length,
    ]),
  );
  counts.said = listed.filter(({ followUp }) => followUp?.state === "done" && !followUp.basis).length;
  counts.unmarked = UNMARKED.length;
  if (legacy) Object.assign(counts, { unknown: 312, unmarked: 37 });
  return { outcome: "session_decisions", items: listed, pendingCount: 0, counts };
}

async function answer(page, { ids, language, legacy, attention }) {
  const list = decisionList(ids, language, legacy);
  await page.route("**/api/session-decisions?*", (route) => route.fulfill({ json: list }));
  await page.route("**/api/sessions/*", async (route) => {
    const response = await route.fetch();
    const detail = await response.json();
    for (const decision of detail.sessionDecisions ?? detail.decisions ?? [])
      decision.followUp = list.items.find(({ text }) => text === decision.text)?.followUp;
    await route.fulfill({ response, json: detail });
  });
  if (attention)
    await page.route("**/api/attention*", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), decisionCounts: list.counts } });
    });
}

const LIST = "/sessions/outstanding?show=decisions";
const PHONE = ["phone"];
const VIEWS = [
  { name: "1-list-open", path: () => LIST, ready: "user-decision" },
  { name: "1-list-open-read", path: () => LIST, ready: "user-decision", opens: 0, sizes: PHONE },
  { name: "2-work-detail", path: (ids) => `/sessions?session=${ids.web}`, ready: "decision-follow-up" },
  { name: "3-attention", path: () => "/", ready: "attention-decisions", attention: true },
  { name: "4-list-old-data", path: () => LIST, ready: "user-decision", legacy: true, state: "unknown" },
  { name: "4-list-old-data-read", path: () => LIST, ready: "user-decision", state: "unknown", opens: 0, sizes: PHONE },
  { name: "5-done-by-later-work", path: () => LIST, ready: "user-decision", state: "done" },
  {
    name: "5-done-by-later-work-read",
    path: () => LIST,
    ready: "user-decision",
    state: "done",
    opens: 0,
    sizes: PHONE,
  },
  { name: "5-done-only-said", path: () => LIST, ready: "user-decision", state: "done", opens: 1 },
  { name: "6-state-menu", path: () => LIST, ready: "user-decision", legacy: true, menu: true },
];

async function arrange(page, { name, ready, state, opens, attention, menu }) {
  const stateSelect = page.locator(".user-decisions__filters select").nth(1);
  if (state) await stateSelect.selectOption(state, { force: true });
  if (name.startsWith("2")) await page.getByTestId("decision-follow-up").first().scrollIntoViewIfNeeded();
  if (opens !== undefined) await page.getByTestId(ready).nth(opens).getByRole("button").first().click();
  if (attention) await page.getByTestId(ready).scrollIntoViewIfNeeded();
  if (menu) await stateSelect.click();
}

async function shoot(browser, { view, ids, language, size }) {
  const page = await browser.newPage({ viewport: SIZES[size], locale: LANGUAGES[language], deviceScaleFactor: 2 });
  await answer(page, { ids, language, ...view });
  await page.addInitScript((locale) => localStorage.setItem("work-intelligence:locale", locale), LANGUAGES[language]);
  await page.goto(PAGE + view.path(ids));
  await page.getByTestId(view.ready).first().waitFor({ timeout: 15_000 });
  await arrange(page, view);
  await wait(400);
  await page.screenshot({ path: join(out, `${view.name}-${size}-${language}.png`) });
  await page.close();
}

const browser = await chromium.launch();
for (const language of Object.keys(LANGUAGES)) {
  const database = join(scratch, `${language}.sqlite`);
  const ids = seed(language, database);
  const server = spawn(process.execPath, ["tests/e2e/server.mjs"], {
    cwd: tree,
    env: {
      ...process.env,
      WORK_INTELLIGENCE_DB: database,
      WORK_INTELLIGENCE_PORT: String(PORT),
      WORK_INTELLIGENCE_BACKUP_DIR: join(scratch, "backups"),
    },
    stdio: "inherit",
  });
  const closed = new Promise((done) => server.on("close", done));
  await wait(2500);
  try {
    await Promise.all(
      VIEWS.flatMap((view) =>
        (view.sizes ?? Object.keys(SIZES)).map((size) => shoot(browser, { view, ids, language, size })),
      ),
    );
  } finally {
    server.kill();
    await closed;
  }
}
await browser.close();
