// A text too long to be stored is kept, told of beside its field and not sent. Synthetic data only.
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { paste, type Shop } from "./click-a/shop.js";
import { closeEditorShop, EDITORS, openEditorShop, type Editor, type Seeded } from "./helpers/editors.js";
import { tt, type MessageKey } from "./helpers/i18n.js";

interface Field {
  editor: string;
  label: MessageKey;
  limit: number;
  /** What the field must begin with to be sent at all. */
  start?: string;
  /** The other fields its form needs. */
  others?: [MessageKey, string][];
  plain?: boolean;
}

const PAGE_REQUEST: [MessageKey, string][] = [
  ["knowledge.title", "Night watch"],
  ["knowledge.slug", "night-watch"],
  ["knowledge.theQuestionThisPageAnswers", "Who keeps watch?"],
];

const FIELDS: Field[] = [
  { editor: "a work", label: "session.title", limit: 300 },
  { editor: "a work", label: "session.summary", limit: 20_000 },
  { editor: "a work", label: "session.verificationNotes", limit: 2_000 },
  { editor: "a knowledge entry", label: "knowledge.title", limit: 300 },
  { editor: "a knowledge entry", label: "common.body", limit: 20_000 },
  { editor: "a void reason", label: "session.reasonLabel", limit: 1_000 },
  { editor: "a knowledge candidate", label: "knowledge.title", limit: 300 },
  { editor: "a knowledge candidate", label: "common.body", limit: 20_000 },
  { editor: "a knowledge page", label: "knowledge.title", limit: 80 },
  { editor: "a knowledge page", label: "knowledge.sectionTitle", limit: 120 },
  { editor: "a knowledge page", label: "common.body", limit: 4_000 },
  { editor: "a requested knowledge page", label: "knowledge.title", limit: 80, others: PAGE_REQUEST },
  { editor: "a requested knowledge page", label: "knowledge.slug", limit: 40, others: PAGE_REQUEST, plain: true },
  {
    editor: "a requested knowledge page",
    label: "knowledge.theQuestionThisPageAnswers",
    limit: 300,
    others: PAGE_REQUEST,
  },
  { editor: "a report block", label: "presentation.blockTitle", limit: 300 },
  { editor: "a report block", label: "presentation.detail", limit: 4_000 },
  { editor: "a repository URL", label: "projects.url", limit: 500, start: "https://example.invalid/" },
  { editor: "a Git folder", label: "projects.gitContainingCheckout", limit: 1_000, start: "/srv/" },
  {
    editor: "a new project",
    label: "projects.projectName",
    limit: 120,
    others: [["projects.workspaceRoot", "/srv/harbour"]],
  },
  {
    editor: "a new project",
    label: "projects.workspaceRoot",
    limit: 1_000,
    start: "/srv/",
    others: [["projects.projectName", "Harbour"]],
  },
];

let shop: Shop;
let seeded: Seeded;

test.beforeEach(async ({ request }) => {
  ({ shop, seeded } = await openEditorShop(request));
});

test.afterEach(() => closeEditorShop(shop, seeded));

const editorNamed = (name: string): Editor => EDITORS.find((editor) => editor.name === name)!;
const count = (value: number): string => new Intl.NumberFormat("zh-TW").format(value);
const told = (length: number, limit: number): string =>
  tt("common.textOverLimit", { count: count(length), limit: count(limit) });

/** By its visible label alone: what a field says of itself is part of its control's name. */
function fieldOf(dialog: Locator, label: MessageKey): { control: Locator; problem: Locator } {
  const field = dialog
    .locator(".ui-field")
    .filter({ has: dialog.page().locator(".ui-field__label").getByText(tt(label), { exact: true }) });
  return { control: field.locator("input, textarea"), problem: field.getByRole("alert") };
}

async function openEditor(page: Page, name: string): Promise<Locator> {
  const editor = editorNamed(name);
  await page.goto(`${shop.server.url}${editor.path(seeded)}`);
  await editor.open(page);
  return editor.dialog(page);
}

/** Every write the page asks for, answered by nobody. */
async function catchWrites(page: Page): Promise<string[]> {
  const sent: string[] = [];
  await page.route("**/api/**", async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    sent.push(route.request().postData() ?? "");
    await route.abort();
  });
  return sent;
}

const saveButton = (dialog: Locator): Locator =>
  dialog
    .locator("button[type=submit]")
    .or(dialog.getByRole("button", { name: tt("common.saveChanges"), exact: true }))
    .first();

for (const { editor, label, limit, start = "", others = [], plain } of FIELDS) {
  test(`${editor}: ${label} takes ${limit} and tells of one more`, async ({ page }) => {
    const dialog = await openEditor(page, editor);
    for (const [other, text] of others) await fieldOf(dialog, other).control.fill(text);
    const sent = await catchWrites(page);
    const { control, problem } = fieldOf(dialog, label);
    const full = start + "a".repeat(limit - start.length);
    const waves = `${start}${"🌊".repeat((limit - start.length) >> 1)}`;
    const multiline = await control.evaluate((element) => element.tagName === "TEXTAREA");

    for (const fits of [full, full + (multiline ? "\n" : " "), ...(plain ? [] : [waves])]) {
      await control.fill(fits);
      await expect(problem).toBeHidden();
      expect(await control.evaluate((element: HTMLInputElement) => element.validity.customError)).toBe(false);
    }
    for (const [over, length] of [
      [`${waves}🌊`, waves.length + 2],
      [`${full}a`, limit + 1],
    ] as const) {
      await control.fill(over);
      await expect(problem).toHaveText(told(length, limit));
      await expect(control).toHaveValue(over);
    }

    const save = saveButton(dialog);
    if (await save.isEnabled()) {
      await save.click();
      await expect(control).toBeFocused();
    }
    await expect(problem).toBeVisible();
    await expect(control).toHaveValue(`${full}a`);
    expect(sent).toEqual([]);

    await control.fill(full);
    await expect(problem).toBeHidden();
    await save.click();
    await expect.poll(() => sent.some((body) => body.includes(full))).toBe(true);
  });
}

