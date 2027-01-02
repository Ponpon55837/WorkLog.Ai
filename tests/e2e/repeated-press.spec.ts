// A run of quick presses acts only on what its first press was on. Synthetic data only.
import { rmSync } from "node:fs";
import { expect, test, type APIRequestContext, type Locator, type Page, type Route } from "@playwright/test";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { addPage, send, type Shop } from "./click-a/shop.js";
import { tt } from "./helpers/i18n.js";
import { seedLongHistory } from "./helpers/long-history.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

interface ConfirmStore {
  ask: (question: { title: string }) => Promise<boolean>;
}
interface VueRoot {
  __vue_app__: { config: { globalProperties: { $pinia: { _s: Map<string, ConfirmStore> } } } };
}

let server: OwnServer;
const roots: string[] = [];

test.beforeAll(async () => {
  server = await startOwnServer("repeated-press");
});
test.afterAll(async () => {
  await server?.stop();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function addProject(request: APIRequestContext): Promise<Shop> {
  const root = makeTemporaryDirectory("repeated-press-fictional-");
  roots.push(root);
  const url = `${server.url}/api/projects`;
  const { id } = await send<{ id: string }>(request, "post", url, { name: "Harbour shop", rootPath: root });
  await send(request, "patch", `${url}/${id}`, { status: "tracked" });
  return { server, id, root };
}

async function addWork(
  request: APIRequestContext,
  { root }: Shop,
  more: { decisions?: string[]; contradicts?: string[] },
): Promise<string> {
  const { session } = await send<{ session: { id: string } }>(request, "post", `${server.url}/api/work/finalize`, {
    projectRoot: root,
    idempotencyKey: `work-${root}-${JSON.stringify(more)}`,
    title: "Paint the door",
    summary: "Two coats of blue.",
    changedFiles: [],
    verification: { status: "passed" },
    contradictedKnowledgeIds: more.contradicts ?? [],
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: (more.decisions ?? []).map((text) => ({ text, origin: "agent_autonomous" })),
      verification: [],
      nextSteps: [],
    },
  });
  return session.id;
}

async function addRule(
  request: APIRequestContext,
  { root }: Shop,
  title: string,
  more: { sessionId?: string; supersedesId?: string } = {},
): Promise<string> {
  const { knowledge } = await send<{ knowledge: { id: string } }>(request, "post", `${server.url}/api/knowledge`, {
    projectRoot: root,
    idempotencyKey: title,
    kind: "pattern",
    title,
    body: `${title}.`,
    ...more,
  });
  return knowledge.id;
}

/** As an Agent proposes them; no REST route does. */
function addCandidates({ root }: Shop, sourceSessionId: string, titles: string[]): void {
  const store = new WorkIntelligenceStore(server.database, { backup: { directory: `${server.database}-backups` } });
  try {
    const asked = store.requestKnowledgeCandidates(root);
    if (asked.outcome !== "knowledge_candidate_request") throw new Error(asked.outcome);
    store.submitKnowledgeCandidates({
      requestId: asked.request.id,
      candidates: titles.map((title) => ({
        sourceSessionId,
        kind: "gotcha",
        title,
        body: `${title}.`,
        rationale: "It squeaks.",
      })),
    });
  } finally {
    store.close();
  }
}

/** The nth press of one run of quick presses, at the place of `target`. */
async function press(page: Page, target: Locator, nth: number): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ clickCount: nth });
  await page.mouse.up({ clickCount: nth });
}

/** How many writes the page has sent. Requests are told in order, so a read asked for now comes after all of them. */
function countWrites(page: Page): () => Promise<number> {
  let writes = 0;
  page.on("request", (sent) => {
    if (sent.method() !== "GET") writes += 1;
  });
  return async () => {
    await page.evaluate(() => fetch("/api/health"));
    return writes;
  };
}

const named = (place: Locator | Page, key: Parameters<typeof tt>[0], values?: Record<string, string | number>) =>
  place.getByRole("button", { name: tt(key, values), exact: true });

