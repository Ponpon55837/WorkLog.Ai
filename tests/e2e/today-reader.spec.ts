import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { tt, ttPattern } from "./helpers/i18n.js";

const roots: string[] = [];
const projectIds: string[] = [];
let sequence = 0;

/** A stream that never speaks, so that only the page's own reads are counted. */
async function quiet(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      readyState = 0;
      close(): void {}
    } as unknown as typeof EventSource;
  });
}

async function post<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.post(path, { data });
  expect(response.ok(), `${path}: ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

async function project(request: APIRequestContext, name: string): Promise<{ id: string; root: string }> {
  const root = mkdtempSync(join(tmpdir(), "today-reader-fictional-"));
  roots.push(root);
  const { id } = await post<{ id: string }>(request, "/api/projects", { name, rootPath: root });
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  projectIds.push(id);
  return { id, root };
}

async function finalize(
  request: APIRequestContext,
  root: string,
  title: string,
  extra: {
    summary?: string;
    decisions?: string[];
    nextSteps?: string[];
    gaps?: string[];
    contradicts?: string[];
    bare?: boolean;
    failed?: boolean;
  } = {},
): Promise<string> {
  const { session } = await post<{ session: { id: string } }>(request, "/api/work/finalize", {
    projectRoot: root,
    idempotencyKey: `reader-${root}-${sequence++}`,
    title,
    summary: extra.summary ?? "Fictional summary.",
    changedFiles: ["src/fictional.ts"],
    verification: { status: extra.failed ? "failed" : "passed", ...(extra.gaps ? { gaps: extra.gaps } : {}) },
    contradictedKnowledgeIds: extra.contradicts ?? [],
    workSummary: {
      outcomes: [`Outcome of ${title}`],
      scope: [],
      decisions: (extra.decisions ?? []).map((text) => ({ text, origin: "agent_autonomous" })),
      verification: [],
      nextSteps: extra.nextSteps ?? [],
    },
  });
  // A record from before the check was asked for, which no write of today produces.
  if (extra.bare) {
    const db = new DatabaseSync(process.env.WORK_INTELLIGENCE_E2E_DB!, { timeout: 5_000 });
    db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(session.id);
    db.close();
  }
  return session.id;
}

/** The reads that fill the reader, by the address the browser asks. */
const DETAIL_READS: readonly RegExp[] = [
  /^\/api\/sessions\/[^/?]+$/,
  /^\/api\/knowledge\/[^/]+\/history$/,
  /^\/api\/knowledge-pages$/,
  /^\/api\/outstanding-items$/,
  /^\/api\/reports\/synthesis-requests\/[^/]+$/,
  /^\/api\/backfill\/metadata-requests$/,
  /^\/api\/backfill\/metadata\/preview$/,
];

function detailReads(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    // The request list under the same path is the backfill page's; the reader asks for one request by id.
    if (url.pathname === "/api/backfill/metadata-requests" && !url.searchParams.has("requestId")) return;
    // The sidebar counts open items with a page of one.
    if (url.pathname === "/api/outstanding-items" && url.searchParams.get("pageSize") !== "10") return;
    if (request.method() === "GET" && DETAIL_READS.some((pattern) => pattern.test(url.pathname)))
      seen.push(url.pathname);
  });
  return seen;
}

const rows = (page: Page): Locator => page.getByTestId("attention-box").locator("[data-row]");
const rowButton = (page: Page, index: number): Locator => rows(page).nth(index).getByRole("button");
const reader = (page: Page): Locator => page.getByTestId("attention-reader");
const detail = (page: Page): Locator => page.getByTestId("attention-detail");
const confirm = (page: Page): Locator => reader(page).getByRole("button", { name: tt("common.confirm"), exact: true });

// The server is shared by the run: these records must not fill the lists the other files count.
test.afterAll(async ({ request }) => {
  for (const id of projectIds.splice(0))
    expect((await request.patch(`/api/projects/${id}`, { data: { status: "ignored" } })).ok()).toBeTruthy();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("reads out what each of the seven kinds points at, with one read each", async ({ page, request }) => {
  const { id, root } = await project(request, "Reader Kinds");
  const saved = await post<{ knowledge: { id: string } }>(request, "/api/knowledge", {
    projectRoot: root,
    idempotencyKey: `reader-rule-${root}`,
    kind: "gotcha",
    title: "Fictional rule",
    body: "Body of the fictional rule.",
    appliesTo: ["src/fictional.ts"],
  });
  await finalize(request, root, "Fictional source", {
    decisions: ["Use one fictional queue"],
    nextSteps: ["Try the fictional phone"],
    gaps: ["Not tried on a fictional phone"],
    contradicts: [saved.knowledge.id],
  });
  await finalize(request, root, "Fictional bare record", { bare: true });
  await post(request, "/api/knowledge-pages/update-requests", {
    projectRoot: root,
    slug: "fictional-page",
    title: "Fictional page",
    question: "How does the fictional queue work?",
  });
  await post(request, "/api/reports/synthesis-requests", { period: "week", projectId: id });
  await post(request, "/api/backfill/metadata-requests", { projectId: id });

  await quiet(page);
  const reads = detailReads(page);
  // A contradiction and a single open item also name the work behind them, which is its own read.
  const work = /^\/api\/sessions\//;
  const expected: ReadonlyArray<readonly [string, readonly RegExp[], readonly string[]]> = [
    ["decision", [work], ["Fictional summary.", "Not tried on a fictional phone"]],
    ["knowledge", [/\/history$/, work], ["Body of the fictional rule.", "Fictional source"]],
    ["knowledge_page", [/^\/api\/knowledge-pages$/], ["How does the fictional queue work?"]],
    ["outstanding", [/^\/api\/outstanding-items$/, work], ["Not tried on a fictional phone", "Fictional source"]],
    [
      "synthesis",
      [/synthesis-requests\//],
      [tt("attention.detail.synthesis", { from: "", to: "", count: 2 }).slice(-4)],
    ],
    ["backfill", [/metadata-requests$/], [tt("attention.detail.backfill", { count: 1 })]],
    ["metadata", [/preview$/], [tt("attention.detail.metadata", { count: 1 })]],
  ];
  for (const [kind, addresses, texts] of expected) {
    reads.length = 0;
    await page.goto(`/dashboard?attentionProject=${id}&attentionKind=${kind}`);
    await expect(rows(page), kind).toHaveCount(1);
    for (const text of texts) await expect(detail(page), kind).toContainText(text);
    await page.waitForLoadState("networkidle");
    expect(reads.length, `${kind}: ${reads.join()}`).toBe(addresses.length);
    for (const [index, address] of addresses.entries()) expect(reads[index], kind).toMatch(address);
    const result = await new AxeBuilder({ page }).include('[data-testid="attention-reader"]').analyze();
    expect(result.violations.map((violation) => `${kind} ${violation.id}: ${violation.nodes[0]?.html}`)).toEqual([]);
  }

  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=decision`);
  await detail(page)
    .getByRole("link", { name: tt("attention.detail.readSession", { title: "Fictional source" }) })
    .click();
  await expect(page).toHaveURL(/\/sessions\?.*session=/);
  await expect(page.getByTestId("verification-gaps")).toContainText("Not tried on a fictional phone");
});

