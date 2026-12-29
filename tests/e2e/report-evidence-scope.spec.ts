// #631: an evidence filter stays visible on every report tab, and every export says it is applied before it is sent.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { filterSelect } from "./helpers/filter-select.js";
import { tt } from "./helpers/i18n.js";

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Every name carries a run tag: browser projects and in-place retries share one server database.
function runTag(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

async function weekWithFourEvidence(request: APIRequestContext, tag: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "scope-fictional-"));
  roots.push(root);
  const project = (await (
    await request.post("/api/projects", { data: { name: `Scope ${tag}`, rootPath: root } })
  ).json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  for (const name of ["alpha", "beta"]) {
    const saved = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `${tag}-${name}`,
        title: `Demo ${name}`,
        summary: "Fictional session.",
        changedFiles: [`src/${name}.ts`],
        verification: { status: "passed" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      },
    });
    expect(saved.ok()).toBeTruthy();
  }
  return project.id;
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const overviewTab = (page: Page) => page.locator("#report-tab-overview");

async function openExportMenu(page: Page) {
  await button(page, tt("common.export")).click();
  return page.getByRole("menu");
}

async function download(page: Page, item: string): Promise<string> {
  const pending = page.waitForEvent("download");
  await (await openExportMenu(page)).getByRole("menuitem", { name: item }).click();
  return readFileSync((await (await pending).path())!, "utf8");
}

test("a keyword set on the evidence tab is shown, said before export and cleared from the preview", async ({
  page,
  request,
}) => {
  const projectId = await weekWithFourEvidence(request, runTag());
  const chip = tt("reports.evidenceQueryChip", { value: "alpha" });
  const note = tt("reports.evidenceExportCounted", { count: 2, filters: chip });
  await page.goto(`/reports/evidence?project=${projectId}`);
  await page.getByRole("searchbox", { name: tt("reports.searchSourceEvidence") }).fill("alpha");
  await expect(page.getByRole("tabpanel").locator(".ui-box-row")).toHaveCount(2);

  const applied = page.getByRole("group", { name: tt("ui.appliedFilters") });
  // Every chapter of the report can copy or export it, so every one says what is left out.
  for (const chapter of ["work", "trend", "risks", "raw", "evidence", "overview"]) {
    await page.locator(`#report-tab-${chapter}`).click();
    await expect(applied).toContainText(chip);
  }
  await expect(await openExportMenu(page)).toContainText(note);
  await page.keyboard.press("Escape");
  const filtered = await download(page, tt("reports.downloadMarkdown"));
  expect(filtered).toContain("已依關鍵字篩選，列出 2 筆。");
  expect(filtered).not.toContain("Demo beta（");
  expect(JSON.parse(await download(page, tt("common.exportJson"))).evidence).toHaveLength(2);

  await button(page, tt("reportCopy.basic")).click();
  const dialog = page.getByRole("dialog");
  const preview = dialog.getByRole("textbox", { name: tt("reportCopy.preview") });
  await expect(dialog).toContainText(note);
  await expect(preview).toHaveValue(filtered);
  await button(page, tt("reports.clearEvidenceFilterAndPrepare")).click();
  await expect(preview).not.toHaveValue(/篩選/);
  await expect(dialog).not.toContainText(chip);
  const whole = await preview.inputValue();
  await dialog.getByRole("button", { name: tt("common.cancel") }).click();

  await expect(applied).toHaveCount(0);
  await expect(await openExportMenu(page)).not.toContainText(chip);
  await page.keyboard.press("Escape");
  expect(await download(page, tt("reports.downloadMarkdown"))).toBe(whole);
  const json = JSON.parse(await download(page, tt("common.exportJson")));
  expect(json.evidence).toHaveLength(4);
  expect(json).not.toHaveProperty("evidenceFilter");
});

