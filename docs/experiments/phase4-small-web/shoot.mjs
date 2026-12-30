/* global Buffer, document, fetch, setTimeout */
// Pictures and measures of the screens #659 part 9 changed, over a server and a database of its own, all fictional.
// node docs/experiments/phase4-small-web/shoot.mjs <folder that holds apps/web/dist> <out folder> [scene,scene]
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { chromium } from "@playwright/test";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { USAGE_PROJECTS, usageScanFixture } from "../../../tests/e2e/helpers/usage-fixture.ts";

const REPOSITORY = resolve(import.meta.dirname, "../../..");
const [webRoot = REPOSITORY, out = join(tmpdir(), "phase4-small-web"), only] = process.argv.slice(2);
const SIZES = [
  [1440, 900],
  [700, 844],
  [390, 844],
  [375, 667],
];
const LOCALES = ["zh-TW", "en-US"];
const EXECUTABLE = process.env.CHROMIUM_PATH;

const work = mkdtempSync(join(tmpdir(), "small-web-"));
const database = join(work, "worklog.db");

async function freePort() {
  const probe = createServer();
  await new Promise((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

async function serve() {
  const port = await freePort();
  const server = spawn(process.execPath, [join(REPOSITORY, "tests/e2e/server.mjs")], {
    cwd: resolve(webRoot),
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      HOME: work,
      USERPROFILE: work,
      WORK_INTELLIGENCE_CONFIG_DIR: join(work, "config"),
      WORK_INTELLIGENCE_PORT: String(port),
      WORK_INTELLIGENCE_DB: database,
      WORK_INTELLIGENCE_BACKUP: "off",
      WORK_INTELLIGENCE_BACKUP_DIR: join(work, "backups"),
    },
  });
  const url = `http://127.0.0.1:${port}`;
  for (let tries = 0; tries < 300; tries += 1) {
    if (
      await fetch(`${url}/api/health`).then(
        (answer) => answer.ok,
        () => false,
      )
    )
      return { url, server };
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("The server did not start.");
}

function agent(path, task) {
  const store = new WorkIntelligenceStore(path, { backup: { directory: `${path}-backups` } });
  try {
    return task(store);
  } finally {
    store.close();
  }
}

function client(url) {
  const call = async (method, path, body) => {
    const answer = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await answer.text();
    if (!answer.ok) throw new Error(`${method} ${path} ${answer.status} ${text}`);
    return JSON.parse(text);
  };
  let count = 0;
  const project = async (name) => {
    const root = mkdtempSync(join(work, "project-"));
    const { id } = await call("POST", "/api/projects", { name, rootPath: root });
    await call("PATCH", `/api/projects/${id}`, { status: "tracked" });
    const finalize = async (title, extra = {}) =>
      (
        await call("POST", "/api/work/finalize", {
          projectRoot: root,
          idempotencyKey: `work-${(count += 1)}`,
          title,
          summary: "Fictional work.",
          verification: { status: "passed" },
          ...extra,
        })
      ).session.id;
    const rule = async (title, extra = {}) =>
      (
        await call("POST", "/api/knowledge", {
          projectRoot: root,
          idempotencyKey: `rule-${(count += 1)}`,
          kind: "gotcha",
          title,
          body: "Prune in winter.",
          ...extra,
        })
      ).knowledge.id;
    return { id, root, finalize, rule };
  };
  return { call, project };
}

const wrote = (extra) => ({ outcomes: ["Outcome"], scope: [], decisions: [], verification: [], nextSteps: [], ...extra });

async function seed({ call, project }) {
  const orchard = await project("Fictional orchard");
  const hive = await project("Fictional hive");
  const files = ["src/fictional.ts"];
  const source = await orchard.finalize("Where the rule came from", {
    changedFiles: files,
    workSummary: wrote({ nextSteps: ["Prune the last row"] }),
  });
  const doubted = await orchard.rule("Prune before the frost", { sessionId: source, appliesTo: files });
  const session = await orchard.finalize("Pruned the rows", {
    changedFiles: files,
    contradictedKnowledgeIds: [doubted],
    workSummary: wrote({ nextSteps: ["Order new stakes"] }),
  });

  // The same rule replaced here and on another computer, whose export is the file the backup page previews.
  const replaced = await hive.rule("Feed the bees in autumn");
  const other = join(work, "other.db");
  const exported = await call("POST", "/api/export", { projectIds: [hive.id] });
  const bundle = agent(other, (store) => {
    store.importProjectData({ bundle: exported, remap: [] });
    store.updateProject(hive.id, { status: "tracked" });
    const result = store.recordKnowledge({
      projectRoot: hive.root,
      idempotencyKey: "other-rule",
      kind: "gotcha",
      title: "Feed the bees after the first frost",
      body: "Fictional.",
      supersedesId: replaced,
    });
    if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
    return store.exportProjectData({ projectIds: [hive.id] });
  });
  await hive.rule("Feed the bees in September", { supersedesId: replaced });

  // A page citing a Session that names no files: nobody can tell whether later work is about it.
  const built = await hive.finalize("Built the frames", { changedFiles: files });
  agent(database, (store) => {
    const talked = store.finalizeSession({
      projectRoot: hive.root,
      idempotencyKey: "talked",
      title: "Talked it over",
      summary: "Fictional work.",
      completedAt: new Date().toISOString(),
      workSummary: wrote({}),
    });
    if (!("session" in talked)) throw new Error(talked.outcome);
    const ask = {
      projectRoot: hive.root,
      slug: "keeping-bees",
      title: "Keeping bees",
      question: "How are the bees kept?",
    };
    store.requestKnowledgePageUpdate(ask);
    const context = store.getKnowledgePageContext({ projectRoot: hive.root, slug: "keeping-bees" });
    if (context.outcome !== "knowledge_page_context") throw new Error(context.outcome);
    store.saveKnowledgePage({
      projectRoot: hive.root,
      slug: "keeping-bees",
      idempotencyKey: "page",
      reviewToken: context.reviewToken,
      sections: [{ heading: "Hive", content: "Fictional text.", sourceSessionIds: [built, talked.session.id] }],
    });
    store.requestKnowledgePageUpdate(ask);
  });
  const { items } = await call("GET", `/api/attention?projectId=${hive.id}&kind=knowledge_page`);
  const [reminder] = items;
  await call("PATCH", "/api/attention/preferences", {
    projectId: hive.id,
    kind: reminder.kind,
    sourceId: reminder.sourceId,
    sourceRevision: reminder.sourceRevision,
    expectedRevision: reminder.preference.revision,
    action: "hide",
  });
  await hive.finalize("Painted the fence", { changedFiles: ["docs/fence.md"] });

  const day = new Date().toISOString().slice(0, 10);
  const { request } = await call("POST", "/api/reports/synthesis-requests", { period: "week", date: day, projectId: orchard.id });
  await call("GET", `/api/reports/synthesis-requests/${request.id}/context`);
  await call("POST", "/api/reports/summaries", {
    requestId: request.id,
    title: "Fictional week",
    executiveSummary: "Fictional summary.",
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [source],
    generatedByAgent: "fixture",
    promptVersion: "v1",
  });
  return { orchard, hive, session, day, bundle: Buffer.from(JSON.stringify(bundle)) };
}

/** Three notices as the app shows them, the last one long. */
const showToasts = (page) =>
  page.evaluate(() => {
    const app = document.querySelector("#app").__vue_app__;
    const toasts = app.config.globalProperties.$pinia._s.get("toasts");
    for (const text of [
      "Session updated.",
      "Copied to the clipboard.",
      "The request for Fictional orchard was created; the Agent will take it up the next time it connects.",
    ])
      toasts.showToast(text, "success");
  });

/** A wide screen opens the first reminder by itself; a phone shows a card or a row that leads to it. */
async function openReminder(page, part, title, texts) {
  const shown = part.filter({ visible: true }).first();
  if (!(await shown.isVisible())) {
    const card = page.getByText(texts.details, { exact: true });
    await ((await card.count()) > 0 ? card : page.getByText(title)).filter({ visible: true }).first().click();
  }
  await shown.waitFor();
  await shown.scrollIntoViewIfNeeded();
}

const TEXTS = {
  "zh-TW": { more: "更多操作", details: "看完整說明" },
  "en-US": { more: "More actions", details: "Read the details" },
};

const scenes = {
  "1-import": {
    path: () => "/projects/backup",
    async prepare(page, { bundle }) {
      await page
        .locator('input[type="file"]')
        .setInputFiles({ name: "export.json", mimeType: "application/json", buffer: bundle });
      const hints = page.locator(".transfer-preview").first();
      await hints.waitFor();
      await hints.scrollIntoViewIfNeeded();
    },
  },
  "1-hidden": {
    path: ({ hive }) => `/dashboard?attentionView=suppressed&attentionProject=${hive.id}&attentionKind=knowledge_page`,
    prepare: (page, _facts, texts) => openReminder(page, page.getByTestId("attention-facts"), "Keeping bees", texts),
  },
  "3-reports": {
    path: ({ orchard, day }) => `/reports/overview?period=week&date=${day}&project=${orchard.id}&section=overview`,
    prepare: (page) => page.locator(".reports__toolbar").waitFor(),
  },
  "4-doubt": {
    path: ({ orchard }) => `/dashboard?attentionProject=${orchard.id}&attentionKind=knowledge`,
    prepare: (page, _facts, texts) =>
      openReminder(page, page.locator(".attention-reader__reason"), "Prune before the frost", texts),
  },
  "4-status": {
    path: () => "/system-status",
    async before(page) {
      await page.route("**/api/system/status*", async (route) => {
        const answer = await route.fetch();
        const status = await answer.json();
        status.backups = { ...status.backups, available: true, latestAutomatic: undefined };
        await route.fulfill({ response: answer, json: status });
      });
    },
    prepare: (page) => page.locator("h1").first().waitFor(),
  },
  "6-toasts": {
    path: ({ session }) => `/sessions?session=${session}`,
    async prepare(page, _facts, texts) {
      await page.getByRole("button", { name: texts.more, exact: true }).last().click();
      await page.getByRole("menuitem").first().click();
      await page.locator(".ui-dialog").waitFor();
      await showToasts(page);
    },
  },
  "8-usage": {
    path: () => "/usage",
    async before(page) {
      await page.route("**/api/usage/projects", (route) => route.fulfill({ json: USAGE_PROJECTS }));
      await page.route("**/api/usage/scan", (route) => route.fulfill({ json: usageScanFixture() }));
    },
    prepare: (page) => page.getByTestId("usage-summary").scrollIntoViewIfNeeded(),
  },
  "8-export": {
    path: () => "/projects/backup",
    prepare: (page) => page.getByTestId("project-export").scrollIntoViewIfNeeded(),
  },
  "8-next-step": {
    path: ({ session }) => `/sessions?session=${session}`,
    prepare: (page) => page.getByText("Order new stakes").first().scrollIntoViewIfNeeded(),
  },
};

/** Boxes wider than what they may scroll, and controls that a notice lies over. */
const measure = (page) =>
  page.evaluate(() => {
    const wide = [...document.querySelectorAll("html, .workbench__reader, .ui-side-panel, .ui-dialog")]
      .filter((element) => element.scrollWidth > element.clientWidth)
      .map((element) => `${element.className || "page"} ${element.scrollWidth}>${element.clientWidth}`);
    const notices = [...document.querySelectorAll(".ui-toast")].map((element) => element.getBoundingClientRect());
    const front = [...document.querySelectorAll('[aria-modal="true"]')].at(-1);
    const covered = [...(front?.querySelectorAll("button, textarea") ?? [])]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return notices.some(
          (notice) =>
            Math.min(notice.right, box.right) - Math.max(notice.left, box.left) > 1 &&
            Math.min(notice.bottom, box.bottom) - Math.max(notice.top, box.top) > 1,
        );
      })
      .map((element) => element.textContent.trim() || element.tagName);
    return { wide, covered };
  });

const { url, server } = await serve();
const browser = await chromium.launch(EXECUTABLE ? { executablePath: EXECUTABLE } : {});
let failed = 0;
try {
  const facts = await seed(client(url));
  mkdirSync(out, { recursive: true });
  const jobs = Object.entries(scenes)
    .filter(([name]) => !only || only.split(",").includes(name))
    .flatMap(([name, scene]) => SIZES.flatMap((size) => LOCALES.map((locale) => ({ name, scene, size, locale }))));
  const shoot = async ({ name, scene, size: [width, height], locale }) => {
    const label = `${name}-${width}-${locale.slice(0, 2)}`;
    const context = await browser.newContext({
      viewport: { width, height },
      locale,
      reducedMotion: "reduce",
      deviceScaleFactor: 2,
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await scene.before?.(page);
      await page.goto(url + scene.path(facts));
      await page.waitForLoadState("networkidle");
      await scene.prepare(page, facts, TEXTS[locale]);
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(out, `${label}.png`) });
      const { wide, covered } = await measure(page);
      const { violations } = await new AxeBuilder({ page }).analyze();
      console.log(label, JSON.stringify({ wide, covered, axe: violations.map(({ id, nodes }) => `${id}:${nodes.length}`) }));
    } catch (error) {
      failed += 1;
      console.log(label, "FAILED", String(error).split("\n")[0]);
    } finally {
      await context.close();
    }
  };
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) await shoot(job);
    }),
  );
} finally {
  await browser.close();
  server.kill();
  rmSync(work, { recursive: true, force: true });
}
process.exitCode = failed > 0 ? 1 : 0;