test("counts every open item and leads to the rest", async ({ page, request }) => {
  const { id, root } = await project(request, "Reader Outstanding");
  await finalize(request, root, "Many steps", {
    nextSteps: Array.from({ length: 12 }, (_, index) => `Fictional step ${index}`),
  });
  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=outstanding`);
  await expect(detail(page).getByRole("listitem")).toHaveCount(10);
  const title = tt("attention.outstanding.more", { count: 12 });
  await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText(title);
  await expect(rows(page).first()).toContainText(title);
  await expect(
    detail(page).getByRole("link", { name: tt("attention.detail.toProjectOutstanding", { count: 12 }) }),
  ).toHaveAttribute("href", `/sessions/outstanding?itemProject=${id}`);
});

test("keeps the actions still while the content arrives, and a late answer stays with its own pointer @cross-browser", async ({
  page,
  request,
}) => {
  const { id, root } = await project(request, "Reader Order");
  for (const name of ["first", "second", "third"])
    await finalize(request, root, `Source ${name}`, {
      summary: `Summary of ${name}.`,
      decisions: [`Decision ${name}`],
    });
  await quiet(page);
  const held: Array<() => Promise<void>> = [];
  await page.route(/\/api\/sessions\/[^/?]+$/, (route) => void held.push(() => route.continue()));
  const reads = detailReads(page);
  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=decision`);
  await expect(rows(page)).toHaveCount(3);
  await expect.poll(() => held.length).toBe(1);
  await expect(detail(page)).toContainText(tt("attention.loadingShort"));
  const before = await confirm(page).boundingBox();

  await rowButton(page, 1).click();
  await expect.poll(() => held.length).toBe(2);
  const title = (await rowButton(page, 1).textContent())!;
  const shown = title.includes("second") ? "Summary of second." : "Summary of first.";
  await held[1]!();
  await expect(detail(page)).toContainText(shown);
  // Released after the answer that is on screen; the page may have given the read up by then.
  await held[0]!();
  await page.waitForLoadState("networkidle");
  await expect(detail(page)).toContainText(shown);
  await expect(detail(page)).not.toContainText("Summary of third.");
  expect(await confirm(page).boundingBox()).toEqual(before);
  // One read for each of the two pointers that were selected, none for the third.
  expect(reads.filter((path) => path.startsWith("/api/sessions/"))).toHaveLength(2);
});

