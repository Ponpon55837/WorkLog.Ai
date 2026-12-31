import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { encodeClaudeProjectDir } from "../../packages/shared/dist/agent-usage/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { tt, type MessageKey } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

/** Nothing, exactly what a list shows, one more, and many more. */
const SIZES = ["none", "full", "over", "many"] as const;
type Size = (typeof SIZES)[number];
type Sizes = Record<Size, number>;

const HOT_FILES: Sizes = { none: 0, full: 50, over: 51, many: 120 };
const NOTES: Sizes = { none: 0, full: 8, over: 9, many: 30 };
const GAPS: Sizes = { none: 0, full: 50, over: 51, many: 130 };
const USED: Sizes = { none: 0, full: 20, over: 21, many: 45 };
const LINKS: Sizes = { none: 0, full: 50, over: 51, many: 105 };
/** Saving a Knowledge is its first change. */
const CHANGES: Sizes = { none: 1, full: 100, over: 101, many: 520 };
/** Works that say they applied a Knowledge: each is a change of it too, so these have a Knowledge of their own. */
const REPORTS: Sizes = { none: 0, full: 100, over: 101, many: 230 };
/** Writing a Knowledge page is its first version. */
const VERSIONS: Sizes = { none: 1, full: 50, over: 51, many: 120 };
const LINKED_PROJECT = "Fictional linked quay";
const FILES_PER_WORK = 10;
const MINUTE = 60_000;

let server: OwnServer;
const projects = {} as Record<Size, { id: string; name: string; root: string }>;
const linked = {} as Record<Size, string>;
const knowledge = {} as Record<Size, string>;
const reported = {} as Record<Size, string>;
const pages = {} as Record<Size, string>;
let linkRoot = "";

const openStore = () =>
  new WorkIntelligenceStore(server.database, { backup: { directory: `${server.database}-backups` } });

function addProject(store: WorkIntelligenceStore, name: string): { id: string; name: string; root: string } {
  const root = join(dirname(server.database), name.replaceAll(" ", "-"));
  mkdirSync(root, { recursive: true });
  const { id } = store.addProject(name, root);
  store.updateProject(id, { status: "tracked" });
  return { id, name, root };
}

function changeKnowledge(store: WorkIntelligenceStore, id: string, at: number): void {
  const saved = store.updateKnowledge(
    { projectRoot: linkRoot, knowledgeId: id, body: `Made-up wording ${at}.` },
    "agent",
  );
  if (saved.outcome !== "knowledge_updated") throw new Error(`Could not change it: ${saved.outcome}.`);
}

function addKnowledge(store: WorkIntelligenceStore, name: string): string {
  const saved = store.recordKnowledge(
    {
      projectRoot: linkRoot,
      idempotencyKey: `list-totals-${name}`,
      kind: "pattern",
      title: `Fictional ${name}`,
      body: "A made-up rule about the tide.",
    },
    "agent",
  );
  if (!("knowledge" in saved)) throw new Error(`Could not save a Knowledge: ${saved.outcome}.`);
  return saved.knowledge.id;
}

