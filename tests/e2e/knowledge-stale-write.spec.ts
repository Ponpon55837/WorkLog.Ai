// #747: a person saves or confirms on a screen that shows what is no longer stored. What only a browser can show is
// checked here: two tabs of one app, the draft still in its fields, and a save that works once the latest version was
// looked at. Synthetic data only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

type Stored = { id: string; title: string; body: string; tags: string[]; lastConfirmedAt?: string };

const BODY = "The gate opens at dawn.";
const NEWER_BODY = "The gate opens at noon since the wall moved.";
const MY_BODY = "The gate opens at dawn, except in winter.";
const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function seeded(request: APIRequestContext) {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const root = mkdtempSync(join(tmpdir(), "stale-write-fictional-"));
  roots.push(root);
  const project = (await (
    await request.post("/api/projects", { data: { name: `Walled garden ${tag}`, rootPath: root } })
  ).json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const finalized = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `stale-write-${tag}`,
      title: `Garden wall ${tag}`,
      summary: "Fictional garden work.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed", summary: "Fictional check." },
    },
  });
  const sessionId = ((await finalized.json()) as { session: { id: string } }).session.id;
  const recorded = await request.post("/api/knowledge", {
    data: {
      projectRoot: root,
      idempotencyKey: `gate-${tag}`,
      sessionId,
      kind: "gotcha",
      title: `Gate ${tag}`,
      body: BODY,
      tags: ["gate"],
      references: [],
    },
  });
  expect(recorded.ok()).toBeTruthy();
  const { id, title } = ((await recorded.json()) as { knowledge: Stored }).knowledge;
  const stored = async (): Promise<Stored> => {
    const answer = await request.get(`/api/knowledge/${id}/history?projectRoot=${encodeURIComponent(root)}`);
    return ((await answer.json()) as { knowledge: Stored }).knowledge;
  };
  return { projectId: project.id, title, stored };
}

/** Shows the record in a tab that is told of no later change, as one that was asleep is not. */
async function read(tab: Page, { projectId, title }: { projectId: string; title: string }): Promise<void> {
  await tab.route("**/api/events*", (route) => route.abort());
  await tab.goto(`/knowledge/list?project=${projectId}`);
  await tab.getByText(title).first().click();
  await expect(tab.getByText(BODY).first()).toBeVisible();
}

async function edit(tab: Page): Promise<Locator> {
  await tab.bringToFront();
  await tab.getByRole("button", { name: tt("knowledge.edit"), exact: true }).click();
  const editor = tab.getByRole("dialog", { name: tt("knowledge.editKnowledge") });
  await expect(editor).toBeVisible();
  return editor;
}

const saveButton = (editor: Locator) => editor.getByRole("button", { name: tt("common.saveChanges") });
const field = (editor: Locator, label: string) =>
  editor
    .locator("label")
    .filter({ has: editor.page().locator(".ui-field__label").getByText(label, { exact: true }) })
    .locator("input, textarea");
const latest = (editor: Locator, text: string) =>
  editor.getByRole("group", { name: tt("knowledge.latestVersion") }).filter({ hasText: text });

test("two tabs that change the same words: the later save keeps its draft and writes over nothing until both were read", async ({
  page,
  request,
}) => {
  const gate = await seeded(request);
  const other = await page.context().newPage();
  await read(page, gate);
  await read(other, gate);
  const editorA = await edit(page);
  const editorB = await edit(other);

  await field(editorB, tt("common.body")).fill(NEWER_BODY);
  await saveButton(editorB).click();
  await expect(editorB).toBeHidden();

  await page.bringToFront();
  const renamed = `${gate.title}, renamed`;
  await field(editorA, tt("knowledge.title")).fill(renamed);
  await field(editorA, tt("common.body")).fill(MY_BODY);
  await saveButton(editorA).click();
  await expect(editorA).toContainText(tt("knowledge.knowledgeChangedWhileEditing"));
  await expect(field(editorA, tt("knowledge.title"))).toHaveValue(renamed);
  await expect(field(editorA, tt("common.body"))).toHaveValue(MY_BODY);
  expect(await gate.stored()).toMatchObject({ title: gate.title, body: NEWER_BODY });

  await editorA.getByRole("button", { name: tt("knowledge.viewLatestVersion") }).click();
  await expect(editorA).toContainText(tt("knowledge.differencesRemaining", { count: 2 }));
  await expect(saveButton(editorA)).toBeDisabled();
  await latest(editorA, NEWER_BODY)
    .getByRole("button", { name: tt("knowledge.useLatest") })
    .click();
  await latest(editorA, gate.title)
    .getByRole("button", { name: tt("knowledge.keepMine") })
    .click();
  await saveButton(editorA).click();
  await expect(editorA).toBeHidden();
  expect(await gate.stored()).toMatchObject({ title: renamed, body: NEWER_BODY });
  await other.close();
});