test("a kind filter is removed from its chip, and focus stays on the report", async ({ page, request }) => {
  const projectId = await weekWithFourEvidence(request, runTag());
  const kind = tt("labels.verification");
  const chip = tt("reports.evidenceKindChip", { value: kind });
  await page.goto(`/reports/evidence?project=${projectId}`);
  await filterSelect(page, tt("common.kind")).selectOption({ label: kind });
  await overviewTab(page).click();
  await expect(await openExportMenu(page)).toContainText(
    tt("reports.evidenceExportCounted", { count: 2, filters: chip }),
  );
  await page.keyboard.press("Escape");

  await button(page, tt("ui.removeFilter", { filter: chip })).click();
  await expect(page.getByRole("group", { name: tt("ui.appliedFilters") })).toHaveCount(0);
  await expect(overviewTab(page)).toBeFocused();
  expect(JSON.parse(await download(page, tt("common.exportJson"))).evidence).toHaveLength(4);
});

test("a preview taken before the typed keyword reached the list closes when it does", async ({ page, request }) => {
  const projectId = await weekWithFourEvidence(request, runTag());
  await page.clock.install();
  await page.goto(`/reports/evidence?project=${projectId}`);
  await expect(page.getByRole("tabpanel").locator(".ui-box-row")).toHaveCount(4);
  await page.clock.pauseAt(Date.now() + 60_000);

  await page.getByRole("searchbox", { name: tt("reports.searchSourceEvidence") }).fill("alpha");
  await button(page, tt("reportCopy.basic")).click();
  await expect(page.getByRole("dialog").getByRole("textbox", { name: tt("reportCopy.preview") })).toHaveValue(
    /Demo beta/,
  );

  await page.clock.runFor(400);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

// #638: the search looks at every event of a Session, not only the one listed without a keyword.
test("a later event of a Session is found from the evidence tab and exported with its id and type", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const finalize = async (name: string, events: Array<{ type: string; summary: string }>) => {
    const root = mkdtempSync(join(tmpdir(), "events-fictional-"));
    roots.push(root);
    const project = (await (
      await request.post("/api/projects", { data: { name: `${name} ${tag}`, rootPath: root } })
    ).json()) as { id: string };
    await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
    const saved = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `${tag}-${name}`,
        title: `Demo ${name}`,
        summary: "Fictional session.",
        changedFiles: [],
        verification: { status: "passed" },
        events: events.map((event, index) => ({
          ...event,
          occurredAt: new Date(Date.now() - (events.length - index) * 60_000).toISOString(),
        })),
      },
    });
    expect(saved.ok(), await saved.text()).toBeTruthy();
    const { id } = ((await saved.json()) as { session: { id: string } }).session;
    return { projectId: project.id, sessionId: id };
  };
  const { projectId, sessionId } = await finalize("hive", [
    { type: "note", summary: "initial setup marker" },
    { type: "verification", summary: "canary matrix retry" },
    { type: "verification", summary: "canary rerun on Windows" },
  ]);
  await finalize("orchard", [{ type: "verification", summary: "canary elsewhere" }]);
  const detail = (await (await request.get(`/api/sessions/${sessionId}`)).json()) as {
    events: Array<{ id: string; type: string; summary: string }>;
  };
  const stored = (summary: string) => {
    const event = detail.events.find((each) => each.summary === summary)!;
    return { sessionId, label: `${event.type} event`, reference: event.id, detail: summary };
  };

  await page.goto(`/reports/evidence?project=${projectId}`);
  const panel = page.getByRole("tabpanel");
  const search = page.getByRole("searchbox", { name: tt("reports.searchSourceEvidence") });
  const hint = panel.getByRole("img", { name: tt("reports.eventsShowOnlyTheFirst") });
  await expect(panel).toContainText("initial setup marker");
  await expect(panel).not.toContainText("canary");
  await expect(hint).toBeVisible();

  await search.fill("setup marker");
  await expect(panel.locator(".ui-box-row")).toHaveCount(1);
  await expect(panel).toContainText("initial setup marker");
  await search.fill("canary");
  await expect(panel.locator(".ui-box-row")).toHaveCount(2);
  await expect(panel).toContainText("canary matrix retry");
  await expect(panel).toContainText("canary rerun on Windows");
  await expect(panel).not.toContainText("canary elsewhere");
  await expect(hint).toHaveCount(0);
  const exported = JSON.parse(await download(page, tt("common.exportJson")));
  expect(exported.evidence).toEqual(
    ["canary matrix retry", "canary rerun on Windows"].map((summary) => expect.objectContaining(stored(summary))),
  );

  await search.fill("no such words");
  await expect(panel.locator(".ui-box-row")).toHaveCount(0);
});
