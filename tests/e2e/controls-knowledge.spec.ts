// The controls of the knowledge page's tabs: entries, pages and what waits for the user.
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { addPage, addWork, closeShop, openShop, read, send, type Shop } from "./click-a/shop.js";
import { expectRetryReads, keepCopies } from "./helpers/controls.js";
import { filterSelect } from "./helpers/filter-select.js";
import { tt } from "./helpers/i18n.js";

const ENTRIES = ["Gate", "Tide", "Wall", "Pier", "Rope", "Quay"] as const;
type Entry = (typeof ENTRIES)[number];
/** Later work changed a file these are about. */
const DOUBTED: readonly Entry[] = ["Pier", "Rope", "Quay"];
const PAGE = "notes";
const DECISIONS = ["Use the blue paint", "Keep the old hinge"];

let shop: Shop;
let entries: Record<Entry, string>;

const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const rowOf = (page: Page, entry: Entry) => page.locator(`[data-knowledge-id="${entries[entry]}"]`);
const pageRow = (page: Page) => page.getByTestId("knowledge-page-row").filter({ hasText: PAGE });
const missingRow = (page: Page, slug: string) => page.locator(`[data-page-key="missing-${slug}"]`);

async function seedEntries(request: APIRequestContext): Promise<Record<Entry, string>> {
  const url = `${shop.server.url}/api/knowledge`;
  const ids: Partial<Record<Entry, string>> = {};
  for (const title of ENTRIES) {
    const { knowledge } = await send<{ knowledge: { id: string } }>(request, "post", url, {
      projectRoot: shop.root,
      idempotencyKey: title,
      kind: "gotcha",
      title,
      body: `About the ${title}.`,
      appliesTo: DOUBTED.includes(title) ? [`docks/${title}.md`] : [],
    });
    ids[title] = knowledge.id;
  }
  return ids as Record<Entry, string>;
}

async function setConvention(request: APIRequestContext, entry: Entry): Promise<void> {
  const answer = await request.put(`${shop.server.url}/api/knowledge/${entries[entry]}/convention`, {
    data: { projectRoot: shop.root, confirmed: true },
    headers: { origin: shop.server.url },
  });
  expect(answer.ok(), await answer.text()).toBeTruthy();
}

const stored = (request: APIRequestContext, entry: Entry) =>
  read<{ knowledge: { body: string; conventionConfirmedAt?: string; lastConfirmedAt?: string } }>(
    request,
    `${shop.server.url}/api/knowledge/${entries[entry]}/history?projectRoot=${encodeURIComponent(shop.root)}`,
  ).then(({ knowledge }) => knowledge);

const rewrite = (request: APIRequestContext, entry: Entry, change: object) =>
  send(request, "patch", `${shop.server.url}/api/knowledge/${entries[entry]}`, { projectRoot: shop.root, ...change });

async function openTab(page: Page, tab: "list" | "pages" | "decisions" | "candidates"): Promise<void> {
  await page.goto(`${shop.server.url}/knowledge/${tab}?project=${shop.id}`);
}

async function openEntry(page: Page, entry: Entry): Promise<void> {
  await openTab(page, "list");
  await rowOf(page, entry).getByRole("button").click();
  await expect(page.getByRole("heading", { name: entry, exact: true })).toBeVisible();
}

test.beforeAll(async ({ request }) => {
  shop = await openShop(request);
  const work = await addWork(request, shop, "Paint the door", {
    decisions: [
      ...DECISIONS.map((text) => ({ text, origin: "agent_autonomous" })),
      { text: "Open at dawn", origin: "user_requested" },
    ],
  });
  entries = await seedEntries(request);
  await setConvention(request, "Tide");
  await setConvention(request, "Wall");
  await rewrite(request, "Wall", { status: "archived" });
  await rewrite(request, "Wall", { status: "active" });
  addPage(shop, PAGE, [{ heading: "Ropes", content: "By the gate.", sourceSessionIds: [work] }]);
  await addWork(request, shop, "Move the pier", {
    completedAt: new Date(Date.now() + 1000).toISOString(),
    changedFiles: DOUBTED.map((title) => `docks/${title}.md`),
  });
});

test.afterAll(() => closeShop(shop));

