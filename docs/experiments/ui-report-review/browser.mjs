/* global fetch, location, setTimeout, URL, URLSearchParams */
// The two screens in a real browser, on a patched build. Synthetic data in a temporary database.
// Usage: node browser.mjs --build=<patched repository root with dist> [--shots=<directory>]
import console from "node:console";
import process from "node:process";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const option = (name) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const build = resolve(option("build") ?? "../../..");
const shots = option("shots");
const { WorkIntelligenceStore } = await import(pathToFileURL(join(build, "packages/storage/dist/index.js")).href);
const root = mkdtempSync(join(tmpdir(), "wi-browser-"));
const database = join(root, "db.sqlite");
const results = [];
const expect = (name, actual, wanted) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  results.push(ok);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(actual)}${ok ? "" : `, wanted ${JSON.stringify(wanted)}`}`);
};
const store = new WorkIntelligenceStore(database);
const project = (name) => {
  const path = join(root, name);
  mkdirSync(path);
  const { id } = store.addProject(name, path);
  store.updateProject(id, { status: "tracked" });
  return { id, path };
};
const work = project("fictional-work");
const paused = project("fictional-paused");
const now = Date.now();
const session = (key, verification, { at = now, where = work } = {}) => {
  const saved = store.finalizeSession({
    projectRoot: where.path,
    idempotencyKey: key,
    title: `Fictional ${key}`,
    summary: "Synthetic work.",
    completedAt: new Date(at).toISOString(),
    verification,
  });
  if (saved.outcome !== "finalized") throw new Error(JSON.stringify(saved));
  return saved.session.id;
};
const gap = { status: "passed", gaps: ["Fictional device not tried"] };
const partial = Array.from({ length: 23 }, (_, i) => session(`partial-${i}`, gap));
const a = session("a", { status: "passed", gaps: [] });
const b = session("b", { status: "passed" });
const top = session("top", { status: "passed" });
session("failed", { status: "failed", gaps: ["x"] });
session("voided", gap);
store.setSessionVoid({ sessionId: store.listSessionsPage({ query: "Fictional voided" }).items[0].id, voided: true, reason: "x" });
session("old", gap, { at: now - 9 * 86_400_000 });
session("paused", gap, { where: paused });
store.updateProject(paused.id, { status: "paused" });
const date = new Date(now).toISOString().slice(0, 10);
const { request } = store.createReportSynthesisRequest({ period: "week", date, projectId: work.id });
store.getReportSynthesisContext({ requestId: request.id });
const block = (title, sourceSessionIds) => ({ title, detail: "Original words.", sourceSessionIds });
const saved = store.saveReportSummary({
  requestId: request.id,
  title: "Fictional week",
  executiveSummary: "Synthetic.",
  themes: [block("Cites both", [a, b]), block("Cites B", [b])],
  highlights: [],
  verification: [block("Cites A", [a])],
  comparison: [],
  risks: [],
  decisions: [],
  nextSteps: [],
  sourceSessionIds: [a, b, top],
  generatedByAgent: "fixture",
  promptVersion: "fixture-v1",
});
if (saved.outcome !== "report_summary_saved") throw new Error(JSON.stringify(saved));
store.updateSessionVerification(a, { status: "failed" });

const port = await new Promise((done) => {
  const probe = createServer().listen(0, "127.0.0.1", () => {
    const { port: free } = probe.address();
    probe.close(() => done(free));
  });
});
const server = spawn(process.execPath, ["tests/e2e/server.mjs"], {
  cwd: build,
  env: { ...process.env, WORK_INTELLIGENCE_DB: database, WORK_INTELLIGENCE_PORT: String(port), WORK_INTELLIGENCE_BACKUP_DIR: join(root, "backups") },
  stdio: "inherit",
});
const url = `http://127.0.0.1:${port}`;
const browser = await chromium.launch();
try {
  for (let i = 0; i < 50 && !(await fetch(`${url}/api/health`).catch(() => undefined))?.ok; i += 1)
    await new Promise((done) => setTimeout(done, 100));
  const page = await browser.newPage({ locale: "zh-TW", viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, timezoneId: "UTC" });
  page.setDefaultTimeout(10_000);
  const total = async () => {
    const { total: n } = await page.evaluate(async () => {
      const q = new URL(location.href).searchParams;
      const p = new URLSearchParams({ timeZone: "UTC", page: q.get("page") ?? "1", pageSize: "20" });
      for (const key of ["verification", "from", "to", "agent"]) if (q.get(key)) p.set(key, q.get(key));
      return (await (await fetch(`/api/sessions?${p}`)).json()).pageInfo;
    });
    return n;
  };
  // Filters of an earlier visit must not narrow the list the number opens.
  await page.goto(`${url}/sessions?page=2&voided=include&q=Fictional`);
  await page.waitForTimeout(500);
  await page.locator('a[href="/dashboard"]').first().click(); // Within the app, so its stores keep what they had.
  const link = page.getByTestId("partially-verified-sessions").first();
  await link.waitFor();
  expect("dashboard link", (await link.innerText()).trim(), `${partial.length} 部分驗證`);
  expect("its name for a screen reader", await link.getAttribute("aria-label"), `查看 ${partial.length} 筆部分驗證的工作記錄`);
  if (shots) await page.screenshot({ path: join(shots, "dashboard.png") });
  await link.click();
  await page.waitForURL(/verification=partial/);
  const params = () => Object.fromEntries(new URL(page.url()).searchParams);
  const opened = params();
  expect("the link's parameters", Object.keys(opened).sort(), ["from", "to", "verification"]);
  await page.waitForTimeout(800);
  expect("list total for the URL", await total(), partial.length);
  expect("the list says", await page.getByText(`共 ${partial.length} 筆`).count(), 1);
  await page.getByRole("button", { name: "下一頁" }).click();
  await page.waitForURL(/page=2/);
  await page.getByText(`顯示 21–23，共 ${partial.length} 筆`).waitFor();
  expect("rows on page 2", await page.getByText(/^Fictional partial-/).count(), 3);
  await page.goto(`${url}/sessions?${new URLSearchParams(opened)}`);
  if (shots) await page.screenshot({ path: join(shots, "sessions.png") });
  await page.reload();
  await page.waitForTimeout(800);
  expect("after a reload", params(), opened);

  await page.goto(`${url}/reports?period=week&date=${date}&project=${work.id}`);
  const marks = page.getByTestId("synthesis-block-review");
  await marks.first().waitFor().catch(() => undefined);
  const text = (await marks.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  expect("blocks with a mark", text.length, 2);
  console.log(`     ${JSON.stringify(text)}`);
  expect("the sentence: once on the report, once on each marked block", ((await page.locator("body").innerText()).match(/1 個來源在報告開始後有過變動/g) ?? []).length, 3);
  if (shots) {
    await marks.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, "report.png") });
  }
  store.databaseHandle.prepare("UPDATE report_synthesis_requests SET read_revision = NULL").run();
  await page.reload();
  await page.getByText("沒有標記的段落也無法確認。").waitFor();
  expect("no read order: marks", await marks.count(), 0);
  expect("no read order: the sentence", await page.getByText("沒有標記的段落也無法確認。").count(), 1);
} finally {
  await browser.close();
  server.kill();
  store.close();
  rmSync(root, { recursive: true, force: true });
}
process.exitCode = results.every(Boolean) ? 0 : 1;
