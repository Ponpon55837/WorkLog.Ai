import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

const projectRoot = fileURLToPath(new URL("../../e2e-dialog-keys-fixture", import.meta.url));

async function seed(request: APIRequestContext, key: string): Promise<string> {
  const project = await request.post("/api/projects", { data: { rootPath: projectRoot, name: "Dialog keys" } });
  const { id } = (await project.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBe(true);
  const response = await request.post("/api/work/finalize", {
    data: {
      projectRoot,
      idempotencyKey: `dialog-keys-${key}-${process.pid}`,
      title: `Dialog keys ${key}`,
      summary: "Synthetic record for the editor.",
      workSummary: { outcomes: ["One outcome."], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/a.ts"],
      completedAt: "2026-01-02T10:00:00.000Z",
      verification: { status: "passed", summary: "Unit tests." },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { session: { id: string } }).session.id;
}

/** The Enter or Esc an input method sends while it composes. */
async function composingKey(field: Locator, key: "Enter" | "Escape"): Promise<void> {
  await field.dispatchEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true });
}

test("an editor keeps its draft through composing keys, and asks before Esc drops it @cross-browser", async ({
  page,
  request,
}, info) => {
  const sessionId = await seed(request, `draft-${info.project.name}`);
  await page.goto(`/sessions?session=${sessionId}`);
  const open = page.getByRole("button", { name: tt("session.editSession") });
  const editor = page.getByRole("dialog", { name: tt("session.editSession") });
  const ask = page.getByRole("dialog", { name: tt("presentation.discard") });
  const title = editor.getByRole("textbox", { name: tt("session.title") });

  // Untouched: Esc closes at once.
  await open.click();
  await expect(title).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();

  await open.click();
  await title.fill("A draft not yet saved");
  await composingKey(title, "Escape");
  await expect(ask).toBeHidden();
  await expect(editor).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(ask).toContainText(tt("presentation.discardText"));
  await ask.getByRole("button", { name: tt("presentation.keepEditing") }).click();
  await expect(title).toHaveValue("A draft not yet saved");

  await editor.getByRole("button", { name: tt("common.cancel") }).click();
  await ask.getByRole("button", { name: tt("presentation.discardButton") }).click();
  await expect(editor).toBeHidden();
});

test("the command palette leaves a composing Enter to the input method @cross-browser", async ({
  page,
  request,
}, info) => {
  await seed(request, `palette-${info.project.name}`);
  await page.goto("/sessions");
  await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: tt("common.searchOrJumpToA") });
  const input = palette.getByRole("combobox");
  await expect(input).toBeFocused();
  await composingKey(input, "Enter");
  await composingKey(input, "Escape");
  await expect(palette).toBeVisible();
  await expect(page).toHaveURL(/\/sessions/);
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
});