test("a work title stored too long does not hold back its other fields", async ({ page }) => {
  const stored = "a".repeat(310);
  const database = new DatabaseSync(shop.server.database);
  database.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(stored, seeded.work);
  database.close();
  const dialog = await openEditor(page, "a work");
  const title = fieldOf(dialog, "session.title");
  await expect(title.control).toHaveValue(stored);
  await expect(title.problem).toBeHidden();

  await title.control.fill(`${stored}b`);
  await expect(title.problem).toHaveText(told(311, 300));
  await title.control.fill(stored);
  await expect(title.problem).toBeHidden();
  await fieldOf(dialog, "session.summary").control.fill("Two coats of green.");
  await saveButton(dialog).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Two coats of green.").first()).toBeVisible();
});

test("a field of several entries says which it is, how many and how long", async ({ page }) => {
  const LISTS = [
    { editor: "a work", label: "labels.outcomes", items: 20, length: 4_000, by: "\n" },
    { editor: "a work", label: "session.verificationGaps", items: 10, length: 300, by: "\n" },
    { editor: "a knowledge entry", label: "knowledge.tags", items: 30, length: 80, by: "," },
    { editor: "a knowledge entry", label: "knowledge.references", items: 30, length: 1_000, by: "\n" },
    { editor: "a knowledge entry", label: "knowledge.appliesToPaths", items: 30, length: 1_000, by: "\n" },
    { editor: "a knowledge candidate", label: "knowledge.tags", items: 30, length: 80, by: "," },
    { editor: "a knowledge candidate", label: "knowledge.appliesToPaths", items: 30, length: 1_000, by: "\n" },
  ] as const;
  const sent = await catchWrites(page);
  for (const { editor, label, items, length, by } of LISTS) {
    const dialog = await openEditor(page, editor);
    const { control } = fieldOf(dialog, label);
    const list = (size: number, last: string) =>
      [...Array.from({ length: size - 1 }, (_, index) => `n${index}`), last].join(by);
    for (const over of [list(items + 1, "z"), "a".repeat(length + 1)]) {
      await control.fill(over);
      await saveButton(dialog).click();
      await expect(dialog, label).toContainText(
        tt("common.listOverLimit", { field: tt(label), items: count(items), length: count(length) }),
      );
      await expect(control).toHaveValue(over);
    }
    expect(sent, label).toEqual([]);
    const last = "a".repeat(length);
    await control.fill(list(items, last));
    await saveButton(dialog).click();
    await expect.poll(() => sent.some((body) => body.includes(last)), label).toBe(true);
    sent.length = 0;
  }
});

test("a page section says when it cites too many works", async ({ page }) => {
  const sent = await catchWrites(page);
  const dialog = await openEditor(page, "a knowledge page");
  const { control } = fieldOf(dialog, "knowledge.sourceSessionId");
  const ids = Array.from({ length: 21 }, (_, index) => `work-${index}`);
  await control.fill(ids.join("\n"));
  await saveButton(dialog).click();
  const field = `${tt("knowledge.section", { value: 1 })} · ${tt("knowledge.sourceSessionId")}`;
  await expect(dialog).toContainText(tt("common.listOverLimit", { field, items: 20, length: 200 }));
  expect(sent).toEqual([]);
  await control.fill(ids.slice(1).join("\n"));
  await saveButton(dialog).click();
  await expect.poll(() => sent.length).toBe(1);
});

test("a usage folder too long is told of and holds back the scan", async ({ page }) => {
  await page.goto(`${shop.server.url}/usage`);
  await page.getByText(tt("manage.usageProjects")).click();
  await page.getByText(tt("usage.advancedFolders")).click();
  await page.getByRole("button", { name: tt("usage.addFolder") }).click();
  const folder = page.getByRole("textbox", { name: tt("usage.folderLabel", { index: 1 }) });
  const scan = page.getByTestId("usage-scan");
  const full = `/srv/${"a".repeat(1_019)}`;
  await folder.fill(full);
  await expect(scan).toBeEnabled();
  await folder.fill(`${full}a`);
  await expect(page.getByText(told(1_025, 1_024))).toBeVisible();
  await expect(scan).toBeDisabled();
  await expect(folder).toHaveValue(`${full}a`);
});

test("a search box holds 500 characters, which the server takes", async ({ page }) => {
  await page.goto(`${shop.server.url}/sessions`);
  await page.getByRole("button", { name: tt("sessions.moreFilters") }).click();
  await expect(page.getByRole("searchbox").first()).toHaveAttribute("maxlength", "500");
});

test("the search menu holds no more than every one of its sources takes", async ({ page }) => {
  await page.goto(`${shop.server.url}/sessions`);
  await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
  await page.keyboard.press("ControlOrMeta+k");
  const menu = page.getByRole("dialog", { name: tt("common.searchOrJumpToA") });
  const input = menu.getByRole("combobox");
  await expect(input).toBeFocused();
  const answers = ["/api/sessions", "/api/knowledge", "/api/knowledge-pages/search"].map((path) =>
    page.waitForResponse((response) => {
      const { pathname, searchParams } = new URL(response.url());
      return pathname === path && (searchParams.get("q") ?? "").startsWith("lantern");
    }),
  );
  await paste(page, "lantern ".repeat(63));
  for (const answer of await Promise.all(answers)) expect(answer.status(), answer.url()).toBe(200);
  await expect(input).toHaveValue("lantern ".repeat(63).slice(0, 200));
});