/** A Knowledge page saved so many times. */
function writePage(store: WorkIntelligenceStore, slug: string, source: string, versions: number): string {
  store.requestKnowledgePageUpdate({ projectRoot: linkRoot, slug, title: slug, question: "How does the tide run?" });
  const sections = (at: number) => [
    { heading: "Tide", content: `Made-up tide note ${at}.`, sourceSessionIds: [source] },
  ];
  const saved = store.saveKnowledgePage({
    projectRoot: linkRoot,
    slug,
    idempotencyKey: `list-totals-${slug}`,
    sections: sections(1),
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(`Could not save ${slug}: ${saved.outcome}.`);
  for (let at = 2; at <= versions; at += 1) {
    const edited = store.updateKnowledgePage({ pageId: saved.page.id, sections: sections(at) });
    if (edited.outcome !== "knowledge_page_updated") throw new Error(`Could not edit ${slug}: ${edited.outcome}.`);
  }
  return saved.page.id;
}

/** Conversations of an Agent about one project, each with a tool only it used. */
function writeConversations(root: string, count: number): void {
  const folder = join(dirname(server.database), "home", ".claude", "projects", encodeClaudeProjectDir(root));
  mkdirSync(folder, { recursive: true });
  for (let at = 0; at < count; at += 1) {
    const sessionId = randomUUID();
    const line = {
      type: "assistant",
      sessionId,
      timestamp: new Date(Date.now() - (at + 1) * MINUTE).toISOString(),
      cwd: root,
      message: {
        id: `msg-${sessionId}`,
        role: "assistant",
        content: [{ type: "tool_use", id: `use-${sessionId}`, name: `FictionalTool${at}`, input: {} }],
        usage: { input_tokens: 10 + at, output_tokens: 1 },
      },
    };
    writeFileSync(join(folder, `${sessionId}.jsonl`), `${JSON.stringify(line)}\n`);
  }
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startOwnServer("list-totals");
  const store = openStore();
  let serial = 0;
  const record = (root: string, title: string, more: object): string => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `list-totals-${serial++}`,
      title,
      summary: `Fictional summary of ${title}.`,
      completedAt: new Date(Date.now() - serial * 1_000).toISOString(),
      ...more,
    });
    if (saved.outcome !== "finalized") throw new Error(`Could not save ${title}: ${saved.outcome}.`);
    return saved.session.id;
  };
  const whole = { changedFiles: ["docks/pier.md"], verification: { status: "passed" } };
  try {
    for (const size of SIZES) {
      const project = addProject(store, `Fictional ${size} quay`);
      projects[size] = project;
      const files = Array.from({ length: HOT_FILES[size] }, (_, at) => `docks/plank-${at}.md`);
      for (let at = 0; at < files.length; at += FILES_PER_WORK)
        record(project.root, `Plank round ${at}`, { ...whole, changedFiles: files.slice(at, at + FILES_PER_WORK) });
      if (NOTES[size] > 0)
        record(project.root, "Harbour notes", {
          changedFiles: files.slice(0, 1),
          verification: { status: "passed" },
          events: Array.from({ length: NOTES[size] }, (_, at) => ({ type: "note", summary: `Fictional note ${at}` })),
        });
      for (let at = 0; at < GAPS[size]; at += 1) record(project.root, `Unfinished rope ${at}`, {});
      writeConversations(project.root, USED[size]);
    }

    const { root } = addProject(store, LINKED_PROJECT);
    linkRoot = root;
    const others = Array.from({ length: LINKS.many }, (_, at) => record(root, `Mooring ${at}`, whole));
    for (const size of SIZES) {
      linked[size] = record(root, `Linked ${size}`, whole);
      for (const relatedSessionId of others.slice(0, LINKS[size]))
        store.linkSessions({ sessionId: linked[size], relatedSessionId, relation: "related", linked: true }, "agent");
      knowledge[size] = addKnowledge(store, `tide-rule-${size}`);
      reported[size] = addKnowledge(store, `reported-rule-${size}`);
      for (let at = 1; at < CHANGES[size]; at += 1) changeKnowledge(store, knowledge[size], at);
      pages[size] = writePage(store, `tide-${size}`, linked[size], VERSIONS[size]);
    }
    for (let at = 0; at < REPORTS.many; at += 1)
      record(root, `Tide round ${at}`, {
        ...whole,
        appliedKnowledgeIds: SIZES.filter((size) => at < REPORTS[size]).map((size) => reported[size]),
      });
  } finally {
    store.close();
  }
});
test.afterAll(() => server?.stop());

const count = (value: number) => value.toLocaleString("en-US");
const shownOf = (shown: number, total: number) => tt("attention.shownOf", { shown: count(shown), count: count(total) });

async function read<Answer>(page: Page, path: string): Promise<Answer> {
  const answer = await page.request.get(`${server.url}/api/${path}`);
  expect(answer.ok(), path).toBe(true);
  return (await answer.json()) as Answer;
}