for (const width of [1440, 390]) {
  test(`Today at ${width}: a double click confirms one decision @cross-browser`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 });
    const project = await addProject(request);
    const texts = ["Blue paint", "Brass bell"];
    await addWork(request, project, { decisions: texts });
    const writes = countWrites(page);
    await page.goto(`${server.url}/dashboard?attentionProject=${project.id}&attentionKind=decision`);
    const record =
      width === 390
        ? page.getByTestId("attention-box").locator(".attention__card")
        : page.getByTestId("attention-reader");
    const confirm = named(record, "common.confirm");
    await expect(confirm).toBeEnabled();
    const first = (await record.innerText()).includes(texts[0]!) ? texts[0]! : texts[1]!;
    const second = texts.find((text) => text !== first)!;

    await press(page, confirm, 1);
    await expect(record).toContainText(second);
    await expect(confirm).not.toHaveAttribute("aria-busy", "true");
    await press(page, confirm, 2);
    expect(await writes()).toBe(1);
    await press(page, confirm, 1);
    await expect(confirm).toHaveCount(0);
    expect(await writes()).toBe(2);
  });
}

test("Pending: presses on a button that waits or is off still belong to the first record @cross-browser", async ({
  page,
  request,
}) => {
  const project = await addProject(request);
  await addWork(request, project, { decisions: ["Blue paint", "Brass bell"] });
  const writes = countWrites(page);
  const held: Route[] = [];
  await page.route("**/api/session-decisions/**", (route) =>
    route.request().method() === "GET" ? route.continue() : void held.push(route),
  );
  await page.goto(`${server.url}/knowledge/decisions?project=${project.id}`);
  const reader = page.getByTestId("agent-decision-reader");
  const confirm = named(reader, "common.confirm");
  const place = reader.locator(".reader-position");
  await expect(place).toHaveText(tt("attention.position", { index: 1, total: 2 }));

  await press(page, confirm, 1);
  await expect.poll(() => held.length).toBe(1);
  await press(page, named(reader, "knowledge.overturnDecision"), 2);
  await held[0]!.continue();
  await expect(place).toHaveText(tt("attention.position", { index: 1, total: 1 }));
  await expect(confirm).not.toHaveAttribute("aria-busy", "true");
  await press(page, confirm, 3);
  expect(await writes()).toBe(1);
  await press(page, confirm, 1);
  await expect.poll(() => held.length).toBe(2);
  await held[1]!.continue();
  await expect(confirm).toHaveCount(0);
});

test("Pending: quick presses accept one candidate, and send it once @cross-browser", async ({ page, request }) => {
  const project = await addProject(request);
  const source = await addWork(request, project, {});
  addCandidates(project, source, ["Hinge", "Latch"]);
  const writes = countWrites(page);
  const held: Route[] = [];
  await page.route("**/api/knowledge/candidates/**", (route) =>
    route.request().method() === "GET" ? route.continue() : void held.push(route),
  );
  await page.goto(`${server.url}/knowledge/candidates?project=${project.id}`);
  const reader = page.getByTestId("knowledge-candidate");
  const accept = named(reader, "knowledge.accept");
  await page.getByTestId("knowledge-candidate-row").first().getByRole("button").click();
  await expect(accept).toBeVisible();

  await press(page, accept, 1);
  await press(page, accept, 2);
  await expect.poll(() => held.length).toBe(1);
  expect(await writes()).toBe(1);
  await expect(named(reader, "knowledge.reject")).toBeDisabled();
  await held[0]!.continue();
  await expect(page.getByTestId("knowledge-candidate-row")).toHaveCount(1);
  await expect(accept).not.toHaveAttribute("aria-busy", "true");
  await press(page, accept, 3);
  expect(await writes()).toBe(1);
  await press(page, accept, 1);
  await expect.poll(() => held.length).toBe(2);
  await held[1]!.continue();
  await expect(page.getByTestId("knowledge-candidate-row")).toHaveCount(0);
});

test("Pending: a held Enter confirms one decision @cross-browser", async ({ page, request }) => {
  const project = await addProject(request);
  await addWork(request, project, { decisions: ["Blue paint", "Brass bell"] });
  const writes = countWrites(page);
  await page.goto(`${server.url}/knowledge/decisions?project=${project.id}`);
  const reader = page.getByTestId("agent-decision-reader");
  const confirm = named(reader, "common.confirm");
  const place = reader.locator(".reader-position");
  await expect(place).toHaveText(tt("attention.position", { index: 1, total: 2 }));
  await confirm.focus();
  await page.keyboard.down("Enter");
  await expect(place).toHaveText(tt("attention.position", { index: 1, total: 1 }));
  await expect(confirm).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  expect(await writes()).toBe(1);
  await page.keyboard.press("Enter");
  await expect(confirm).toHaveCount(0);
  expect(await writes()).toBe(2);
});