test("a reminder put away late leaves the pointer opened meanwhile on screen @cross-browser", async ({
  page,
  request,
}) => {
  const { id, root } = await project(request, "Reader Late");
  for (const name of ["first", "second", "third"])
    await finalize(request, root, `Source ${name}`, { decisions: [`Decision ${name}`] });
  await quiet(page);
  let release = async (): Promise<void> => {};
  await page.route("**/api/attention/preferences", (route) => void (release = () => route.continue()));
  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=decision`);
  await expect(rows(page)).toHaveCount(3);
  const asked = page.waitForRequest("**/api/attention/preferences");
  await reader(page)
    .getByRole("button", { name: tt("attention.snooze"), exact: true })
    .click();
  await asked;
  await rowButton(page, 2).click();
  const opened = await reader(page).getByRole("heading", { level: 2 }).first().textContent();

  await release();
  await expect(page.getByText(tt("attention.preferenceSaved"))).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  await expect(reader(page).getByRole("heading", { level: 2 }).first()).toHaveText(opened!);
});

test("says when the content cannot be read, and the decision can still be settled", async ({ page, request }) => {
  const { id, root } = await project(request, "Reader Failure");
  await finalize(request, root, "Unreadable source", { decisions: ["Unreadable one", "Unreadable two"] });
  await quiet(page);
  let failing = true;
  await page.route(/\/api\/sessions\/[^/?]+$/, (route) =>
    failing
      ? route.fulfill({ status: 500, json: { error: { code: "INTERNAL_ERROR", message: "fictional" } } })
      : route.continue(),
  );
  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=decision`);
  const retry = detail(page).getByRole("button", { name: tt("common.retry"), exact: true });
  await expect(retry).toBeVisible();
  await expect(confirm(page)).toBeEnabled();
  await expect(reader(page).getByRole("button", { name: tt("knowledge.overturnDecision"), exact: true })).toBeEnabled();
  failing = false;
  await retry.click();
  await expect(detail(page)).toContainText("Fictional summary.");

  failing = true;
  await page.reload();
  await expect(retry).toBeVisible();
  await confirm(page).click();
  await expect(rows(page)).toHaveCount(1);
});

