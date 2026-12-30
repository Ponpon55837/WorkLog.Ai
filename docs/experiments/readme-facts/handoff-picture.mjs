/*
 * The README's picture: the record that the second run of `handoff.mjs` saved, shown in the Dashboard.
 * The save goes in as `handoff.json` holds it, dated as it was, into a new database; only the project folder and the
 * hidden model name differ. `node handoff-picture.mjs [--build=<built checkout>] [--out=<directory>]` writes one picture
 * per language to `docs/images/<locale>/handoff-record.png`; `--build` shows another version's screens.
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
const out = resolve(option("out") ?? join(repository, "docs", "images"));
const work = mkdtempSync(join(tmpdir(), "handoff-picture-"));

async function serve() {
  const probe = createServer();
  await new Promise((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  const env = {
    PATH: process.env.PATH,
    HOME: work,
    USERPROFILE: work,
    WORK_INTELLIGENCE_CONFIG_DIR: join(work, "config"),
    WORK_INTELLIGENCE_DB: join(work, "data.sqlite"),
    WORK_INTELLIGENCE_BACKUP_DIR: join(work, "backups"),
    WORK_INTELLIGENCE_PORT: String(port),
  };
  const server = spawn(process.execPath, [join(build, "scripts", "start.mjs")], { env, stdio: ["ignore", "ignore", "inherit"] });
  const origin = `http://127.0.0.1:${port}`;
  while (!(await globalThis.fetch(`${origin}/api/health`).then((answer) => answer.ok, () => false))) await sleep(50);
  return { origin, server };
}

/** What the second run saved, and when. */
function saved() {
  const { runs } = JSON.parse(readFileSync(new URL("handoff.json", import.meta.url), "utf8"));
  const call = Object.values(runs[1])
    .flatMap((conversation) => conversation?.calls ?? [])
    .find(({ input }) => input.operation === "work_finalize_session");
  const { startedAt, completedAt } = JSON.parse(call.result).session;
  return { ...call.input.arguments, agentModel: undefined, startedAt, completedAt };
}

async function seed(origin) {
  const send = async (method, path, body) => {
    const answer = await globalThis.fetch(origin + path, {
      method,
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!answer.ok) throw new Error(`${method} ${path}: ${answer.status} ${await answer.text()}`);
    return answer.json();
  };
  const projectRoot = join(work, "report-demo");
  mkdirSync(projectRoot);
  const { id } = await send("POST", "/api/projects", { name: "report-demo", rootPath: projectRoot });
  await send("PATCH", `/api/projects/${id}`, { status: "tracked" });
  const { session } = await send("POST", "/api/work/finalize", { ...saved(), projectRoot });
  return session.id;
}

const { origin, server } = await serve();
const browser = await chromium.launch({ executablePath: process.env.WI_CHROMIUM });
try {
  const session = await seed(origin);
  for (const locale of ["zh-TW", "en-US"]) {
    const page = await browser.newPage({ locale, colorScheme: "light", timezoneId: "UTC", deviceScaleFactor: 2, viewport: { width: 830, height: 1700 } });
    await page.goto(`${origin}/sessions?session=${session}`, { waitUntil: "networkidle" });
    mkdirSync(join(out, locale), { recursive: true });
    await page.keyboard.press("f");
    await sleep(600);
    const record = await page.getByTestId("session-work-summary").boundingBox();
    // From the title down to the end of the record; the parts after it say nothing about this case.
    const top = Math.round(record.y) - 165;
    const clip = { x: 55, y: top, width: 720, height: Math.round(record.y + record.height) + 16 - top };
    await page.screenshot({ path: join(out, locale, "handoff-record.png"), clip });
    console.log(join(out, locale, "handoff-record.png"));
  }
} finally {
  await browser.close();
  server.kill("SIGTERM");
  await new Promise((done) => server.once("exit", done));
  rmSync(work, { recursive: true, force: true });
}