test("a double click archives one rule of a fork @cross-browser", async ({ page, request }) => {
  const project = await addProject(request);
  // Without a work, the page shows how to start in place of the reader.
  await addWork(request, project, {});
  const old = await addRule(request, project, "Two lights");
  const titles = ["Red light", "Green light", "White light"];
  for (const title of titles) await addRule(request, project, title, { supersedesId: old });
  const writes = countWrites(page);
  await page.goto(`${server.url}/dashboard?attentionProject=${project.id}&attentionKind=knowledge`);
  const rules = page.getByTestId("knowledge-fork").locator(".fork__rules").getByTestId("knowledge-fork-rule");
  const archive = rules.first().getByRole("button");
  await expect(rules).toHaveCount(3);

  await press(page, archive, 1);
  await expect(rules).toHaveCount(2);
  await expect(archive).toBeEnabled();
  await press(page, archive, 2);
  // It reads the rules again before it writes, and is busy until it has written.
  expect(await archive.getAttribute("aria-busy")).toBeNull();
  expect(await writes()).toBe(1);
  await press(page, archive, 1);
  await expect(rules).toHaveCount(1);
  expect(await writes()).toBe(2);
});

test("a double click removes one section and keeps what is typed in the others @cross-browser", async ({
  page,
  request,
}) => {
  const project = await addProject(request);
  const source = await addWork(request, project, {});
  const headings = ["Ropes", "Bells", "Lamps"];
  const id = addPage(
    project,
    "notes",
    headings.map((heading) => ({ heading, content: "By the gate.", sourceSessionIds: [source] })),
  );
  await page.goto(`${server.url}/knowledge/pages?knowledgePage=${id}`);
  await named(page.getByTestId("knowledge-page-reader"), "knowledge.editedByHand").click();
  const dialog = page.getByRole("dialog", { name: tt("knowledge.editKnowledgePage") });
  const fields = dialog.getByRole("textbox", { name: tt("knowledge.sectionTitle") });
  const bodies = dialog.getByRole("textbox", { name: tt("common.body"), exact: true });
  const remove = named(dialog, "knowledge.removeSection", { value: 1 });
  await bodies.nth(2).fill("Lit at dusk.");
  const last = await bodies.nth(2).elementHandle();

  await press(page, remove, 1);
  await expect(fields).toHaveCount(2);
  await press(page, remove, 2);
  await expect(fields).toHaveCount(2);
  await expect(fields.first()).toHaveValue("Bells");
  await expect(bodies.last()).toHaveValue("Lit at dusk.");
  expect(await bodies.last().evaluate((field, before) => field === before, last)).toBe(true);
  // The keyboard goes on from where it was.
  await remove.press("Enter");
  await expect(fields).toHaveCount(1);
  await expect(fields).toHaveValue("Lamps");
});

test("a double click removes one folder, and typing keeps the cursor", async ({ page }) => {
  await page.goto(`${server.url}/usage`);
  await page.getByText(tt("manage.usageProjects")).click();
  await page.getByText(tt("usage.advancedFolders")).click();
  const folder = (index: number) => page.getByLabel(tt("usage.folderLabel", { index }), { exact: true });
  for (const index of [1, 2, 3]) {
    await named(page, "usage.addFolder").click();
    await folder(index).click();
    await page.keyboard.type(`/fictional/${index}`);
    await expect(folder(index)).toHaveValue(`/fictional/${index}`);
  }
  const remove = named(page, "usage.removeFolder", { index: 1 });
  await press(page, remove, 1);
  await expect(folder(3)).toHaveCount(0);
  await press(page, remove, 2);
  await expect(folder(1)).toHaveValue("/fictional/2");
  await expect(folder(2)).toHaveValue("/fictional/3");
});