test("says so when the source is gone", async ({ page, request }) => {
  const { id, root } = await project(request, "Reader Gone");
  await finalize(request, root, "Gone source", { decisions: ["Gone decision"] });
  await quiet(page);
  await page.route(/\/api\/sessions\/[^/?]+$/, (route) =>
    route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: "fictional" } } }),
  );
  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=decision`);
  await expect(detail(page)).toContainText(tt("attention.detail.gone"));
});

test("puts the facts beside the text where the reader is wide, and after it where it is not", async ({
  page,
  request,
}) => {
  const { id, root } = await project(request, "Reader Columns");
  await finalize(request, root, "Column source", { decisions: ["Column decision"] });
  const facts = page.locator('[data-testid="attention-facts"]:visible');
  const rightmost = reader(page).getByRole("button", { name: tt("session.fullPage") });
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=decision`);
  await expect(facts).toHaveCount(1);
  expect((await facts.boundingBox())!.x).toBeGreaterThan(
    (await detail(page).boundingBox())!.x + (await detail(page).boundingBox())!.width,
  );
  // The toolbar spans the reader, so the facts begin beside the title and under the toolbar.
  const button = (await rightmost.boundingBox())!;
  const side = (await facts.boundingBox())!;
  expect(button.x + button.width).toBeGreaterThan(side.x + side.width);
  expect(side.y).toBeGreaterThan(button.y + button.height);
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(facts).toHaveCount(1);
  const narrow = (await facts.boundingBox())!;
  const text = (await detail(page).boundingBox())!;
  expect(narrow.y).toBeGreaterThanOrEqual(text.y + text.height);
});

/** Where the text column and the facts column of the record on screen begin and end. */
async function columnEdges(page: Page): Promise<number[]> {
  const head = page.locator(".workbench__reader .reader-head");
  const facts = page.locator(".workbench__reader dl:is(.record-facts, .attention-facts):visible");
  await expect(head).toBeVisible();
  await expect(facts).toHaveCount(1);
  const boxes = [(await head.boundingBox())!, (await facts.boundingBox())!];
  return boxes.flatMap(({ x, width }) => [x, x + width]);
}