/** A list that says beside itself how many there are, only when it shows a part of them. */
async function expectListed(
  page: Page,
  {
    note,
    words,
    heading,
    shown,
    total,
  }: { note: string; words: MessageKey; heading: Locator; shown: number; total: number },
): Promise<void> {
  if (total > 0) await expect(heading).toContainText(count(total));
  if (total > shown)
    await expect(page.getByTestId(note)).toHaveText(tt(words, { shown: count(shown), count: count(total) }));
  else await expect(page.getByTestId(note)).toHaveCount(0);
}

async function scanGaps(page: Page, size: Size): Promise<void> {
  await page.goto(`${server.url}/projects/backfill?project=${projects[size].id}`);
  await page.getByRole("button", { name: tt("projects.scanMetadataGaps") }).click();
  await expect(page.getByRole("button", { name: tt("projects.rescan") })).toBeEnabled();
}

for (const size of SIZES) {
  test(`the most changed files say how many there are: ${size}`, async ({ page }) => {
    const { items, total } = await read<{ items: unknown[]; total: number }>(
      page,
      `insights/hotspots?projectId=${projects[size].id}&limit=50`,
    );
    expect(total).toBe(HOT_FILES[size]);
    await page.goto(`${server.url}/graph/hotspots?project=${projects[size].id}`);
    const board = page.getByTestId("graph-hotspots");
    if (total > 0) await expect(board.getByTestId("hotspot").first()).toBeVisible();
    else await expect(board).toContainText(tt("graph.noHotspotsInThisPeriod"));
    await expectListed(page, {
      note: "hotspots-listed",
      words: "graph.hotspotsListed",
      heading: board.locator(".ui-counter").first(),
      shown: items.length,
      total,
    });
  });

  test(`the notes of a report say how many there are: ${size}`, async ({ page }) => {
    const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/reports");
    await page.goto(`${server.url}/reports/risks?project=${projects[size].id}`);
    const { notes } = (await (await answered).json()) as { notes: { total: number; items: unknown[] } };
    expect(notes.total).toBe(NOTES[size]);
    const heading = page.locator("summary", { hasText: tt("reports.eventNotes") });
    if (notes.total > 0) await heading.click();
    await expectListed(page, {
      note: "report-notes-listed",
      words: "reports.notesListed",
      heading,
      shown: notes.items.length,
      total: notes.total,
    });
  });

  test(`the works to fill in say how many there are: ${size}`, async ({ page }) => {
    const { items, totals } = await read<{ items: unknown[]; totals: { needsBackfill: number } }>(
      page,
      `backfill/metadata/preview?limit=50&projectRoot=${encodeURIComponent(projects[size].root)}`,
    );
    expect(totals.needsBackfill).toBe(GAPS[size]);
    await scanGaps(page, size);
    await expectListed(page, {
      note: "backfill-listed",
      words: "projects.backfillListed",
      heading: page.locator(".ui-box-title", { hasText: tt("projects.sessionsThatNeedBackfill") }),
      shown: items.length,
      total: totals.needsBackfill,
    });
  });

  test(`the conversations and tools of a scan say how many there are: ${size}`, async ({ page }) => {
    await page.goto(`${server.url}/usage`);
    const picker = page.getByTestId("usage-picker");
    await picker.locator("summary").first().click();
    // The project saved last is the one chosen first.
    for (const name of [LINKED_PROJECT, projects[size].name])
      await picker.getByRole("checkbox", { name, exact: true }).click();
    const answered = page.waitForResponse((response) => response.url().endsWith("/api/usage/scan"));
    await page.getByTestId("usage-scan").click();
    const { sessions, otherTools } = (await (await answered).json()) as Record<
      "sessions" | "otherTools",
      { total: number; items: unknown[] }
    >;
    expect([sessions.total, otherTools.total]).toEqual([USED[size], USED[size]]);
    for (const [answer, note, words, title] of [
      [sessions, "usage-sessions-listed", "usage.sessionsListed", "usage.sessionsTitle"],
      [otherTools, "usage-other-tools-listed", "usage.otherToolsListed", "usage.otherTools"],
    ] as const) {
      const heading = page.locator("summary", { hasText: tt(title) });
      if (answer.total > 0) await heading.click();
      await expectListed(page, { note, words, heading, shown: answer.items.length, total: answer.total });
    }
  });

  test(`the works linked to one say how many there are, and grow: ${size}`, async ({ page }) => {
    const { total } = await read<{ total: number }>(page, `sessions/${linked[size]}/links`);
    expect(total).toBe(LINKS[size]);
    await page.goto(`${server.url}/sessions?session=${linked[size]}`);
    const links = page.getByTestId("session-links");
    const heading = links.locator("summary");
    await expect(heading).toContainText(count(total));
    await heading.click();
    const more = page.getByTestId("session-links-more");
    for (let shown = LINKS.full; shown < total; shown += LINKS.full) {
      await expect(page.getByTestId("session-links-shown")).toHaveText(shownOf(shown, total));
      await expect(heading).toContainText(count(total));
      await more.click();
    }
    await expect(more).toHaveCount(0);
    await expect(heading).toContainText(count(total));
  });

  test(`the changes of a Knowledge say how many there are: ${size}`, async ({ page }) => {
    await page.goto(`${server.url}/knowledge/list?knowledge=${knowledge[size]}`);
    const heading = page.locator('[data-section="history"] > summary');
    await expect(heading).toContainText(count(CHANGES[size]));
    await heading.click();
    await expect(page.locator('[data-section="history"] [data-history-id]')).toHaveCount(
      Math.min(CHANGES[size], CHANGES.full),
    );
    if (CHANGES[size] > CHANGES.full)
      await expect(page.getByTestId("knowledge-history-shown")).toHaveText(shownOf(CHANGES.full, CHANGES[size]));
    else await expect(page.getByTestId("knowledge-history-more")).toHaveCount(0);
  });

  test(`the reports on a Knowledge say how many there are, and grow: ${size}`, async ({ page }) => {
    const total = REPORTS[size];
    await page.goto(`${server.url}/knowledge/list?knowledge=${reported[size]}`);
    await expect(page.locator('[data-section="history"] > summary')).toBeVisible();
    const section = page.locator('[data-section="feedback"]');
    if (total === 0) return expect(section).toHaveCount(0);
    const heading = section.locator("summary");
    await expect(heading).toContainText(count(total));
    await heading.click();
    const rows = page.getByTestId("knowledge-feedback").getByRole("listitem");
    const more = page.getByTestId("knowledge-feedback-more");
    for (let shown = REPORTS.full; shown < total; shown += REPORTS.full) {
      await expect(page.getByTestId("knowledge-feedback-shown")).toHaveText(shownOf(shown, total));
      await more.focus();
      await page.keyboard.press("Enter");
      await expect(rows.nth(shown)).toBeFocused();
      await expect(heading).toContainText(count(total));
    }
    await expect(rows).toHaveCount(total);
    await expect(more).toHaveCount(0);
  });

  test(`the versions of a Knowledge page say how many there are, and grow: ${size}`, async ({ page }) => {
    const total = VERSIONS[size];
    const answer = await read<{ total: number }>(page, `knowledge-pages/${pages[size]}/versions`);
    expect(answer.total).toBe(total);
    await page.goto(`${server.url}/knowledge/pages?knowledgePage=${pages[size]}`);
    const history = page.getByTestId("knowledge-page-history");
    const heading = history.locator("summary");
    await expect(heading).toContainText(count(total));
    await heading.click();
    const more = page.getByTestId("knowledge-page-versions-more");
    for (let shown = VERSIONS.full; shown < total; shown += VERSIONS.full) {
      await expect(page.getByTestId("knowledge-page-versions-shown")).toHaveText(shownOf(shown, total));
      await more.focus();
      await page.keyboard.press("Enter");
      await expect(history.locator("[data-version-id]").nth(shown)).toBeFocused();
      await expect(heading).toContainText(count(total));
    }
    await expect(history.locator("[data-version-id]")).toHaveCount(total);
    await expect(more).toHaveCount(0);
  });
}