test.describe("knowledge entries @cross-browser", () => {
  test("the convention filter leaves the project's conventions, until the filters are cleared", async ({ page }) => {
    await openTab(page, "list");
    await expect(rowOf(page, "Gate")).toBeVisible();
    await filterSelect(page, tt("knowledge.convention")).selectOption("only");
    await expect(rowOf(page, "Gate")).toHaveCount(0);
    await expect(rowOf(page, "Tide")).toBeVisible();
    await button(page, tt("common.clearFilters")).click();
    await expect(rowOf(page, "Gate")).toBeVisible();
    await expect(filterSelect(page, tt("knowledge.convention"))).toHaveValue("");
  });

  test("a list that could not be read is read again", async ({ page }) => {
    const failure = page.locator("#knowledge-panel-list");
    await expectRetryReads(page, {
      url: /\/api\/knowledge\?/,
      open: () => openTab(page, "list"),
      failure,
      shows: page.getByTestId("knowledge-row"),
    });
  });

  test("the filters that found nothing are cleared from where the list would be", async ({ page }) => {
    await openTab(page, "list");
    await filterSelect(page, tt("common.kind")).selectOption("decision");
    const list = page.locator("#knowledge-panel-list");
    await expect(list.getByText(tt("knowledge.noKnowledgeMatchesTheFilters"))).toBeVisible();
    await button(list, tt("common.clearFilters")).click();
    await expect(rowOf(page, "Gate")).toBeVisible();
    await expect(filterSelect(page, tt("common.kind"))).toHaveValue("");
  });

  test("a doubted entry is confirmed from the doubt itself", async ({ page, request }) => {
    await openEntry(page, "Pier");
    const doubt = page.locator(".knowledge-reader__card");
    await button(doubt, tt("knowledge.stillValid")).click();
    await expect(doubt).toHaveCount(0);
    expect((await stored(request, "Pier")).lastConfirmedAt).toBeTruthy();
  });

  test("a doubted entry is rewritten from the doubt itself", async ({ page, request }) => {
    await openEntry(page, "Rope");
    await button(page.locator(".knowledge-reader__card"), tt("knowledge.updateContent")).click();
    const editor = page.getByRole("dialog", { name: tt("knowledge.editKnowledge") });
    await editor.getByRole("textbox", { name: tt("common.body") }).fill("Coiled by the shed.");
    await button(editor, tt("common.saveChanges")).click();
    await expect(editor).toBeHidden();
    await expect(page.locator(".knowledge-reader__body")).toHaveText("Coiled by the shed.");
    expect((await stored(request, "Rope")).body).toBe("Coiled by the shed.");
  });

  test("a withdrawn convention is confirmed again from the note about it", async ({ page, request }) => {
    await openEntry(page, "Wall");
    const note = page.getByTestId("convention-withdrawn");
    await button(note, tt("knowledge.conventionReconfirm")).click();
    await expect(note).toHaveCount(0);
    expect((await stored(request, "Wall")).conventionConfirmedAt).toBeTruthy();
  });

  test("a draft is copied whole beside a newer version, before and after looking at it", async ({ page, request }) => {
    const copies = await keepCopies(page);
    await page.route("**/api/events*", (route) => route.abort());
    await openEntry(page, "Gate");
    await button(page, tt("knowledge.edit")).click();
    const editor = page.getByRole("dialog", { name: tt("knowledge.editKnowledge") });
    await editor.getByRole("textbox", { name: tt("common.body") }).fill("My own words.");
    await rewrite(request, "Gate", { body: "Words from elsewhere." });
    await button(editor, tt("common.saveChanges")).click();

    const copy = button(editor, tt("knowledge.copyDraft"));
    await copy.click();
    await expect(page.getByText(tt("knowledge.draftCopied"))).toBeVisible();
    await button(editor, tt("knowledge.viewLatestVersion")).click();
    await expect(editor).toContainText(tt("knowledge.draftBesideLatest"));
    await copy.click();
    await expect.poll(() => copies.length).toBe(2);
    for (const text of copies) expect(text).toContain("My own words.");
  });
});

