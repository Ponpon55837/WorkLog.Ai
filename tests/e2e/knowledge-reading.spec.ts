import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { saveKnowledgePageAfterReading, withAgentStore } from "./helpers/agent-store.js";
import { tt, ttPattern } from "./helpers/i18n.js";
import { goToPage } from "./helpers/nav.js";

type Fixture = { id: string; name: string; root: string; sourceTitles: string[] };

const NAME_PREFIX = "!Reading fixture";
const PAGE_TITLE = "Mooring notes";
const SECTION_TEXT = ["Tie the bow line first.", "Check the fenders."];
const SOURCE_COUNT = 5;
const OLD_FORMAT_SECOND = "再檢查護舷。";

async function seedProject(request: APIRequestContext, label: string): Promise<Fixture> {
  const name = `${NAME_PREFIX} ${label}`;
  const root = mkdtempSync(join(tmpdir(), "knowledge-reading-fictional-"));
  const created = await request.post("/api/projects", { data: { name, rootPath: root } });
  expect(created.ok()).toBeTruthy();
  const { id } = (await created.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();

  const sourceIds: string[] = [];
  const sourceTitles: string[] = [];
  for (let index = 1; index <= SOURCE_COUNT; index += 1) {
    const title = `Fictional ${label} mooring source ${index}`;
    const finalized = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `knowledge-reading-${id}-${index}`,
        title,
        summary: "Fictional mooring work.",
        // Older than every other spec's Sessions, so these never reach the top of shared lists.
        completedAt: "2024-01-15T00:00:00.000Z",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed", summary: "Fictional browser verification." },
      },
    });
    expect(finalized.ok()).toBeTruthy();
    sourceIds.push(((await finalized.json()) as { session: { id: string } }).session.id);
    sourceTitles.push(title);
  }

  withAgentStore((store) => {
    store.requestKnowledgePageUpdate({
      projectRoot: root,
      slug: "mooring-notes",
      title: PAGE_TITLE,
      question: "How do we moor the boat?",
    });
    const saved = saveKnowledgePageAfterReading(store, {
      projectRoot: root,
      slug: "mooring-notes",
      idempotencyKey: `knowledge-reading-page-${id}`,
      sections: [
        {
          heading: "Routine",
          content: `${SECTION_TEXT[0]}\n${SECTION_TEXT[1]}\n- Coil the spare rope\n- Lock the hatch`,
          sourceSessionIds: sourceIds,
        },
        {
          heading: "Old format",
          content: `先綁船頭。 ${OLD_FORMAT_SECOND} 最後鎖好艙門。`,
          sourceSessionIds: sourceIds.slice(0, 1),
        },
      ],
    });
    expect(saved).toMatchObject({ outcome: "knowledge_page_saved" });
  });
  return { id, name, root, sourceTitles };
}

function pageRow(page: Page, label: string) {
  return page.getByTestId("knowledge-page-row").filter({ hasText: PAGE_TITLE }).filter({ hasText: label });
}