test("the changes of a Knowledge grow to 500 under one total, and another tab's change moves it @cross-browser", async ({
  page,
}) => {
  await page.goto(`${server.url}/knowledge/list?knowledge=${knowledge.many}`);
  const heading = page.locator('[data-section="history"] > summary');
  await heading.click();
  const rows = page.locator('[data-section="history"] [data-history-id]');
  const shown = page.getByTestId("knowledge-history-shown");
  for (let at = 100; at < 500; at += 100) {
    await expect(shown).toHaveText(shownOf(at, CHANGES.many));
    await page.getByTestId("knowledge-history-more").focus();
    await page.keyboard.press("Enter");
    await expect(rows).toHaveCount(at + 100);
    await expect(rows.nth(at)).toBeFocused();
    await expect(heading).toContainText(count(CHANGES.many));
  }
  await expect(shown).toHaveText(shownOf(500, CHANGES.many));

  const store = openStore();
  changeKnowledge(store, knowledge.many, CHANGES.many);
  store.close();
  await expect(heading).toContainText(count(CHANGES.many + 1));
  await expect(shown).toContainText(count(CHANGES.many + 1));
});

for (const width of [1440, 390])
  test(`the notes of a report start where the sentence below them does at ${width} px @cross-browser`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${server.url}/reports/risks?project=${projects.many.id}`);
    const notes = page.getByTestId("report-event-notes");
    await notes.locator("summary").click();
    const start = (inside: Locator) =>
      inside.evaluate(
        (node) => node.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(node).paddingLeft),
      );
    const sentence = await start(page.getByTestId("report-notes-listed"));
    const frame = await notes.evaluate((node) => node.getBoundingClientRect().left);
    expect(sentence).toBeGreaterThan(frame + 8);
    expect(await start(notes.locator(".ui-box-row").first())).toBe(sentence);
  });

test("an answer for the project left behind does not change the number of the one chosen @cross-browser", async ({
  page,
}) => {
  let letGo = (): void => undefined;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  await page.route(
    (url) => url.pathname === "/api/insights/hotspots" && url.searchParams.get("projectId") === projects.many.id,
    async (route) => {
      await held;
      await route.continue().catch(() => undefined);
    },
  );
  const asked = page.waitForRequest((request) => request.url().includes(projects.many.id));
  await page.goto(`${server.url}/graph/hotspots?project=${projects.many.id}`);
  await asked;
  await page.getByTestId("graph-hotspots").waitFor();
  await page.evaluate((id) => {
    history.pushState(history.state, "", `/graph/hotspots?project=${id}`);
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  }, projects.over.id);
  const note = page.getByTestId("hotspots-listed");
  const words = tt("graph.hotspotsListed", { shown: 50, count: HOT_FILES.over });
  await expect(note).toHaveText(words);
  letGo();
  await page.waitForLoadState("networkidle");
  await expect(note).toHaveText(words);
});

test("a total nobody told is not said, and is not 0", async ({ page }) => {
  await page.route(
    (url) => url.pathname === "/api/insights/hotspots",
    async (route) => {
      const response = await route.fetch();
      const { total: _total, ...answer } = (await response.json()) as { total: number };
      await route.fulfill({ response, json: answer });
    },
  );
  await page.goto(`${server.url}/graph/hotspots?project=${projects.many.id}`);
  const board = page.getByTestId("graph-hotspots");
  await expect(board.getByTestId("hotspot").first()).toBeVisible();
  await expect(page.getByTestId("hotspots-listed")).toHaveCount(0);
  await expect(board.locator(".ui-counter")).toHaveCount(0);
});

test("on a phone the sentence beside a list is read whole @cross-browser", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const readWhole = async (testId: string) => {
    const note = page.getByTestId(testId);
    await expect(note).toBeVisible();
    const clipped = await note.evaluate(
      (element) => element.scrollWidth > element.clientWidth || element.getBoundingClientRect().right > innerWidth,
    );
    expect(clipped, testId).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  };
  await page.goto(`${server.url}/graph/hotspots?project=${projects.many.id}`);
  await readWhole("hotspots-listed");
  await expect(page.getByTestId("hotspot").first()).toBeInViewport();
  await scanGaps(page, "many");
  await readWhole("backfill-listed");
});