test.describe("knowledge pages @cross-browser", () => {
  test("a default page nobody wrote is asked for", async ({ page, request }) => {
    await openTab(page, "pages");
    await missingRow(page, "pitfalls").getByRole("button").click();
    await button(page.getByTestId("knowledge-page-reader"), tt("knowledge.requestCreation")).click();
    await expect(page.getByTestId("knowledge-pages-handoff")).toContainText(tt("knowledge.pagesCommand"));
    const { items } = await read<{ items: { slug: string; updateRequestedAt?: string }[] }>(
      request,
      `${shop.server.url}/api/knowledge-pages?projectId=${shop.id}`,
    );
    expect(items.find(({ slug }) => slug === "pitfalls")?.updateRequestedAt).toBeTruthy();
  });
});

test.describe("what waits for the user @cross-browser", () => {
  test("the decisions picked for one answer are put down again", async ({ page }) => {
    await openTab(page, "decisions");
    await button(page, tt("knowledge.batchSelect")).click();
    const picks = DECISIONS.map((text) =>
      page.getByRole("checkbox", { name: tt("knowledge.selectDecision", { text }) }),
    );
    for (const pick of picks) await pick.check();
    await expect(page.getByTestId("decision-selection-summary")).toHaveText(
      tt("knowledge.decisionsSelected", { count: picks.length }),
    );
    await button(page.getByTestId("decision-batch-toolbar"), tt("knowledge.clearSelection")).click();
    for (const pick of picks) await expect(pick).not.toBeChecked();
  });

  test("a doubted entry's reminder is put off and the entry goes on waiting", async ({ page, request }) => {
    await openTab(page, "decisions");
    const row = page.getByTestId("knowledge-stale-row").filter({ hasText: "Quay" });
    await row.getByRole("button").first().click();
    await button(page, tt("attention.snooze")).click();
    await expect(page.getByText(tt("knowledge.reminderSnoozed"))).toBeVisible();
    await expect(row).toBeVisible();
    const { items } = await read<{ items: { sourceId: string; preference: { state: string } }[] }>(
      request,
      `${shop.server.url}/api/attention?projectId=${shop.id}&kind=knowledge&view=suppressed`,
    );
    expect(items).toMatchObject([{ sourceId: entries.Quay, preference: { state: "snoozed" } }]);
  });

  test("a project's candidates are asked for from the backlog, and the asking is stopped", async ({ page }) => {
    await openTab(page, "candidates");
    await button(page, tt("knowledge.askCandidatesRow")).click();
    const requests = page.getByTestId("knowledge-candidate-requests");
    const project = "Harbour shop";
    await button(requests, tt("knowledge.organizeProjectLabel", { project })).click();
    const open = requests.getByTestId("knowledge-candidates-open-request");
    await expect(open).toContainText(project);
    await expect(requests.getByTestId("knowledge-candidates-backlog-row")).toHaveCount(0);
    await button(open, tt("knowledge.candidateRequestStopLabel", { project })).click();
    await expect(open).toHaveCount(0);
    await expect(requests.getByTestId("knowledge-candidates-backlog-row")).toContainText(project);
  });
});

test.describe("a knowledge record read in place of its list @cross-browser", () => {
  test.use({ viewport: { width: 700, height: 800 } });

  const kept: { name: string; tab: Parameters<typeof openTab>[1]; row: (page: Page) => Locator; title: string }[] = [
    { name: "an entry", tab: "list", row: (page) => rowOf(page, "Tide"), title: "About the Tide." },
    { name: "a page", tab: "pages", row: pageRow, title: "By the gate." },
    {
      name: "a page nobody wrote",
      tab: "pages",
      row: (page) => missingRow(page, "architecture"),
      title: tt("common.notCreatedYet"),
    },
    {
      name: "a decision",
      tab: "decisions",
      row: (page) => page.getByTestId("agent-decision-item").filter({ hasText: DECISIONS[0] }),
      title: DECISIONS[0]!,
    },
  ];
  for (const { name, tab, row, title } of kept)
    test(`${name} leads back to its row`, async ({ page }) => {
      await openTab(page, tab);
      const opener = row(page).getByRole("button").first();
      await opener.click();
      await expect(page.locator("main").getByText(title, { exact: true }).filter({ visible: true })).toBeVisible();
      await expect(opener).toBeHidden();
      await button(page, tt("knowledge.backToList")).click();
      await expect(opener).toBeFocused();
      await expect(button(page, tt("knowledge.backToList"))).toHaveCount(0);
    });
});