test("the presses that answered one question do not answer the next @cross-browser", async ({ page }) => {
  await page.goto(`${server.url}/projects`);
  await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
  const answers = page.evaluate(async () => {
    const app = (document.querySelector("#app") as unknown as VueRoot).__vue_app__;
    const confirm = app.config.globalProperties.$pinia._s.get("confirm")!;
    const first = await confirm.ask({ title: "First question" });
    return [first, await confirm.ask({ title: "Second question" })];
  });
  const yes = named(page.getByRole("dialog"), "common.confirm");
  await expect(page.getByRole("dialog", { name: "First question" })).toBeVisible();
  await press(page, yes, 1);
  const second = page.getByRole("dialog", { name: "Second question" });
  await expect(second).toBeVisible();
  await press(page, yes, 2);
  await expect(second).toBeVisible();
  await named(second, "common.cancel").click();
  expect(await answers).toEqual([true, false]);

  // A question that takes the place of another while the button is down.
  const ask = (title: string) =>
    page.evaluate((asked) => {
      const app = (document.querySelector("#app") as unknown as VueRoot).__vue_app__;
      void app.config.globalProperties.$pinia._s.get("confirm")!.ask({ title: asked });
    }, title);
  await ask("Third question");
  await yes.hover();
  await page.mouse.down();
  await ask("Fourth question");
  const fourth = page.getByRole("dialog", { name: "Fourth question" });
  await expect(fourth).toBeVisible();
  await page.mouse.up();
  await expect(fourth).toBeVisible();
  await yes.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("three quick presses on Next walk three records, each drawn anew @cross-browser", async ({ page, request }) => {
  const project = await addProject(request);
  const doubted = [];
  for (const title of ["Ropes", "Bells", "Lamps"]) doubted.push(await addRule(request, project, title));
  await addWork(request, project, { decisions: ["Blue paint"], contradicts: doubted });
  await page.goto(`${server.url}/knowledge/decisions?project=${project.id}`);
  const place = page.locator(".reader-position");
  await expect(place).toHaveText(tt("attention.position", { index: 1, total: 4 }));
  for (const nth of [1, 2, 3]) {
    await press(page, named(page, "knowledge.nextRecord"), nth);
    await expect(place).toHaveText(tt("attention.position", { index: nth + 1, total: 4 }));
  }
  for (const nth of [1, 2, 3]) {
    await press(page, named(page, "knowledge.previousRecord"), nth);
    await expect(place).toHaveText(tt("attention.position", { index: 4 - nth, total: 4 }));
  }
});

test("quick presses on zoom, the weeks and Load more all count", async ({ page }) => {
  const long = await startOwnServer("repeated-press-long");
  try {
    seedLongHistory(long.database, { chain: 2, threads: 60, alone: 1 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${long.url}/graph`);
    const rows = page.getByTestId("thread-list-row");
    const more = page.getByRole("button", { name: tt("threads.loadMore") }).first();
    await expect(rows).toHaveCount(20);
    for (const nth of [1, 2]) {
      await press(page, more, nth);
      await expect(rows).toHaveCount(20 * (nth + 1));
    }

    await page.goto(`${long.url}/graph/timeline?project=all`);
    const chart = page.locator(".timeline__chart");
    await expect(named(page, "graph.zoomOutTimeline")).toBeDisabled();
    const widths = [await chart.getAttribute("style")];
    for (const nth of [1, 2, 3]) {
      await press(page, named(page, "graph.zoomTimeline"), nth);
      await expect(chart).not.toHaveAttribute("style", widths.at(-1)!);
      widths.push(await chart.getAttribute("style"));
    }

    await page.goto(`${long.url}/dashboard`);
    const week = page.locator(".today-week__day").first();
    await expect(week).toBeVisible();
    const starts = [await week.getAttribute("data-date")];
    for (const nth of [1, 2, 3]) {
      await press(page, named(page, "dashboard.previousWeek"), nth);
      await expect(week).not.toHaveAttribute("data-date", starts.at(-1)!);
      starts.push(await week.getAttribute("data-date"));
    }
    expect(Date.parse(starts[0]!) - Date.parse(starts[3]!)).toBe(21 * 86_400_000);
  } finally {
    await long.stop();
  }
});
