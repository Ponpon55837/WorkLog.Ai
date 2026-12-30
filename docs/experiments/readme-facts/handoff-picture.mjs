/*
 * The README's pictures: the record that the second run of `handoff.mjs` saved, shown in the Dashboard. Chinese uses
 * `handoff.json`, English `handoff.en.json`. The save goes in as that file holds it, dated as it was, into a new
 * database; only the project folder and the hidden model name differ. `node handoff-picture.mjs [--build=<built
 * checkout>]` writes, per language, the whole record to `handoff-record.<locale>.png` beside this file and a short one
 * to `docs/images/<locale>/handoff-record.png`, where a dashed line names what was left out. `--build` shows another
 * version's screens.
 */
import { spawn } from "node:child_process";
import console from "node:console";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { chromium } from "@playwright/test";

const option = (name) => process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const repository = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const build = resolve(option("build") ?? repository);
const work = mkdtempSync(join(tmpdir(), "handoff-picture-"));

async function serve(home) {
  const probe = createServer();
  await new Promise((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    WORK_INTELLIGENCE_CONFIG_DIR: join(home, "config"),
    WORK_INTELLIGENCE_DB: join(home, "data.sqlite"),
    WORK_INTELLIGENCE_BACKUP_DIR: join(home, "backups"),
    WORK_INTELLIGENCE_PORT: String(port),
  };
  const server = spawn(process.execPath, [join(build, "scripts", "start.mjs")], { env, stdio: ["ignore", "ignore", "inherit"] });
  const origin = `http://127.0.0.1:${port}`;
  while (!(await globalThis.fetch(`${origin}/api/health`).then((answer) => answer.ok, () => false))) await sleep(50);
  return { origin, server };
}

const LOCALES = [
  { locale: "zh-TW", file: "handoff.json", summary: "摘要", omitted: (names) => `…略：${names.join("、")}` },
  { locale: "en-US", file: "handoff.en.json", summary: "Summary", omitted: (names) => `… omitted: ${names.join(", ")}` },
];

/** What the second run saved, and when. */
function saved(file) {
  const { runs } = JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const call = runs[1].saved.calls.find(({ input }) => input.operation === "work_finalize_session");
  const { startedAt, completedAt } = JSON.parse(call.result).session;
  return { ...call.input.arguments, agentModel: undefined, startedAt, completedAt };
}

async function seed(origin, home, save) {
  const send = async (method, path, body) => {
    const answer = await globalThis.fetch(origin + path, {
      method,
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!answer.ok) throw new Error(`${method} ${path}: ${answer.status} ${await answer.text()}`);
    return answer.json();
  };
  const projectRoot = join(home, "report-demo");
  mkdirSync(projectRoot, { recursive: true });
  const { id } = await send("POST", "/api/projects", { name: "report-demo", rootPath: projectRoot });
  await send("PATCH", `/api/projects/${id}`, { status: "tracked" });
  const { session } = await send("POST", "/api/work/finalize", { ...save, projectRoot });
  return session.id;
}

/** Leaves out the parts that do not bear on the question, says so where they were, and closes the gaps between parts. */
async function shorten(page, lead, words) {
  await lead.evaluate((element) => element.remove());
  await page.getByTestId("session-work-summary").evaluate((record, [firstOmitted, secondOmitted]) => {
    const line = (text) => {
      const mark = record.ownerDocument.createElement("p");
      mark.textContent = text;
      mark.style.cssText = "margin:8px 0;border-block:1px dashed currentColor;text-align:center;font-size:14px";
      return mark;
    };
    const [outcomes, scope, decisions, verification, next] = record.querySelectorAll(":scope > section");
    const checked = [...verification.children].slice(1, -1);
    outcomes.before(line(firstOmitted));
    checked[0].before(line(secondOmitted));
    for (const part of [outcomes, scope, ...checked]) part.remove();
    for (const part of [decisions, verification, next]) part.style.marginTop = "12px";
    verification.lastElementChild.style.marginTop = "0";
  }, words);
}

async function picture({ locale, file, summary, omitted }) {
  const home = join(work, locale);
  mkdirSync(home);
  const { origin, server } = await serve(home);
  const browser = await chromium.launch({ executablePath: process.env.WI_CHROMIUM });
  try {
    const save = saved(file);
    const session = await seed(origin, home, save);
    const page = await browser.newPage({ locale, timezoneId: "UTC", deviceScaleFactor: 2, viewport: { width: 830, height: 1700 } });
    await page.goto(`${origin}/sessions?session=${session}`, { waitUntil: "networkidle" });
    await page.keyboard.press("f");
    await sleep(600);
    const record = page.getByTestId("session-work-summary");
    // From the title down to the end of the record; the parts after it say nothing about this case.
    const shoot = async (path) => {
      const title = await page.locator("h2", { hasText: save.title }).last().boundingBox();
      const { y, height } = await record.boundingBox();
      const top = Math.round(title.y) - 16;
      await page.screenshot({ path, clip: { x: 55, y: top, width: 720, height: Math.round(y + height) + 16 - top } });
      console.log(path);
    };
    await shoot(fileURLToPath(new URL(`handoff-record.${locale}.png`, import.meta.url)));
    const [outcomes, scope] = await record.locator("h3").allInnerTexts();
    const checked = await record.locator("h4").first().innerText();
    await shorten(page, page.getByText(save.summary, { exact: true }).last(), [omitted([summary, outcomes, scope]), omitted([checked])]);
    await shoot(join(repository, "docs", "images", locale, "handoff-record.png"));
  } finally {
    await browser.close();
    server.kill("SIGTERM");
    await new Promise((done) => server.once("exit", done));
  }
}

try {
  for (const language of LOCALES) await picture(language);
} finally {
  rmSync(work, { recursive: true, force: true });
}
