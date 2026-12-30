// #659: a save is made against the version the page last read. The re-read after a save can be late, or replaced by
// the refresh button (a change notice leaves it on its way), so a second save made at once must go on from the first one's answer.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { saveKnowledgePageAfterReading, withAgentStore } from "./helpers/agent-store.js";
import { tt } from "./helpers/i18n.js";

const tag = `again${Date.now().toString(36)}`;
let root = "";
let projectId = "";
let sessionId = "";

async function createdBy(request: APIRequestContext, path: string, data: object): Promise<Record<string, unknown>> {
  const response = await request.post(path, { data });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as Record<string, unknown>;
}

test.beforeEach(async ({ request }) => {
  root = mkdtempSync(join(tmpdir(), "save-again-fictional-"));
  projectId = (await createdBy(request, "/api/projects", { name: `Save again ${tag}`, rootPath: root })).id as string;
  expect((await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  const saved = await createdBy(request, "/api/work/finalize", {
    projectRoot: root,
    idempotencyKey: root,
    title: "Fictional source",
    summary: "Fictional summary.",
    completedAt: "2026-09-10T12:00:00Z",
    changedFiles: [],
    verification: { status: "passed" },
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [{ text: "Fictional choice", origin: "agent_autonomous" }],
      verification: [],
      nextSteps: [],
    },
  });
  sessionId = (saved.session as { id: string }).id;
});

test.afterEach(async ({ request }) => {
  await request.patch(`/api/projects/${projectId}`, { data: { status: "ignored" } });
  rmSync(root, { recursive: true, force: true });
});

/**
 * Makes the first save, replaces its re-read as the refresh button does, and makes the second while no reading of
 * `readPath` has been answered yet. Returns whether the second was stored.
 */
async function saveTwice(
  page: Page,
  readPath: string,
  first: () => Promise<void>,
  second: () => Promise<void>,
): Promise<boolean> {
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = 0;
  await page.route(
    (url) => url.pathname === readPath,
    async (route) => {
      if (route.request().method() !== "GET") return await route.continue();
      held += 1;
      await released;
      await route.continue();
    },
  );
  await first();
  await expect.poll(() => held).toBeGreaterThan(0);
  const before = held;
  // Not a pointer's click: a dialog still open covers the button.
  await page
    .getByRole("button", { name: tt("common.refresh"), exact: true })
    .first()
    .dispatchEvent("click");
  await expect.poll(() => held).toBeGreaterThan(before);
  const answer = page.waitForResponse((response) => ["PATCH", "PUT"].includes(response.request().method()));
  await second();
  const stored = (await answer).ok();
  release();
  return stored;
}

const field = (scope: Locator, label: string): Locator =>
  scope
    .locator("label")
    .filter({ has: scope.page().locator(".ui-field__label").getByText(label, { exact: true }) })
    .locator("textarea");

test.beforeEach(async ({ page }) => {
  // No notice of a save: the test alone says when it is read again.
  await page.route("**/api/events", () => undefined);
});

test("a Session edited again right after its save is stored @cross-browser", async ({ page, request }) => {
  await page.goto(`/sessions?session=${sessionId}`);
  const open = page.getByRole("button", { name: tt("session.editSession") });
  const editor = page.getByRole("dialog", { name: tt("session.editSession") });
  const save = async (text: string) => {
    await open.click();
    await field(editor, tt("session.summary")).fill(text);
    await editor.getByRole("button", { name: tt("common.saveChanges") }).click();
  };
  await expect(open).toBeVisible();

  const stored = await saveTwice(
    page,
    `/api/sessions/${sessionId}`,
    () => save("Saved once."),
    async () => {
      await expect(editor).toBeHidden();
      await save("Saved twice.");
    },
  );

  expect(stored).toBe(true);
  await expect(editor).toBeHidden();
  expect(await (await request.get(`/api/sessions/${sessionId}`)).json()).toMatchObject({
    session: { summary: "Saved twice." },
  });
});

test("a report arranged again right after its save is stored @cross-browser", async ({ page, request }) => {
  const asked = await createdBy(request, "/api/reports/synthesis-requests", {
    period: "week",
    date: "2026-09-10",
    projectId,
  });
  const requestId = (asked.request as { id: string }).id;
  await request.get(`/api/reports/synthesis-requests/${requestId}/context`);
  const block = { title: "Fictional block", detail: "Fictional evidence.", sourceSessionIds: [sessionId] };
  const saved = await createdBy(request, "/api/reports/summaries", {
    requestId,
    title: "Fictional weekly report",
    executiveSummary: "Fictional summary.",
    themes: [block],
    highlights: [block],
    verification: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [sessionId],
    generatedByAgent: "fixture",
    promptVersion: "fixture-v1",
  });
  const path = `/api/reports/summaries/${(saved.summary as { id: string }).id}/presentation`;
  await page.goto(`/reports?period=week&date=2026-09-10&project=${projectId}`);
  const box = page.getByTestId("synthesis-presentation");
  await expect(box.getByTestId("synthesis-block")).toHaveCount(2);
  const pin = async (section: string) => {
    await box
      .locator(`[data-section="${section}"]`)
      .getByRole("button", { name: tt("presentation.actions"), exact: true })
      .click();
    await page.getByRole("menuitem", { name: tt("presentation.pin"), exact: true }).click();
  };

  const stored = await saveTwice(
    page,
    path,
    () => pin("highlights"),
    () => pin("themes"),
  );

  expect(stored).toBe(true);
  expect(await (await request.get(path)).json()).toMatchObject({
    revision: 2,
    state: { pinned: ["highlights", "themes"] },
  });
});

test("a Knowledge page edited again right after its save is stored @cross-browser", async ({ page, request }) => {
  const slug = `again-${sessionId}`;
  const pageId = withAgentStore((store) => {
    store.requestKnowledgePageUpdate({ projectRoot: root, slug, title: `Again ${sessionId}`, question: "What?" });
    const saved = saveKnowledgePageAfterReading(store, {
      projectRoot: root,
      slug,
      idempotencyKey: slug,
      sections: [{ heading: "Body", content: "Version 1.", sourceSessionIds: [sessionId] }],
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected the page to save.");
    return saved.page.id;
  });
  await page.goto("/knowledge/pages");
  await page
    .getByTestId("knowledge-page-row")
    .filter({ hasText: `Again ${sessionId}` })
    .getByRole("button")
    .click();
  const open = page
    .getByTestId("knowledge-page-reader")
    .getByRole("button", { name: tt("knowledge.editedByHand"), exact: true });
  const editor = page.getByRole("dialog", { name: tt("knowledge.editKnowledgePage") });
  const save = async (text: string) => {
    await open.click();
    await editor.getByLabel(tt("common.body"), { exact: true }).fill(text);
    await editor.getByRole("button", { name: tt("knowledge.saveNewVersion") }).click();
  };

  const stored = await saveTwice(
    page,
    "/api/knowledge-pages",
    () => save("Version 2."),
    async () => {
      await expect(editor).toBeHidden();
      await save("Version 3.");
    },
  );

  expect(stored).toBe(true);
  await expect(editor).toBeHidden();
  const listed = await (await request.get(`/api/knowledge-pages/${pageId}/versions?limit=1`)).json();
  expect(listed).toMatchObject({ versions: [{ version: 3 }] });
});

test("a reminder put off again right after its save is stored @cross-browser", async ({ page, request }) => {
  await page.goto(`/dashboard?attentionProject=${projectId}&attentionKind=decision`);
  const box = page.getByTestId("attention-box");
  // Design change: the reader holds the reminder's actions; snooze is an icon button and hide stays in the menu.
  const reader = page.getByTestId("attention-reader");
  const actions = reader.getByRole("button", { name: tt("attention.preferenceActions"), exact: true });
  await expect(actions).toHaveCount(1);

  const stored = await saveTwice(
    page,
    "/api/attention",
    () => reader.getByRole("button", { name: tt("attention.snooze"), exact: true }).click(),
    async () => {
      await actions.click();
      await page.getByRole("menuitem", { name: tt("attention.hide"), exact: true }).click();
    },
  );

  expect(stored).toBe(true);
  await expect(box).not.toContainText(tt("attention.preferenceFailed"));
  await expect(reader).not.toContainText(tt("attention.preferenceFailed"));
  const hidden = await (await request.get(`/api/attention?projectId=${projectId}&view=suppressed`)).json();
  expect(hidden).toMatchObject({ items: [{ preference: { state: "hidden", revision: 2 } }] });
});