test.describe("Knowledge reading", () => {
  let harbor: Fixture;
  let orchard: Fixture;

  test.beforeAll(async ({ playwright }) => {
    const baseURL = `http://127.0.0.1:${process.env.WORK_INTELLIGENCE_E2E_WEB_PORT ?? process.env.WORK_INTELLIGENCE_E2E_API_PORT ?? 5967}`;
    const request = await playwright.request.newContext({ baseURL });
    harbor = await seedProject(request, "Harbor");
    orchard = await seedProject(request, "Orchard");
    await request.dispose();
  });

  test.afterAll(() => {
    const databasePath = process.env.WORK_INTELLIGENCE_E2E_DB;
    if (!databasePath) return;
    const db = new DatabaseSync(databasePath, { timeout: 5_000 });
    db.exec("PRAGMA foreign_keys = ON");
    try {
      db.prepare("DELETE FROM projects WHERE name LIKE ?").run(`${NAME_PREFIX}%`);
    } finally {
      db.close();
    }
  });

  test("groups same-named pages under their project and leaves the project out of the meta line", async ({ page }) => {
    await page.goto("/knowledge/pages");
    const rows = page.getByTestId("knowledge-page-row").filter({ hasText: PAGE_TITLE });
    await expect(rows).toHaveCount(2);

    // The project names are also options of the native project filter; measure the group headings.
    // Design change: the group is a heading over its rows.
    // Design change: project groups sit directly under the page title, so they are second-level headings.
    const harborLabel = await page.getByRole("heading", { level: 2, name: harbor.name }).boundingBox();
    const orchardLabel = await page.getByRole("heading", { level: 2, name: orchard.name }).boundingBox();
    const [first, second] = await Promise.all([rows.nth(0).boundingBox(), rows.nth(1).boundingBox()]);
    expect(harborLabel!.y).toBeLessThan(first!.y);
    expect(first!.y).toBeLessThan(orchardLabel!.y);
    expect(orchardLabel!.y).toBeLessThan(second!.y);
    await expect(rows.nth(0)).not.toContainText(harbor.name);
  });

  test("opens the page from its title, with the project, by mouse and keyboard", async ({ page }) => {
    await page.goto("/knowledge/pages");
    const title = page.getByTestId("knowledge-page-row").filter({ hasText: PAGE_TITLE }).first().getByRole("button", {
      name: PAGE_TITLE,
      exact: true,
    });
    await title.click();
    const panel = page.getByTestId("knowledge-page-reader");
    await expect(panel).toContainText(SECTION_TEXT[0]!);
    // Design change: the project is named beside the page, and the reader stays; Escape returns to the row.
    await expect(page.locator(".record-facts:visible")).toContainText(harbor.name);
    await page.keyboard.press("Escape");
    await expect(title).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(panel).toContainText(SECTION_TEXT[0]!);
  });

  test("shows a page's lines as separate paragraphs and list items", async ({ page }) => {
    await page.goto(`/knowledge/pages?project=${harbor.id}`);
    await pageRow(page, "").getByRole("button", { name: PAGE_TITLE, exact: true }).click();
    const panel = page.getByTestId("knowledge-page-reader");

    await expect(panel.getByText(SECTION_TEXT[0]!, { exact: true })).toBeVisible();
    await expect(panel.getByText(SECTION_TEXT[1]!, { exact: true })).toBeVisible();
    await expect(panel.getByRole("listitem").filter({ hasText: "Coil the spare rope" })).toBeVisible();
    const paragraph = await panel.getByText(SECTION_TEXT[0]!, { exact: true }).boundingBox();
    expect(paragraph!.width).toBeLessThanOrEqual(72 * 16);
    await expect(panel.getByText(OLD_FORMAT_SECOND, { exact: true })).toBeVisible();
  });

  test("collapses a long source list to three and expands or hides it on demand", async ({ page }) => {
    await page.goto(`/knowledge/pages?project=${harbor.id}`);
    await pageRow(page, "").getByRole("button", { name: PAGE_TITLE, exact: true }).click();
    const panel = page.getByTestId("knowledge-page-reader");
    // The citations are listed under their section, with nothing to open first.
    const sources = panel.getByRole("list", { name: tt("knowledge.sourcesCount", { count: SOURCE_COUNT }) });
    const source = (index: number) => sources.getByRole("button", { name: harbor.sourceTitles[index]! });
    const toggle = panel.getByRole("button", { name: tt("knowledge.showAllSources", { count: SOURCE_COUNT }) });

    await expect(source(2)).toBeVisible();
    await expect(source(3)).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    await toggle.click();
    await expect(source(4)).toBeVisible();
    const fewer = panel.getByRole("button", { name: tt("knowledge.showFewerSources", { count: 3 }) });
    await expect(fewer).toHaveAttribute("aria-expanded", "true");

    await source(0).click();
    // Design change: on a wide screen the Session docks beside the reader as a region.
    await expect(page.getByRole("region", { name: tt("session.sessionDetails") })).toContainText(
      harbor.sourceTitles[0]!,
    );
  });

  test("keeps tags and applies-to paths inside the row until it is expanded", async ({ page }) => {
    const title = `Fictional mooring habit ${harbor.id.slice(0, 6)}`;
    withAgentStore((store) => {
      const recorded = store.recordKnowledge({
        projectRoot: harbor.root,
        idempotencyKey: `knowledge-reading-item-${harbor.id}`,
        kind: "pattern",
        title,
        body: "Coil the spare rope on the port side before leaving the pier and lock the hatch.",
        tags: ["mooring"],
        appliesTo: ["docks/pier-*.md"],
      });
      expect(recorded.outcome).toBe("knowledge_recorded");
    });

    await page.goto(`/knowledge/list?q=${encodeURIComponent(title)}`);
    const row = page.getByTestId("knowledge-row").filter({ hasText: title });
    // Design change: there is no row to expand; tags and paths show in the record beside the list.
    await expect(row).toBeVisible();
    await expect(row).not.toContainText("docks/pier-*.md");

    await row.getByRole("button").focus();
    await page.keyboard.press("Enter");
    const reader = page.getByTestId("knowledge-reader");
    await expect(reader.getByText("mooring", { exact: true })).toBeVisible();
    await expect(reader).toContainText("docks/pier-*.md");
    await expect(row.getByRole("button")).toHaveAttribute("aria-current", "true");
  });

  for (const width of [1280, 375]) {
    test(`shows staleness not checked on the row and above the page ${width} @cross-browser`, async ({
      page,
      request,
    }) => {
      const suffix = `${width}${harbor.id.slice(0, 6)}`;
      const titles = {
        unchecked: `Fictional unchecked tide habit ${suffix}`,
        both: `Fictional doubly flagged tide habit ${suffix}`,
        plain: `Fictional checked tide habit ${suffix}`,
      };
      for (const [name, title] of Object.entries(titles)) {
        const created = await request.post("/api/knowledge", {
          data: {
            projectRoot: harbor.root,
            idempotencyKey: `knowledge-staleness-${name}-${suffix}`,
            kind: "pattern",
            title,
            body: "Read the tide table before leaving the pier and note the slack water window.",
          },
        });
        expect(created.ok()).toBeTruthy();
      }
      const archivedTitle = `Fictional archived tide habit ${suffix}`;
      const archived = await request.post("/api/knowledge", {
        data: {
          projectRoot: harbor.root,
          idempotencyKey: `knowledge-staleness-archived-${suffix}`,
          kind: "pattern",
          title: archivedTitle,
          body: "Archived note about an old tide table.",
        },
      });
      const archivedId = ((await archived.json()) as { knowledge: { id: string } }).knowledge.id;
      expect(
        (
          await request.patch(`/api/knowledge/${archivedId}`, {
            data: { projectRoot: harbor.root, status: "archived" },
          })
        ).ok(),
      ).toBeTruthy();

      // Writes of other workers refresh the list, and the App aborts the request a newer one replaces (Firefox reports
      // NS_BINDING_ABORTED) while this handler still waits on its fetch: answering it then throws "Route is already
      // handled". Only a request the browser already failed may go unanswered.
      let passThrough = false;
      await page.route("**/api/knowledge?*", async (route) => {
        try {
          if (passThrough) return await route.continue();
          const response = await route.fetch();
          const body = (await response.json()) as { items: { title: string }[] };
          body.items = body.items.map((item) => {
            if (item.title === titles.unchecked || item.title === archivedTitle) {
              return { ...item, stalenessUnchecked: true };
            }
            if (item.title === titles.both) {
              return {
                ...item,
                stalenessUnchecked: true,
                possiblyStale: {
                  sessionId: "fictional-session",
                  sessionTitle: "Fictional tide change",
                  completedAt: "2030-01-02T00:00:00.000Z",
                  paths: ["docs/tides.md"],
                  sessionCount: 1,
                  reason: "applies_to_changed",
                },
              };
            }
            return item;
          });
          await route.fulfill({ response, json: body });
        } catch (error) {
          if (!route.request().failure()) throw error;
        }
      });
      await page.setViewportSize({ width, height: 900 });

      await page.goto(`/knowledge/list?project=${harbor.id}&q=${encodeURIComponent(`tide habit ${suffix}`)}`);
      const row = (title: string) => page.getByTestId("knowledge-row").filter({ hasText: title });
      const unchecked = row(titles.unchecked);
      await expect(unchecked).toBeVisible();
      await expect(unchecked.getByRole("img", { name: tt("status.stalenessUnchecked"), exact: true })).toBeVisible();
      await expect(page.getByTestId("knowledge-staleness-unchecked-notice")).toHaveText(
        `${tt("knowledge.stalenessUncheckedNotice", { count: 1 })} ${tt("knowledge.showUncheckedRecord")}`,
      );
      // Design change: the explanation is part of the record, which opens beside the list (in its place when narrow).
      const reader = page.getByTestId("knowledge-reader");
      const reason = reader.getByTestId("knowledge-staleness-unchecked");
      const openRecord = async (name: string): Promise<void> => {
        await row(name).getByRole("button").click();
        await expect(reader.getByRole("heading", { level: 2 })).toHaveText(name);
      };
      const closeRecord = async (): Promise<void> => {
        if (width < 768) await reader.getByRole("button", { name: tt("knowledge.backToList") }).click();
      };
      await openRecord(titles.unchecked);
      await expect(reason).toHaveText(tt("knowledge.stalenessUncheckedReason"));
      await closeRecord();

      const both = row(titles.both);
      await expect(both.getByRole("img", { name: tt("status.possiblyStale"), exact: true })).toBeVisible();
      await expect(both.getByRole("img", { name: tt("status.stalenessUnchecked"), exact: true })).toHaveCount(0);
      await openRecord(titles.both);
      await expect(reason).toHaveCount(0);
      await closeRecord();
      const plain = row(titles.plain);
      await expect(plain).toBeVisible();
      await expect(plain.getByRole("img", { name: tt("status.stalenessUnchecked"), exact: true })).toHaveCount(0);
      await openRecord(titles.plain);
      await expect(reason).toHaveCount(0);
      await closeRecord();

      const title = unchecked.getByText(titles.unchecked, { exact: true });
      const label = unchecked.getByRole("img", { name: tt("status.stalenessUnchecked"), exact: true });
      const [titleBox, labelBox, rowBox] = await Promise.all([
        title.boundingBox(),
        label.boundingBox(),
        unchecked.boundingBox(),
      ]);
      expect(titleBox!.width).toBeGreaterThan(80);
      expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      await page.goto(
        `/knowledge/list?project=${harbor.id}&status=archived&q=${encodeURIComponent(`tide habit ${suffix}`)}`,
      );
      const archivedRow = row(archivedTitle);
      await expect(archivedRow.getByRole("img", { name: tt("status.stalenessUnchecked") })).toBeVisible();
      await openRecord(archivedTitle);
      await expect(reason).toBeVisible();

      // Not `unrouteAll`: with two handlers still running, the first to end switches interception off, which answers the
      // other's request, and its fulfill then throws "Route is already handled".
      passThrough = true;
      await page.goto(`/knowledge/list?project=${harbor.id}&q=${encodeURIComponent(titles.plain)}`);
      await expect(row(titles.plain)).toBeVisible();
      await expect(page.getByTestId("knowledge-staleness-unchecked-notice")).toHaveCount(0);
    });
  }

  test("downloads the version on screen as Markdown, fixed at the click", async ({ page }) => {
    const slug = "tide-log";
    const title = "潮汐紀錄";
    const sessionIds: string[] = [];
    for (const index of [1, 2]) {
      const finalized = await page.request.post("/api/work/finalize", {
        data: {
          projectRoot: harbor.root,
          idempotencyKey: `knowledge-download-${harbor.id}-${index}`,
          title: `Fictional tide source ${index}`,
          summary: "Fictional tide work.",
          completedAt: "2024-01-15T00:00:00.000Z",
          workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
          changedFiles: [],
          verification: { status: "passed", summary: "Fictional browser verification." },
        },
      });
      sessionIds.push(((await finalized.json()) as { session: { id: string } }).session.id);
    }
    const [first, second] = sessionIds as [string, string];
    withAgentStore((store) => {
      store.requestKnowledgePageUpdate({ projectRoot: harbor.root, slug, title, question: "When is slack water?" });
      for (const [version, id] of [first, second].entries()) {
        const saved = saveKnowledgePageAfterReading(store, {
          projectRoot: harbor.root,
          slug,
          idempotencyKey: `knowledge-download-page-${harbor.id}-${version}`,
          sections: [{ heading: `潮汐 ${version + 1}`, content: `第 ${version + 1} 版內容。`, sourceSessionIds: [id] }],
        });
        expect(saved).toMatchObject({ outcome: "knowledge_page_saved" });
      }
    });

    await page.setViewportSize({ width: 375, height: 900 });
    await page.addInitScript(() => localStorage.setItem("work-intelligence:theme", "dark"));
    await page.goto(`/knowledge/pages?project=${harbor.id}`);
    await page.getByTestId("knowledge-page-row").getByRole("button", { name: title, exact: true }).click();
    const panel = page.getByTestId("knowledge-page-reader");
    // Design change: exporting is an item of the reader's menu.
    const download = (version: number) =>
      page.getByRole("menuitem", { name: tt("knowledge.downloadVersionMarkdown", { version }), exact: true });
    const openMenu = () => panel.getByRole("button", { name: tt("knowledge.more"), exact: true }).click();
    const expectDownloadable = async (version: number) => {
      await openMenu();
      await expect(download(version)).toBeEnabled();
      await page.keyboard.press("Escape");
    };
    const fileOfClick = async (version: number, meanwhile?: () => Promise<void>) => {
      const event = page.waitForEvent("download");
      await openMenu();
      await download(version).click();
      await meanwhile?.();
      const file = await event;
      return { name: file.suggestedFilename(), text: readFileSync(await file.path(), "utf8") };
    };

    await expectDownloadable(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const current = await fileOfClick(2);
    expect(current.name).toBe("knowledge-page-tide-log-v2.md");
    expect(current.text).toContain("## 潮汐 2\n\n第 2 版內容。");
    expect(current.text).toContain(`- \`${second}\` — Fictional tide source 2`);
    expect(current.text).not.toContain(first);

    // Design change: the version history is a fold of the column beside the page.
    const history = page.getByTestId("knowledge-page-history");
    const versionButton = (version: number) =>
      history.getByRole("button", { name: new RegExp(`^${tt("knowledge.version", { version })}`) });
    await history.locator("summary", { hasText: tt("knowledge.versionHistory") }).click();
    await versionButton(1).click();
    const older = await fileOfClick(1);
    expect(older.name).toBe("knowledge-page-tide-log-v1.md");
    expect(older.text).toContain(tt("knowledge.exportOlderVersion", { version: 1 }));
    expect(older.text).toContain(`- \`${first}\` — Fictional tide source 1`);
    expect(older.text).not.toContain("第 2 版內容");
    expect(older.text).not.toContain(second);

    await versionButton(2).click();
    await expectDownloadable(2);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/knowledge-pages/*/versions/*", async (route) => {
      await held;
      await route.continue();
    });
    const switched = await fileOfClick(2, async () => {
      await versionButton(1).click();
      release();
    });
    expect(switched.name).toBe("knowledge-page-tide-log-v2.md");
    expect(switched.text).toContain("第 2 版內容。");
    expect(switched.text).not.toContain("第 1 版內容");
  });

  test("creates a custom page in a project chosen inside the dialog", async ({ page, request }) => {
    await page.goto("/knowledge/pages");
    const create = page.getByRole("button", { name: tt("knowledge.newPageRow") });
    await expect(create).toBeEnabled();
    await create.click();
    const dialog = page.getByRole("dialog", { name: tt("knowledge.customKnowledgePage") });
    const projectSelect = dialog.getByLabel(tt("knowledge.createInProject"));
    await expect(projectSelect).toHaveValue("");

    await dialog.getByLabel(tt("knowledge.title"), { exact: true }).fill("Fictional night watch");
    await dialog.getByLabel(tt("knowledge.slug")).fill("night-watch");
    await dialog.getByLabel(tt("knowledge.theQuestionThisPageAnswers")).fill("Who keeps watch at night?");
    await dialog.getByRole("button", { name: tt("knowledge.createAndRequestWriting") }).click();
    await expect(dialog.getByRole("alert")).toHaveText(tt("knowledge.chooseProject"));

    await projectSelect.selectOption(orchard.id);
    await dialog.getByRole("button", { name: tt("knowledge.createAndRequestWriting") }).click();
    await expect(dialog).toBeHidden();
    const listed = await request.get("/api/knowledge-pages", { params: { projectRoot: orchard.root } });
    expect(JSON.stringify(await listed.json())).toContain("night-watch");
  });

  test("asks before a navigation drops an unsaved page draft", async ({ page }) => {
    // Reached through the navigation, so that Back stays inside the app.
    await page.goto(`/sessions`);
    await goToPage(page, "zh-TW", "knowledge");
    await page.getByRole("tab", { name: new RegExp(`^${tt("common.knowledgePages")}`) }).click();
    await page.getByTestId("knowledge-page-row").filter({ hasText: PAGE_TITLE }).first().getByRole("button").click();
    const reader = page.getByTestId("knowledge-page-reader");
    await expect(reader).toContainText(SECTION_TEXT[0]!);
    await reader.getByRole("button", { name: tt("knowledge.editedByHand") }).click();
    const draft = page.getByRole("textbox", { name: tt("knowledge.title"), exact: true });
    await draft.fill("Unsaved mooring title");

    const question = page.getByRole("dialog").filter({ hasText: tt("presentation.discardText") });
    await page.goBack();
    await expect(question).toBeVisible();
    await question.getByRole("button", { name: tt("presentation.keepEditing") }).click();
    await expect(draft).toHaveValue("Unsaved mooring title");

    await page.goBack();
    await question.getByRole("button", { name: tt("presentation.discardButton") }).click();
    await expect(draft).toHaveCount(0);
  });
});

test("lists the reports behind the trust line once they arrive @cross-browser", async ({ page, request }) => {
  const fixture = await seedProject(request, "early press");
  const title = `Fictional early press ${fixture.id}`;
  withAgentStore((store) => {
    const recorded = store.recordKnowledge({
      projectRoot: fixture.root,
      idempotencyKey: `early-press-${fixture.id}`,
      kind: "pattern",
      title,
      body: "Fictional knowledge with one manual confirmation.",
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected the fixture Knowledge.");
    store.updateKnowledge({ projectRoot: fixture.root, knowledgeId: recorded.knowledge.id, confirm: true });
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/knowledge/*/history**", async (route) => {
    await held;
    await route.continue();
  });

  await page.goto(`/knowledge/list?project=${fixture.id}&q=${encodeURIComponent(title)}`);
  await page.getByTestId("knowledge-row").filter({ hasText: title }).getByRole("button").click();
  const reader = page.getByTestId("knowledge-reader");
  await expect(reader.getByText(ttPattern("knowledge.trustUncontradicted", { confirmed: 1 }))).toBeVisible();
  release();

  await reader
    .locator("summary")
    .filter({ hasText: tt("knowledge.confirmationsAndContradictions") })
    .click();
  await expect(page.getByTestId("knowledge-feedback").getByRole("listitem")).toHaveCount(1);
});
