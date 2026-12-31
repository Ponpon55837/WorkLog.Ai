// Red team of #747 in a browser: can a person who was refused get out, and is what the screen says true? Synthetic data
// only. `test.fail` marks a finding of the report that still stands; it becomes an ordinary test with the fix.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

type Knowledge = { id: string; title: string; body: string; status: string; tags: string[]; appliesTo: string[] };
type Garden = { id: string; root: string; tag: string };

const roots: string[] = [];
const projectIds: string[] = [];
let made = 0;

test.afterAll(async ({ request }) => {
  for (const id of projectIds) await request.patch(`/api/projects/${id}`, { data: { status: "ignored" } });
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function sent<T>(request: APIRequestContext, method: "post" | "patch", path: string, data: object): Promise<T> {
  const response = await request[method](path, { data });
  expect(response.ok(), `${path}: ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

async function garden(request: APIRequestContext): Promise<Garden> {
  const root = mkdtempSync(join(tmpdir(), "rt-stale-write-fictional-"));
  roots.push(root);
  const tag = `rt${Date.now().toString(36)}${(made += 1)}`;
  const { id } = await sent<{ id: string }>(request, "post", "/api/projects", {
    name: `Garden ${tag}`,
    rootPath: root,
  });
  await sent(request, "patch", `/api/projects/${id}`, { status: "tracked" });
  projectIds.push(id);
  return { id, root, tag };
}

async function work(request: APIRequestContext, { root, tag }: Garden, said: object = {}, more: object = {}) {
  const { session } = await sent<{ session: { id: string } }>(request, "post", "/api/work/finalize", {
    projectRoot: root,
    idempotencyKey: `work-${tag}-${(made += 1)}`,
    title: `Work ${tag}`,
    summary: "Fictional garden work.",
    changedFiles: [],
    verification: { status: "passed" },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [], ...said },
    ...more,
  });
  return session.id;
}

async function rule(request: APIRequestContext, { root, tag }: Garden, more: object = {}): Promise<Knowledge> {
  const { knowledge } = await sent<{ knowledge: Knowledge }>(request, "post", "/api/knowledge", {
    projectRoot: root,
    idempotencyKey: `rule-${tag}-${(made += 1)}`,
    kind: "gotcha",
    title: `Gate ${tag}`,
    body: "Opens at dawn.",
    ...more,
  });
  return knowledge;
}

const edit = (request: APIRequestContext, { root }: Garden, id: string, change: object) =>
  sent<{ outcome: string }>(request, "patch", `/api/knowledge/${id}`, { projectRoot: root, ...change });

async function stored(request: APIRequestContext, { root }: Garden, id: string) {
  const answer = await request.get(`/api/knowledge/${id}/history?projectRoot=${encodeURIComponent(root)}`);
  return (
    (await answer.json()) as { knowledge: Knowledge & { lastConfirmedAt?: string; conventionConfirmedAt?: string } }
  ).knowledge;
}

function inDatabase(sql: string, ...values: string[]): void {
  const db = new DatabaseSync(process.env.WORK_INTELLIGENCE_E2E_DB!, { timeout: 5_000 });
  db.prepare(sql).run(...values);
  db.close();
}

/** A tab that hears of no later change, as one that was asleep. */
async function deaf(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      readyState = 0;
      close(): void {}
    } as unknown as typeof EventSource;
  });
}

/** The first write of the record is stored, and its answer never comes. */
async function loseFirstAnswer(page: Page, id: string): Promise<void> {
  let lost = false;
  await page.route(`**/api/knowledge/${id}`, async (route) => {
    if (route.request().method() !== "PATCH" || lost) return route.continue();
    lost = true;
    await route.fetch();
    await route.abort();
  });
}

const reader = (page: Page): Locator => page.getByTestId("attention-reader");
const dialog = (page: Page): Locator => page.getByRole("dialog", { name: tt("knowledge.editKnowledge") });
const field = (page: Page, label: string): Locator =>
  dialog(page)
    .locator("label")
    .filter({ has: page.locator(".ui-field__label").getByText(label, { exact: true }) })
    .locator("input, textarea");
const save = (page: Page): Locator => dialog(page).getByRole("button", { name: tt("common.saveChanges") });

async function fromMenu(page: Page, choice: string): Promise<void> {
  await page.getByRole("button", { name: tt("knowledge.more"), exact: true }).click();
  await page.getByRole("menuitem", { name: choice, exact: true }).click();
}

async function openEditor(page: Page, { id }: Garden, title: string): Promise<void> {
  await page.goto(`/knowledge/list?project=${id}`);
  await page.getByText(title).first().click();
  await page.getByRole("button", { name: tt("knowledge.edit"), exact: true }).click();
  await expect(dialog(page)).toBeVisible();
}

test.describe("on Today, a refused person sees what changed", () => {
  test.beforeEach(async ({ page }) => deaf(page));

  test.fail("Knowledge: the refusal brings the new words, and the next press lands", async ({ page, request }) => {
    const place = await garden(request);
    const { id } = await rule(request, place);
    await work(request, place, {}, { contradictedKnowledgeIds: [id] });
    await page.goto(`/dashboard?attentionProject=${place.id}&attentionKind=knowledge`);
    await expect(reader(page)).toContainText("Opens at dawn.");
    await edit(request, place, id, { body: "Opens at noon." });
    const press = reader(page).getByRole("button", { name: tt("attention.stillHolds"), exact: true });
    await press.click();
    await expect(page.getByRole("status").filter({ hasText: tt("knowledge.changedSinceRead") })).toBeVisible();
    expect((await stored(request, place, id)).lastConfirmedAt).toBeUndefined();
    await expect(reader(page)).toContainText("Opens at noon.");
    await press.click();
    await expect.poll(async () => (await stored(request, place, id)).lastConfirmedAt).toBeTruthy();
  });

  test.fail("Knowledge: a person's own edit does not stop their next confirmation", async ({ page, request }) => {
    const place = await garden(request);
    const { id } = await rule(request, place);
    await work(request, place, {}, { contradictedKnowledgeIds: [id] });
    await page.goto(`/dashboard?attentionProject=${place.id}&attentionKind=knowledge`);
    await reader(page)
      .getByRole("button", { name: tt("attention.updateContent"), exact: true })
      .click();
    await field(page, tt("common.body")).fill("Opens at noon.");
    await save(page).click();
    await expect(dialog(page)).toBeHidden();
    await expect(reader(page)).toContainText("Opens at noon.");
    await reader(page)
      .getByRole("button", { name: tt("attention.stillHolds"), exact: true })
      .click();
    await expect.poll(async () => (await stored(request, place, id)).lastConfirmedAt).toBeTruthy();
  });

  test.fail("an open item: the refusal brings its new state, and the next press lands", async ({ page, request }) => {
    const place = await garden(request);
    await work(request, place, { nextSteps: ["Mend the fence"] });
    await page.goto(`/dashboard?attentionProject=${place.id}&attentionKind=outstanding`);
    await expect(reader(page)).toContainText("Mend the fence");
    const listed = await request.get(`/api/outstanding-items?projectId=${place.id}`);
    const itemId = ((await listed.json()) as { items: { id: string }[] }).items[0]!.id;
    await sent(request, "patch", `/api/outstanding-items/${itemId}`, { status: "completed" });
    await sent(request, "patch", `/api/outstanding-items/${itemId}`, { status: "pending" });
    const press = reader(page).getByRole("button", { name: tt("attention.markDone"), exact: true });
    await press.click();
    await expect(page.getByRole("status").filter({ hasText: tt("outstanding.itemNoLongerPending") })).toBeVisible();
    await press.click();
    await expect(page.getByRole("status").filter({ hasText: tt("outstanding.markedAsDone") })).toBeVisible();
  });
});

test.fail("a decision somebody else made Knowledge leaves no second Knowledge behind", async ({ page, request }) => {
  const place = await garden(request);
  const sessionId = await work(request, place, {
    decisions: [{ text: `Plant ${place.tag} in rows`, origin: "agent_autonomous" }],
  });
  await deaf(page);
  await page.goto(`/knowledge/pending?project=${place.id}`);
  await page.getByText(`Plant ${place.tag} in rows`).first().click();
  await page
    .getByRole("button", { name: tt("knowledge.turnIntoKnowledge") })
    .first()
    .click();
  const editor = page.getByRole("dialog");
  await editor.locator("input").first().fill(`Mine ${place.tag}`);

  const theirs = await rule(request, place, { sessionId, title: `Theirs ${place.tag}` });
  const detail = (await (await request.get(`/api/sessions/${sessionId}`)).json()) as { decisions: { id: string }[] };
  await sent(request, "patch", `/api/session-decisions/${detail.decisions[0]!.id}/review`, {
    projectRoot: place.root,
    reviewStatus: "promoted",
    knowledgeId: theirs.id,
  });
  await editor.getByRole("button", { name: tt("knowledge.createAndLinkKnowledge") }).click();
  await expect(editor.locator(".ui-flash")).toBeVisible();
  const titles = async () => {
    const listed = await request.get(`/api/knowledge?projectId=${place.id}`);
    return ((await listed.json()) as { items: Knowledge[] }).items.map(({ title }) => title);
  };
  // It says to press again to link it, and pressing again is refused as well.
  await editor.getByRole("button", { name: tt("knowledge.finishSourceLink") }).click();
  await expect(editor.locator(".ui-flash")).toContainText("封存");
  expect(await titles()).toEqual([`Theirs ${place.tag}`]);
});

test.describe("a record the editor shows differently from how it is stored can be saved", () => {
  const LONG = "Long line of the old gate. ".repeat(900);
  const CASES = [
    { name: "line ends and outer spaces", column: "body", value: "  first\r\nsecond\t \n\n" },
    { name: "a body over today's limit", column: "body", value: LONG },
    { name: "a title over today's limit", column: "title", value: "T".repeat(400) },
    { name: "a tag with a comma", column: "tags_json", value: JSON.stringify(["a, b", "b", " c "]) },
    { name: "no tags column value", column: "tags_json", value: "[]" },
    {
      name: "paths unsorted and doubled",
      column: "applies_to_json",
      value: JSON.stringify(["src/b", "src\\a", "src/b"]),
    },
    {
      name: "a secret stored before its rule",
      column: "body",
      value: "token=ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    },
    { name: "a character of two halves and a control character", column: "body", value: "half \u{1F331} \u0007 end" },
  ];
  for (const { name, column, value } of CASES)
    test(name, async ({ page, request }) => {
      const place = await garden(request);
      const { id } = await rule(request, place, { appliesTo: ["src/gate.ts"], tags: ["gate"] });
      inDatabase(`UPDATE knowledge SET ${column} = ? WHERE id = ?`, value, id);
      await page.goto(`/knowledge/list?project=${place.id}`);
      await page
        .locator("[data-testid=knowledge-list], main")
        .getByRole("button")
        .filter({ hasText: /Gate rt|TTTT/ })
        .first()
        .click();
      await page.getByRole("button", { name: tt("knowledge.edit"), exact: true }).click();
      await expect(dialog(page)).toBeVisible();
      await field(page, tt("knowledge.references")).fill("docs/gate.md");
      await save(page).click();
      await expect(dialog(page)).toBeHidden();
      expect(await stored(request, place, id)).toMatchObject({ references: ["docs/gate.md"] });
      const confirm = page.getByRole("button", { name: tt("knowledge.stillValid"), exact: true }).first();
      await confirm.click();
      await expect.poll(async () => (await stored(request, place, id)).lastConfirmedAt).toBeTruthy();
    });
});

test("two refusals in a row, the draft put back, and at last only the latest version: each can be saved or closed", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  const place = await garden(request);
  const { id, title } = await rule(request, place);
  await openEditor(page, place, title);
  const body = field(page, tt("common.body"));
  const view = dialog(page).getByRole("button", { name: tt("knowledge.viewLatestVersion") });
  const refused = dialog(page).getByText(tt("knowledge.knowledgeChangedWhileEditing"));
  /** Waits for the answer too: the words of an earlier refusal may still be on screen. */
  const saveRefused = async () => {
    const answer = page.waitForResponse((response) => response.request().method() === "PATCH");
    await save(page).click();
    expect(await (await answer).json()).toMatchObject({ outcome: "version_conflict" });
    await expect(save(page)).not.toHaveAttribute("aria-busy");
    await expect(refused).toBeVisible();
  };
  await body.fill("Mine.");
  await edit(request, place, id, { body: "Theirs 1." });
  await saveRefused();
  // Asked again without a look at the latest version.
  await saveRefused();
  await view.click();
  await dialog(page)
    .getByRole("button", { name: tt("knowledge.keepMine") })
    .click();
  await edit(request, place, id, { body: "Theirs 2." });
  await saveRefused();
  await expect(body).toHaveValue("Mine.");
  await view.click();
  await dialog(page)
    .getByRole("button", { name: tt("knowledge.restoreMyDraft") })
    .click();
  await expect(body).toHaveValue("Mine.");
  await saveRefused();
  await view.click();
  // By keyboard, as on a small screen with one attached.
  const use = dialog(page).getByRole("button", { name: tt("knowledge.useLatest") });
  await use.focus();
  await page.keyboard.press("Enter");
  await expect(body).toHaveValue("Theirs 2.");
  expect(await dialog(page).evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  await expect(dialog(page)).toContainText(tt("knowledge.mergeNothingLeft"));
  await save(page).click();
  await expect(dialog(page)).toBeHidden();
  expect((await stored(request, place, id)).body).toBe("Theirs 2.");
});

test.fail(
  "the draft typed after looking at the latest version is still there after putting the first one back",
  async ({ page, request }) => {
    const place = await garden(request);
    const { id, title } = await rule(request, place);
    await openEditor(page, place, title);
    await field(page, tt("common.body")).fill("Mine.");
    await edit(request, place, id, { body: "Theirs." });
    await save(page).click();
    await dialog(page)
      .getByRole("button", { name: tt("knowledge.viewLatestVersion") })
      .click();
    await field(page, tt("common.body")).fill("Mine and theirs, joined by hand.");
    await dialog(page)
      .getByRole("button", { name: tt("knowledge.restoreMyDraft") })
      .click();
    await expect(field(page, tt("common.body"))).toHaveValue("Mine and theirs, joined by hand.");
  },
);

test.fail(
  "archiving again, after the first answer was lost and somebody restored it, archives it or says it did not",
  async ({ page, request }) => {
    const place = await garden(request);
    const { id, title } = await rule(request, place);
    await page.goto(`/knowledge/list?project=${place.id}`);
    await page.getByText(title).first().click();
    const archive = () => fromMenu(page, tt("common.archive"));
    await loseFirstAnswer(page, id);
    await archive();
    await expect.poll(async () => (await stored(request, place, id)).status).toBe("archived");
    await edit(request, place, id, { status: "active" });
    await page.waitForTimeout(500);
    await archive();
    await page.waitForTimeout(1_000);
    expect((await stored(request, place, id)).status).toBe("archived");
  },
);

test.fail(
  "an edit saved again, after a lost answer and somebody's revert, is stored or keeps its draft on screen",
  async ({ page, request }) => {
    const place = await garden(request);
    const { id, title } = await rule(request, place);
    await openEditor(page, place, title);
    await field(page, tt("common.body")).fill("Mine.");
    await loseFirstAnswer(page, id);
    await save(page).click();
    await expect.poll(async () => (await stored(request, place, id)).body).toBe("Mine.");
    await edit(request, place, id, { body: "Opens at dawn." });
    await save(page).click();
    await page.waitForTimeout(1_000);
    expect((await stored(request, place, id)).body === "Mine." || (await dialog(page).isVisible())).toBe(true);
  },
);

test("on Today with the change stream open, the new words arrive by themselves and can be confirmed", async ({
  page,
  request,
}) => {
  const place = await garden(request);
  const { id } = await rule(request, place);
  await work(request, place, {}, { contradictedKnowledgeIds: [id] });
  await page.goto(`/dashboard?attentionProject=${place.id}&attentionKind=knowledge`);
  await expect(reader(page)).toContainText("Opens at dawn.");
  await edit(request, place, id, { body: "Opens at noon." });
  await expect(reader(page)).toContainText("Opens at noon.");
  await reader(page)
    .getByRole("button", { name: tt("attention.stillHolds"), exact: true })
    .click();
  await expect.poll(async () => (await stored(request, place, id)).lastConfirmedAt).toBeTruthy();
});

test.describe("in the Knowledge list, a refusal reads the record again and the next press lands", () => {
  const WRITES = [
    {
      name: "confirm",
      press: (page: Page) =>
        page
          .getByRole("button", { name: tt("knowledge.stillValid"), exact: true })
          .first()
          .click(),
      landed: (row: Awaited<ReturnType<typeof stored>>) => Boolean(row.lastConfirmedAt),
    },
    {
      name: "archive",
      press: (page: Page) => fromMenu(page, tt("common.archive")),
      landed: (row: Awaited<ReturnType<typeof stored>>) => row.status === "archived",
    },
    {
      name: "mark as a convention",
      press: (page: Page) => fromMenu(page, tt("knowledge.conventionSet")),
      landed: (row: Awaited<ReturnType<typeof stored>>) => Boolean(row.conventionConfirmedAt),
    },
  ];
  for (const { name, press, landed } of WRITES)
    test(name, async ({ page, request }) => {
      await deaf(page);
      const place = await garden(request);
      const { id, title } = await rule(request, place);
      await page.goto(`/knowledge/list?project=${place.id}`);
      await page.getByText(title).first().click();
      await expect(page.getByTestId("knowledge-reader")).toContainText("Opens at dawn.");
      await edit(request, place, id, { body: "Opens at noon." });
      await press(page);
      await expect(page.getByRole("status").filter({ hasText: tt("knowledge.changedSinceRead") })).toBeVisible();
      expect(landed(await stored(request, place, id))).toBe(false);
      await expect(page.getByTestId("knowledge-reader")).toContainText("Opens at noon.");
      await press(page);
      await expect.poll(async () => landed(await stored(request, place, id))).toBe(true);
    });
});

test("an open item changed elsewhere is left alone in its list, and the next press closes it", async ({
  page,
  request,
}) => {
  await deaf(page);
  const place = await garden(request);
  await work(request, place, { nextSteps: ["Mend the fence", "Oil the gate"] });
  const listed = await request.get(`/api/outstanding-items?projectId=${place.id}`);
  const { items } = (await listed.json()) as { items: { id: string }[] };
  await page.goto(`/sessions/outstanding?itemProject=${place.id}`);
  await expect(page.getByTestId("outstanding-item")).toHaveCount(2);
  for (const status of ["completed", "pending"])
    await sent(request, "patch", `/api/outstanding-items/${items[0]!.id}`, { status });
  await page.getByTestId("outstanding-item").filter({ hasText: "Mend the fence" }).getByRole("button").first().click();
  const press = page.getByTestId("outstanding-reader").getByRole("button", { name: tt("outstanding.markDoneAction") });
  await press.click();
  await expect(page.getByRole("status").filter({ hasText: tt("outstanding.itemNoLongerPending") })).toBeVisible();
  await expect(page.getByTestId("outstanding-item")).toHaveCount(2);
  await press.click();
  await expect(page.getByTestId("outstanding-item")).toHaveCount(1);
});
