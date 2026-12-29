// #675 (H-2, rt-675e M-3): two tabs edit one Session. Every save is made against the version its editor read, so a
// tab that read before another write stores nothing, and text another tab hid is never written back. What only a
// browser can show is checked here: which copy of the Session the editor opens with, that a tab's own save is read
// again, that a refused save keeps what was typed and moves the form onto the stored Session, and what the user is
// told. Synthetic data only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { withAgentStore } from "./helpers/agent-store.js";
import { tt } from "./helpers/i18n.js";

const SECRET = "OLD-SECRET-123";
const MARKER = "[REDACTED:private_block]";
const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type Stored = { summary: string; title: string; writeRevision: string; workSummary: { outcomes: string[] } };

async function stored(request: APIRequestContext, sessionId: string): Promise<{ session: Stored; text: string }> {
  const response = await request.get(`/api/sessions/${sessionId}`);
  expect(response.ok()).toBeTruthy();
  const text = await response.text();
  const body = JSON.parse(text) as { session?: Stored } & Stored;
  return { session: body.session ?? body, text };
}

/** Opens the editor in `tab`, brought to the front: a browser draws a tab behind another once a second. */
async function openEditor(tab: Page, sessionId: string): Promise<Locator> {
  await tab.bringToFront();
  if (!tab.url().includes(`session=${sessionId}`)) await tab.goto(`/sessions?session=${sessionId}`);
  await tab.getByRole("button", { name: tt("session.editSession") }).click();
  const editor = tab.getByRole("dialog", { name: tt("session.editSession") });
  await expect(editor).toBeVisible();
  return editor;
}

const save = (editor: Locator) => editor.getByRole("button", { name: tt("common.saveChanges") }).click();
// A field's label element holds its hint too, so the text box is found by the label's own text.
const box = (editor: Locator, label: string) =>
  editor
    .locator("label")
    .filter({ has: editor.page().locator(".ui-field__label").getByText(label, { exact: true }) })
    .locator("textarea");
const summaryBox = (editor: Locator) => box(editor, tt("session.summary"));
const outcomesBox = (editor: Locator) => box(editor, tt("labels.outcomes"));
const toast = (tab: Page, text: string) => tab.getByRole("status").filter({ hasText: text });