test("by keyboard, each choice between the draft and the latest version leaves the focus in its field", async ({
  page,
  request,
}) => {
  const gate = await seeded(request);
  const other = await page.context().newPage();
  await read(page, gate);
  await read(other, gate);
  const editorB = await edit(other);
  await field(editorB, tt("common.body")).fill(NEWER_BODY);
  await saveButton(editorB).click();
  await expect(editorB).toBeHidden();
  await other.close();

  const editor = await edit(page);
  await field(editor, tt("knowledge.title")).fill(`${gate.title}, renamed`);
  await field(editor, tt("common.body")).fill(MY_BODY);
  await saveButton(editor).click();
  await editor.getByRole("button", { name: tt("knowledge.viewLatestVersion") }).click();

  const keep = latest(editor, gate.title).getByRole("button", { name: tt("knowledge.keepMine") });
  await keep.focus();
  await page.keyboard.press("Enter");
  await expect(field(editor, tt("knowledge.title"))).toBeFocused();
  const use = latest(editor, NEWER_BODY).getByRole("button", { name: tt("knowledge.useLatest") });
  await use.focus();
  await page.keyboard.press("Enter");
  await expect(field(editor, tt("common.body"))).toBeFocused();
  await expect(field(editor, tt("common.body"))).toHaveValue(NEWER_BODY);
});

test("two tabs that change different fields: both changes are kept, and neither writer is stopped", async ({
  page,
  request,
}) => {
  const gate = await seeded(request);
  const other = await page.context().newPage();
  await read(page, gate);
  await read(other, gate);
  const editorA = await edit(page);
  const editorB = await edit(other);

  await field(editorB, tt("common.body")).fill(NEWER_BODY);
  await saveButton(editorB).click();
  await expect(editorB).toBeHidden();

  await page.bringToFront();
  const renamed = `${gate.title}, renamed`;
  await field(editorA, tt("knowledge.title")).fill(renamed);
  await saveButton(editorA).click();
  await expect(editorA).toBeHidden();
  expect(await gate.stored()).toMatchObject({ title: renamed, body: NEWER_BODY });
  await other.close();
});

test("a confirmation on a screen that shows the old words is refused, and lands once the new ones were read", async ({
  page,
  request,
}) => {
  const gate = await seeded(request);
  const other = await page.context().newPage();
  await read(page, gate);
  await read(other, gate);
  const editor = await edit(other);
  await field(editor, tt("common.body")).fill(NEWER_BODY);
  await saveButton(editor).click();
  await expect(editor).toBeHidden();
  await other.close();

  await page.bringToFront();
  const confirm = page.getByRole("button", { name: tt("knowledge.stillValid"), exact: true }).first();
  await confirm.click();
  await expect(page.getByRole("status").filter({ hasText: tt("knowledge.changedSinceRead") })).toBeVisible();
  expect((await gate.stored()).lastConfirmedAt).toBeUndefined();

  await expect(page.getByText(NEWER_BODY).first(), "the refusal also brings the new words").toBeVisible();
  await confirm.click();
  await expect.poll(async () => (await gate.stored()).lastConfirmedAt).toBeTruthy();
});

test("a save is not held up by what else happened to the record", async ({ page, request }) => {
  const gate = await seeded(request);
  const other = await page.context().newPage();
  await read(page, gate);
  await read(other, gate);
  const editor = await edit(page);
  await field(editor, tt("common.body")).fill(NEWER_BODY);

  await other.bringToFront();
  await other
    .getByRole("button", { name: tt("knowledge.stillValid"), exact: true })
    .first()
    .click();
  await expect.poll(async () => (await gate.stored()).lastConfirmedAt).toBeTruthy();
  await other.close();

  await page.bringToFront();
  await saveButton(editor).click();
  await expect(editor).toBeHidden();
  expect((await gate.stored()).body).toBe(NEWER_BODY);
});
