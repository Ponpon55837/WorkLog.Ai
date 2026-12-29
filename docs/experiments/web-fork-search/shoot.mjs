// Pictures of the coexisting rules (#722) and of the page search in the command menu (#582), with made-up data.
// Run: pnpm build && node docs/experiments/web-fork-search/shoot.mjs <folder for the pictures>
// CHROME_PATH names the browser when Playwright's own is not installed. Everything else it writes is in a temporary folder.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout } from "node:timers";
import { chromium } from "@playwright/test";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";

const output = resolve(process.argv[2] ?? "web-fork-search-pictures");
const work = mkdtempSync(join(tmpdir(), "web-fork-search-"));
const database = join(work, "shoot.sqlite");
const SIZES = [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
];
const LOCALES = ["zh-TW", "en-US"];
const PAGES = ["Berths", "Tides", "Ropes", "Lights", "Fuel", "Winter"];

async function freePort() {
  const probe = createServer();
  await new Promise((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

const port = await freePort();
const url = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["tests/e2e/server.mjs"], {
  stdio: "ignore",
  env: {
    ...process.env,
    HOME: work,
    USERPROFILE: work,
    WORK_INTELLIGENCE_CONFIG_DIR: join(work, "config"),
    WORK_INTELLIGENCE_PORT: String(port),
    WORK_INTELLIGENCE_DB: database,
    WORK_INTELLIGENCE_BACKUP: "off",
  },
});

async function call(method, path, body) {
  const response = await globalThis.fetch(`${url}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

async function project(name) {
  const root = mkdtempSync(join(work, "project-"));
  const { id } = await call("POST", "/api/projects", { name, rootPath: root });
  await call("PATCH", `/api/projects/${id}`, { status: "tracked" });
  const finalize = async (title) =>
    (
      await call("POST", "/api/work/finalize", {
        projectRoot: root,
        idempotencyKey: `${id} ${title}`,
        title,
        summary: "Fictional work.",
        changedFiles: [],
        verification: { status: "passed" },
      })
    ).session.id;
  return { id, root, finalize };
}

/** One item and the rules that all replaced it. */
async function fork(name, original, rules) {
  const { id: projectId, root, finalize } = await project(name);
  const record = async (title, body, supersedesId, work) =>
    (
      await call("POST", "/api/knowledge", {
        projectRoot: root,
        idempotencyKey: title,
        kind: "pattern",
        title,
        body,
        sessionId: await finalize(work),
        ...(supersedesId ? { supersedesId } : {}),
      })
    ).knowledge.id;
  const old = await record(...original, undefined, "First harbour rules");
  const ids = [];
  for (const [title, body, source] of rules) ids.push(await record(title, body, old, source));
  return { projectId, old, ids, record };
}

/** Six pages of three sections that all hold the word, one of them citing a voided Session. */
async function pages() {
  const { root, finalize } = await project("Harbour handbook");
  const good = await finalize("Walked the harbour");
  const voided = await finalize("Read an old map");
  const store = new WorkIntelligenceStore(database, { backup: { directory: join(work, "backups") } });
  try {
    for (const name of PAGES) {
      const slug = name.toLowerCase();
      store.requestKnowledgePageUpdate({ projectRoot: root, slug, title: `${name} of the harbour`, question: "What?" });
      const context = store.getKnowledgePageContext({ projectRoot: root, slug });
      const saved = store.saveKnowledgePage({
        projectRoot: root,
        slug,
        idempotencyKey: slug,
        reviewToken: context.reviewToken,
        sections: ["Morning", "Noon", "Night"].map((part) => ({
          heading: `${name}, ${part.toLowerCase()}`,
          content: `Check the lanternfish board before ${part.toLowerCase()} and write down what changed.`,
          sourceSessionIds: [name === "Winter" && part === "Night" ? voided : good],
        })),
      });
      if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
    }
  } finally {
    store.close();
  }
  await call("PATCH", `/api/sessions/${voided}/void`, { voided: true, reason: "Fictional mistake." });
}

async function shoot() {
  const two = await fork(
    "Harbour gate",
    ["Close the gate at six", "The gate closes at six in the evening."],
    [
      ["Close the gate at seven", "In summer the gate closes at seven.\nRing the bell ten minutes before.", "Summer hours"],
      ["Close the gate at sunset", "The gate closes when the sun is down, whatever the month.", "Asked the harbour master"],
    ],
  );
  const three = await fork(
    "Harbour lights",
    ["Show two lights", "Show two lights at the pier."],
    [
      ["Show a red light", "Show one red light at the pier.", "Changed the lamps"],
      ["Show a green light", "Show one green light at the pier.", "Repainted the pier"],
      ["Show no light", "Show no light while the pier is closed.", "Closed the pier"],
    ],
  );
  await pages();
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  mkdirSync(output, { recursive: true });
  let round = 0;
  for (const locale of LOCALES) {
    for (const viewport of SIZES) {
      const context = await browser.newContext({ viewport, locale, deviceScaleFactor: 2, reducedMotion: "reduce" });
      const page = await context.newPage();
      const save = async (name) => {
        await page.waitForLoadState("networkidle").catch(() => undefined);
        await page.screenshot({ path: join(output, `${name}-${viewport.width}-${locale}.png`) });
      };
      // The page keeps what it read, so the rules can change behind it.
      await page.route("**/api/events", () => undefined);
      const screen = page.getByTestId("knowledge-fork");
      const reveal = () => screen.evaluate((element) => element.scrollIntoView({ block: "start" }));
      const readOf = ({ projectId, old }) => `${url}/knowledge/list?project=${projectId}&knowledge=${old}`;

      await page.goto(`${url}/dashboard?attentionProject=${two.projectId}&attentionKind=knowledge`);
      if (viewport.width < 768) await page.getByTestId("attention-box").getByRole("button", { name: /^(看完整說明|Read the details)$/ }).click();
      await screen.waitFor();
      await save("1-two-rules");

      await page.goto(readOf(three));
      await screen.waitFor();
      await reveal();
      await save("2-three-rules");

      const late = await fork(
        `Harbour bell ${(round += 1)}`,
        ["Ring once", "Ring the bell once."],
        [
          ["Ring twice", "Ring the bell twice.", "Counted the bells"],
          ["Do not ring", "Leave the bell alone.", "Mended the bell"],
        ],
      );
      await page.goto(readOf(late));
      await screen.waitFor();
      await late.record("Ring three times", "Ring the bell three times.", late.ids[0], "Counted again");
      await screen.locator(":scope > .ui-button--primary").click();
      await page.getByTestId("knowledge-fork-changed").waitFor();
      await save("3-changed-before-deciding");

      await page.goto(`${url}/knowledge/list?project=${two.projectId}`);
      await page.locator("[data-knowledge-id]").first().waitFor();
      await save("4-knowledge-tab");
      await page.goto(`${url}/knowledge/list?project=${two.projectId}&knowledge=${two.ids[0]}`);
      await page.getByTestId("knowledge-fork-notice").waitFor();
      await save("5-knowledge-reader");

      await page.keyboard.press("Control+k");
      await page.getByRole("dialog").getByRole("combobox").fill("lanternfish");
      await page.getByRole("option", { name: /harbour ›/ }).first().waitFor();
      await save("6-command-menu");
      await page.getByRole("option", { name: /harbour ›/ }).last().scrollIntoViewIfNeeded();
      await save("7-command-menu-end");
      await context.close();
    }
  }
  await browser.close();
}

try {
  for (let tries = 0; ; tries += 1) {
    if (await globalThis.fetch(`${url}/api/health`).then((answer) => answer.ok, () => false)) break;
    if (tries === 300) throw new Error("The server did not start.");
    await new Promise((done) => setTimeout(done, 100));
  }
  await shoot();
  process.stdout.write(`${output}\n`);
} finally {
  server.kill();
  rmSync(work, { recursive: true, force: true });
}