test("two tabs on one Session: the later save stores nothing, and hidden text is not written back", async ({
  page,
  request,
}) => {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const root = mkdtempSync(join(tmpdir(), "two-tabs-fictional-"));
  roots.push(root);
  const project = (await (
    await request.post("/api/projects", { data: { name: `Two tabs ${tag}`, rootPath: root } })
  ).json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const finalized = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `two-tabs-${tag}`,
      title: `Two tabs ${tag}`,
      summary: "Deploy done.",
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
      workSummary: { outcomes: ["First outcome"], scope: [], decisions: [], verification: [], nextSteps: [] },
    },
  });
  expect(finalized.ok()).toBeTruthy();
  const sessionId = ((await finalized.json()) as { session: { id: string } }).session.id;
  // 1. The block is stored as text: a replace with no selection hides nothing.
  const legacy = `Deploy done <private>${SECRET}</private>.`;
  withAgentStore((store) => {
    const written = store.updateSessionSummary({
      sessionId,
      idempotencyKey: `two-tabs-seed-${tag}`,
      mode: "replace",
      summary: legacy,
      // Rule b: the field keeps the block as text, so the write names the revision it read (and selects nothing).
      privateSelection: {
        baseVersion: (store.getSessionById(sessionId) as { writeRevision: string }).writeRevision,
        blocks: [],
      },
    });
    if (written.outcome !== "summary_updated") throw new Error("Expected the seed summary to be stored.");
  });
  expect((await stored(request, sessionId)).session.summary).toBe(legacy);

  // 2. Both tabs open the editor and are offered the block, by field and text, with the hint.
  const other = await page.context().newPage();
  const editorA = await openEditor(page, sessionId);
  const editorB = await openEditor(other, sessionId);
  const choice = tt("session.hidePrivateBlock", { field: tt("session.summary"), text: `<private>${SECRET}</private>` });
  for (const editor of [editorA, editorB]) {
    const blocks = editor.getByTestId("session-editor-private-blocks");
    await expect(blocks).toContainText(tt("session.privateBlocksHint"));
    await expect(blocks.getByRole("checkbox", { name: choice })).not.toBeChecked();
  }

  // 3. A ticks the block and changes no text: saved, shown as a marker, and gone from what the API returns.
  await page.bringToFront();
  await editorA.getByRole("checkbox", { name: choice }).check();
  await save(editorA);
  await expect(editorA).toBeHidden();
  await expect(toast(page, tt("session.sessionUpdated"))).toBeVisible();
  await expect(page.locator(".ui-side-panel").filter({ hasText: MARKER }).first()).toBeVisible();
  const afterA = await stored(request, sessionId);
  expect(afterA.session.summary).toBe(`Deploy done ${MARKER}.`);
  expect(afterA.text).not.toContain(SECRET);

  // 4. B, which still shows the clear text, types in another field and ticks the block: refused whole. What B typed
  // is still in its field; the summary B only showed is the stored one now, so the hidden text is in no field.
  const unchanged = async () => {
    const now = await stored(request, sessionId);
    expect(now.session.summary).toBe(afterA.session.summary);
    expect(now.session.workSummary.outcomes).toEqual(afterA.session.workSummary.outcomes);
    expect(now.session.writeRevision).toBe(afterA.session.writeRevision);
    expect(now.text).not.toContain(SECRET);
  };
  await other.bringToFront();
  await outcomesBox(editorB).fill("First outcome\nTyped in the second tab");
  await editorB.getByRole("checkbox", { name: choice }).check();
  await save(editorB);
  await expect(editorB).toContainText(tt("session.editedElsewhere"));
  await expect(editorB).toBeVisible();
  await expect(outcomesBox(editorB)).toHaveValue("First outcome\nTyped in the second tab");
  await expect(summaryBox(editorB)).toHaveValue(`Deploy done ${MARKER}.`);
  await expect(editorB.getByTestId("session-editor-private-blocks")).toHaveCount(0);
  await expect(editorB.getByTestId("session-editor-set-aside")).toHaveCount(0);
  await expect(editorB).not.toContainText(SECRET);
  await unchanged();

  // 5. B saves again without typing anything more: stored, on the version A made, and the summary is not sent.
  await save(editorB);
  await expect(editorB).toBeHidden();
  const afterB = await stored(request, sessionId);
  expect(afterB.session.workSummary.outcomes).toEqual(["First outcome", "Typed in the second tab"]);
  expect(afterB.session.summary).toBe(`Deploy done ${MARKER}.`);
  expect(afterB.text).not.toContain(SECRET);

  // 6. B opens again: the form holds the marker, and a save succeeds.
  const reopenedB = await openEditor(other, sessionId);
  // The notice of the save before is still up, and leaves the editor's buttons free.
  const notice = await toast(other, tt("session.sessionUpdated")).boundingBox();
  const saveButton = await reopenedB.getByRole("button", { name: tt("common.saveChanges") }).boundingBox();
  expect(notice!.y + notice!.height).toBeLessThanOrEqual(saveButton!.y);
  await expect(summaryBox(reopenedB)).toHaveValue(`Deploy done ${MARKER}.`);
  await expect(reopenedB.getByTestId("session-editor-private-blocks")).toHaveCount(0);
  await outcomesBox(reopenedB).fill("First outcome\nSaved from the second tab");
  await save(reopenedB);
  await expect(reopenedB).toBeHidden();
  expect((await stored(request, sessionId)).session.workSummary.outcomes).toEqual([
    "First outcome",
    "Saved from the second tab",
  ]);

  // 7. One tab, twice in a row: after its own save the editor opens on the version that save made. A was last told
  // of the Session before B's save, so it reads again first.
  await page.bringToFront();
  await page.reload();
  for (const text of ["Deploy checked once.", "Deploy checked twice."]) {
    const editor = await openEditor(page, sessionId);
    await summaryBox(editor).fill(text);
    await save(editor);
    await expect(editor).toBeHidden();
    await expect.poll(async () => (await stored(request, sessionId)).session.summary).toBe(text);
  }

  // 8. A new block typed and left unticked is stored as text, and the user is told so.
  const typed = await openEditor(page, sessionId);
  await summaryBox(typed).fill("Deploy checked <private>x</private>.");
  await save(typed);
  await expect(typed).toBeHidden();
  await expect(toast(page, tt("session.privateTagsStoredAsText", { count: 2 }))).toBeVisible();
  expect((await stored(request, sessionId)).session.summary).toBe("Deploy checked <private>x</private>.");

  // 9. Any other write to the Session while the editor is open ends the version the editor read.
  const open = await openEditor(page, sessionId);
  await summaryBox(open).fill("Typed while another writer saved.");
  const before = await stored(request, sessionId);
  expect(
    (
      await request.patch(`/api/sessions/${sessionId}/metadata`, { data: { changedFiles: ["src/a.ts", "src/b.ts"] } })
    ).ok(),
  ).toBeTruthy();
  const moved = (await stored(request, sessionId)).session.writeRevision;
  expect(moved).toMatch(/^[0-9a-f]+\.\d+$/);
  expect(moved).not.toBe(before.session.writeRevision);
  await save(open);
  await expect(open).toContainText(tt("session.editedElsewhere"));
  expect((await stored(request, sessionId)).session.summary).toBe("Deploy checked <private>x</private>.");
  // What was typed is kept, on the version the other writer made: saving again stores it.
  await expect(summaryBox(open)).toHaveValue("Typed while another writer saved.");
  await save(open);
  await expect(open).toBeHidden();
  expect((await stored(request, sessionId)).session.summary).toBe("Typed while another writer saved.");

  // 10. Both wrote the same field: the form shows the stored text, and what was typed is set aside, unsaved.
  const both = await openEditor(page, sessionId);
  await summaryBox(both).fill("Typed here.");
  await outcomesBox(both).fill("First outcome\nKept across the refusal");
  withAgentStore((store) => {
    const written = store.updateSessionSummary({
      sessionId,
      idempotencyKey: `two-tabs-other-${tag}`,
      mode: "replace",
      summary: "Written elsewhere.",
    });
    if (written.outcome !== "summary_updated") throw new Error("Expected the other summary to be stored.");
  });
  await save(both);
  await expect(both).toContainText(tt("session.editedElsewhereSetAside"));
  await expect(summaryBox(both)).toHaveValue("Written elsewhere.");
  await expect(outcomesBox(both)).toHaveValue("First outcome\nKept across the refusal");
  await expect(both.getByTestId("session-editor-set-aside")).toContainText("Typed here.");
  await save(both);
  await expect(both).toBeHidden();
  const last = await stored(request, sessionId);
  expect(last.session.summary).toBe("Written elsewhere.");
  expect(last.session.workSummary.outcomes).toEqual(["First outcome", "Kept across the refusal"]);
  await other.close();
});