for (const locale of ["zh-TW", "en-US"] as const) {
  test.describe(`one record read on two pages, ${locale}`, () => {
    test.use({ locale });
    test(`has the same columns on Today as among the waiting ones (${locale})`, async ({ page, request }) => {
      const { id, root } = await project(request, `Reader Edges ${locale}`);
      await finalize(request, root, "Edges source", { decisions: ["Edges decision"] });
      for (const width of [1024, 1280, 1440, 1800]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/dashboard?attentionProject=${id}&attentionKind=decision`);
        const today = await columnEdges(page);
        await page.goto(`/knowledge/candidates?project=${id}`);
        const waiting = await columnEdges(page);
        for (const [index, edge] of today.entries())
          expect
            .soft(
              Math.abs(edge - waiting[index]!),
              `${width}px, edge ${index}: ${today.join()} against ${waiting.join()}`,
            )
            .toBeLessThanOrEqual(1);
      }
    });
  });
}

test("settles knowledge and a single open item from the toolbar", async ({ page, request }) => {
  const { id, root } = await project(request, "Reader Settle");
  const saved = await post<{ knowledge: { id: string } }>(request, "/api/knowledge", {
    projectRoot: root,
    idempotencyKey: `reader-settle-${root}`,
    kind: "gotcha",
    title: "Doubted rule",
    body: "Body of the doubted rule.",
  });
  await finalize(request, root, "Settle source", {
    nextSteps: ["The only open step"],
    contradicts: [saved.knowledge.id],
  });
  const button = (name: Parameters<typeof tt>[0]) => reader(page).getByRole("button", { name: tt(name), exact: true });

  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=knowledge`);
  await button("attention.updateContent").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("textbox").first()).toHaveValue("Doubted rule");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await button("attention.stillHolds").click();
  await expect(rows(page)).toHaveCount(0);

  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=outstanding`);
  await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText("The only open step");
  await button("attention.markDone").click();
  await expect(rows(page)).toHaveCount(0);
  await page.getByRole("button", { name: tt("common.undo") }).click();
  await expect(rows(page)).toHaveCount(1);
});

test("shows doubted knowledge against the later work, and says what the one open item is", async ({
  page,
  request,
}) => {
  const { id, root } = await project(request, "Reader Compare");
  // Unique per run: a repeated run leaves the same words in the shared database.
  const mine = `The only thing left ${id.slice(0, 8)}`;
  const source = await finalize(request, root, "Where the rule came from", {
    nextSteps: [mine],
  });
  const saved = await post<{ knowledge: { id: string } }>(request, "/api/knowledge", {
    projectRoot: root,
    idempotencyKey: `reader-compare-${root}`,
    sessionId: source,
    kind: "gotcha",
    title: "Compared rule",
    body: "Body of the compared rule.",
    appliesTo: ["src/fictional.ts"],
  });
  await post(request, "/api/knowledge", {
    projectRoot: root,
    idempotencyKey: `reader-compare-changed-${root}`,
    kind: "gotcha",
    title: "Rule whose file changed",
    body: "Body of the other rule.",
    appliesTo: ["src/fictional.ts"],
  });
  await finalize(request, root, "Later work", {
    summary: "What the later work did.",
    contradicts: [saved.knowledge.id],
  });

  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=knowledge`);
  const changed = rows(page).filter({ hasText: "Rule whose file changed" });
  await expect(changed).toContainText(tt("attention.reasons.knowledgeStale"));
  await changed.getByRole("button").click();
  await expect(reader(page)).toContainText(
    `${tt("attention.detail.staleChanged", { when: tt("common.today") })} src/fictional.ts${tt("attention.detail.staleMayNotHold")}`,
  );
  await expect(detail(page).getByTestId("attention-later")).toContainText("What the later work did.");
  // No work saved it, so there is nothing to relate it to.
  await expect(detail(page).getByTestId("attention-related")).toHaveCount(0);
  const reported = rows(page).filter({ hasText: "Compared rule" });
  await expect(reported).toContainText(tt("attention.reasons.knowledgeReview"));
  await reported.getByRole("button").click();
  await expect(reader(page)).toContainText(
    tt("attention.detail.staleReported", { when: tt("common.today") }) + tt("common.sentenceEnd"),
  );
  await expect(detail(page).getByRole("heading", { level: 3 })).toHaveText([
    tt("attention.detail.written"),
    tt("attention.detail.laterWork"),
    tt("attention.detail.related"),
  ]);
  await expect(detail(page).getByTestId("attention-later")).toContainText("What the later work did.");
  await expect(reader(page).getByTestId("attention-facts").filter({ visible: true })).toContainText("src/fictional.ts");
  await detail(page)
    .getByTestId("attention-related")
    .getByRole("link", { name: /Where the rule came from/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`session=${source}`));

  // A second project, so that one of the two rows is not the one the reader has read.
  const other = await project(request, "Reader Compare Other");
  const theirs = `The other thing left ${other.id.slice(0, 8)}`;
  await finalize(request, other.root, "Other source", { nextSteps: [theirs] });
  await quiet(page);
  const asked: string[] = [];
  page.on("request", (sent) => {
    const url = new URL(sent.url());
    if (url.pathname === "/api/outstanding-items" && url.searchParams.get("pageSize") === "10")
      asked.push(url.searchParams.get("projectId") ?? "");
  });
  await page.goto("/dashboard?attentionKind=outstanding");
  const left = tt("attention.outstanding.leftToday");
  for (const text of [mine, theirs]) {
    const row = rows(page).filter({ hasText: text });
    await expect(row.getByRole("button")).toHaveText(text);
    await expect(row).toContainText(left);
  }
  await rows(page).filter({ hasText: mine }).getByRole("button").click();
  await expect(reader(page).getByRole("heading", { level: 2 })).toHaveText(mine);
  await expect(reader(page)).toContainText(left + tt("common.sentenceEnd"));
  await page.waitForLoadState("networkidle");
  // One read per project with one thing left: a row and the reader share it.
  expect(asked).toEqual(expect.arrayContaining([id, other.id]));
  expect(new Set(asked).size, asked.join()).toBe(asked.length);
});

test("says in a sentence that the work failed, and calls a rejected decision overturned", async ({ page, request }) => {
  const passed = await project(request, "Reader Passed");
  await finalize(request, passed.root, "Passed source", { decisions: ["Sound decision"], gaps: [] });
  const failed = await project(request, "Reader Failed");
  const sessionId = await finalize(request, failed.root, "Failed source", {
    decisions: ["Doubtful decision"],
    failed: true,
  });
  const sentence = tt("attention.detail.verificationFailed");

  await page.goto(`/dashboard?attentionProject=${passed.id}&attentionKind=decision`);
  await expect(reader(page).getByTestId("attention-gaps")).toContainText(tt("attention.detail.noGaps"));
  await expect(reader(page)).not.toContainText(sentence);

  await page.goto(`/dashboard?attentionProject=${failed.id}&attentionKind=decision`);
  await expect(reader(page).getByTestId("attention-gaps")).toContainText(sentence);
  await reader(page)
    .getByRole("button", { name: tt("knowledge.overturnDecision"), exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: tt("knowledge.overturnDecision"), exact: true })
    .click();
  await expect(rows(page)).toHaveCount(0);
  // The label sits in the record's folded decisions.
  await page.goto(`/sessions?project=${failed.id}&session=${sessionId}`);
  await expect(page.getByText(tt("status.decisionOverturned"), { exact: true }).first()).toBeAttached();
  await expect(page.getByText(tt("common.rejected"), { exact: true })).toHaveCount(0);
});

test("counts the reminders, and reads on into today's work, which has no place, and back", async ({
  page,
  request,
}) => {
  const { id, root } = await project(request, "Reader Sequence");
  await finalize(request, root, "Sequence source", { decisions: ["Sequence decision"] });
  await finalize(request, root, "Sequence other");
  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=decision`);
  const place = tt("attention.position", { index: 1, total: 1 });
  await expect(reader(page)).toContainText(place);
  await expect(page.locator('[data-testid="attention-facts"]:visible')).toContainText(tt("common.today"));

  const panel = page.getByTestId("ui-side-panel").or(page.locator(".ui-side-panel"));
  await reader(page)
    .getByRole("button", { name: tt("attention.next") })
    .click();
  const previous = panel.getByRole("button", { name: tt("session.previousK") });
  const next = panel.getByRole("button", { name: tt("session.nextJ") });
  // The two works finished today, the newest first: arrows lead through them and nothing says which one it is.
  await expect(panel).toContainText("Sequence other");
  await expect(panel).not.toContainText(ttPattern("attention.position"));
  await expect(previous).toBeEnabled();
  await page.keyboard.press("j");
  await expect(panel).toContainText("Sequence source");
  await expect(panel).not.toContainText(ttPattern("attention.position"));
  await expect(next).toBeDisabled();
  await page.keyboard.press("k");
  await expect(panel).toContainText("Sequence other");
  await previous.click();
  await expect(panel).toBeHidden();
  await expect(reader(page)).toContainText(place);
});

test("keeps the filters folded, says what they narrow to and clears it", async ({ page, request }) => {
  const { id, root } = await project(request, "Reader Filters");
  await finalize(request, root, "Filter source", { decisions: ["Filter decision"] });
  const box = page.getByTestId("attention-box");
  const note = page.getByTestId("attention-filtered");

  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=knowledge`);
  await expect(note).toContainText(tt("attention.kinds.knowledge"));
  await expect(box.getByRole("combobox")).toHaveCount(0);
  await expect(box.getByRole("button", { name: tt("attention.filtersOn") })).toHaveAttribute("aria-expanded", "false");
  await note.getByRole("button", { name: tt("common.clearFilters") }).click();
  await expect(note).toBeHidden();
  await expect(rows(page)).toHaveCount(1);
});

test("opens the list a decision stands in from the menu", async ({ page, request }) => {
  const { id, root } = await project(request, "Reader Menu");
  await finalize(request, root, "Menu source", { decisions: ["Menu decision"] });
  await page.goto(`/dashboard?attentionProject=${id}&attentionKind=decision`);
  await reader(page)
    .getByRole("button", { name: tt("attention.preferenceActions") })
    .click();
  await page.getByRole("menuitem", { name: tt("attention.detail.openDecisions") }).click();
  await expect(page).toHaveURL(/\/knowledge\/decisions\?.*decision=/);
});
