// The decisions the user made and what became of each: every number and state on screen is the server's own.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { filterSelect } from "./helpers/filter-select.js";
import { textIn, tt, type MessageKey } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

const LEFT = "匯出檔的欄位還沒換成分";
const DECISION = "金額一律用分儲存";
const CLOSER = "匯出檔改用分";
const RULE = "錯誤訊息寫清楚怎麼修";
const UNMARKED = "按鈕排成兩欄";
const MANY = 1_000;
const STATES = { open: "open", unknown: "unknown", done: "done", not_needed: "notNeeded", rule: "rule" } as const;

type Decisions = NonNullable<Parameters<WorkIntelligenceStore["finalizeSession"]>[0]["workSummary"]>["decisions"];
type Work = { title: string; decisions?: Decisions; nextSteps?: string[]; closes?: string[]; failed?: true };
type Project = { id: string; root: string };
type Answer = {
  total: number;
  items: { text: string; followUp?: { state: string } }[];
  followUpCounts: Record<keyof typeof STATES | "doneSelfReported", number>;
  unspecifiedOriginCount: number;
};

const roots: string[] = [];
let server: OwnServer;
let empty: OwnServer;
let many: Project;

function withStore<T>(task: (store: WorkIntelligenceStore) => T): T {
  const store = new WorkIntelligenceStore(server.database, { backup: { directory: `${server.database}-backups` } });
  try {
    return task(store);
  } finally {
    store.close();
  }
}

function addProject(name: string): Project {
  const root = mkdtempSync(join(tmpdir(), "decisions-fictional-"));
  roots.push(root);
  return withStore((store) => {
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return { id, root };
  });
}

let minute = 0;
function save(store: WorkIntelligenceStore, { root }: Project, work: Work): string {
  minute += 1;
  const saved = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `user-decisions-${minute}`,
    title: work.title,
    summary: "虛構示範。",
    changedFiles: [],
    completedAt: new Date(Date.UTC(2026, 0, 5, 0, minute)).toISOString(),
    verification: { status: work.failed ? "failed" : "passed" },
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: work.decisions ?? [],
      verification: [],
      nextSteps: work.nextSteps ?? [],
    },
    resolvedOutstandingItemIds: work.closes ?? [],
  });
  if (saved.outcome !== "finalized") throw new Error(saved.outcome);
  return saved.session.id;
}

const left = (text: string, nextStep = 0) => ({
  text,
  origin: "user_requested" as const,
  places: [{ place: "src/export.ts", nextStep }],
});
const settled = (text: string) => ({ text, origin: "user_requested" as const, places: [{ place: "src/export.ts" }] });
const rule = (text: string) => ({ ...settled(text), rule: true as const });

function listedAs(store: WorkIntelligenceStore, project: Project, status: "completed" | "not_needed"): string[] {
  const listed = store.listOutstandingItems({ projectId: project.id, status });
  return "items" in listed ? listed.items.map(({ text }) => text) : [];
}

function itemOf(store: WorkIntelligenceStore, project: Project, text: string): string {
  const listed = store.listOutstandingItems({ projectId: project.id });
  if (!("items" in listed)) throw new Error("Expected the open items.");
  return listed.items.find((item) => item.text === text)!.id;
}

/** One decision of every state, and one that does not say who made it. */
function seedOfEach(name: string): Project {
  const project = addProject(name);
  withStore((store) => {
    save(store, project, {
      title: "訂單匯出",
      decisions: [
        left(DECISION),
        settled("匯出檔檔名帶日期"),
        rule(RULE),
        { text: "舊檔案先留著", origin: "user_requested" },
        UNMARKED,
        left("運費另外算", 1),
      ],
      nextSteps: [LEFT, "看要不要改運費"],
    });
    store.updateOutstandingItemStatus(itemOf(store, project, "看要不要改運費"), "not_needed", "web");
  });
  return project;
}

const listOf = (project: Project, state = "open") =>
  `${server.url}/sessions/outstanding?show=decisions&decisionProject=${project.id}&decisionState=${state}`;
const rows = (page: Page) => page.getByTestId("user-decision");
const reader = (page: Page) => page.getByTestId("user-decision-reader");
const stateMenu = (page: Page) => filterSelect(page.getByTestId("user-decisions-box"), tt("common.status"));
const subjectMenu = (page: Page) => filterSelect(page, tt("followUp.show"));
const count = (value: number) => value.toLocaleString("en-US");

/** The start of a one-line text that its box shows: what is under the ellipsis or past the edge is not read. */
function shownStart(line: Locator): Promise<string> {
  return line.evaluate((box) => {
    const text = box.firstChild as Text;
    const edge = box.getBoundingClientRect().right - parseFloat(getComputedStyle(box).fontSize);
    const range = document.createRange();
    let end = 0;
    for (; end < text.length; end += 1) {
      range.setStart(text, end);
      range.setEnd(text, end + 1);
      if (range.getBoundingClientRect().right > edge) break;
    }
    return text.data.slice(0, end);
  });
}

async function answerOf(page: Page, project: Project, query = ""): Promise<Answer> {
  const url = `${server.url}/api/session-decisions?projectId=${project.id}&status=all&origin=user_requested&limit=200`;
  return (await (await page.request.get(url + query)).json()) as Answer;
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  [server, empty] = await Promise.all([startOwnServer("user-decisions"), startOwnServer("no-decisions")]);
  many = addProject("Long shop");
  withStore((store) => {
    for (let at = 0; at < MANY; at += 20)
      save(store, many, {
        title: `舊紀錄 ${at}`,
        decisions: Array.from({ length: 20 }, (_, n) =>
          at + n < 60
            ? settled(`規則編號 ${at + n}`)
            : { text: `規則編號 ${at + n}`, origin: "user_requested" as const },
        ),
      });
  });
});
test.afterAll(async () => {
  await Promise.all([server?.stop(), empty?.stop()]);
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

for (const width of [1440, 390])
  test(`${width}px: a decision goes from open to done to unknown on the page left open @cross-browser`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const project = addProject(`Cedar Shop ${width}`);
    withStore((store) => save(store, project, { title: "訂單匯出", decisions: [left(DECISION)], nextSteps: [LEFT] }));
    await page.goto(listOf(project, "all"));
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText(tt("followUp.left", { count: 1, text: LEFT }));

    const closer = withStore((store) =>
      save(store, project, { title: CLOSER, closes: [itemOf(store, project, LEFT)] }),
    );
    await expect(rows(page)).toContainText(tt("followUp.closedBy", { title: CLOSER }));
    expect((await answerOf(page, project)).items[0]!.followUp!.state).toBe("done");

    withStore((store) => store.setSessionVoid({ sessionId: closer, voided: true, reason: "虛構示範" }));
    await expect(rows(page)).toContainText(tt("followUp.why.voided", { title: CLOSER }));
    expect((await answerOf(page, project)).items[0]!.followUp!.state).toBe("unknown");
  });

test("the numbers of the menu are the server's, add up to all of them, and each state lists as many", async ({
  page,
}) => {
  const project = seedOfEach("Counted shop");
  await page.goto(listOf(project));
  const { followUpCounts, unspecifiedOriginCount } = await answerOf(page, project);
  const all = Object.keys(STATES).reduce((sum, state) => sum + followUpCounts[state as keyof typeof STATES], 0);
  expect(all).toBe(5);
  expect(unspecifiedOriginCount).toBe(1);
  await expect(stateMenu(page).locator("option")).toHaveText([
    ...Object.entries(STATES).map(([state, key]) =>
      state === "done"
        ? tt("followUp.doneCount", {
            state: tt("followUp.done"),
            count: followUpCounts.done,
            said: followUpCounts.doneSelfReported,
          })
        : tt("followUp.stateCount", {
            state: tt(`followUp.${key}` as MessageKey),
            count: followUpCounts[state as keyof typeof STATES],
          }),
    ),
    tt("followUp.stateCount", { state: tt("followUp.all"), count: all }),
    new RegExp(` ${unspecifiedOriginCount}$`),
  ]);
  for (const state of Object.keys(STATES) as (keyof typeof STATES)[]) {
    await stateMenu(page).selectOption(state);
    await expect(rows(page)).toHaveCount(followUpCounts[state]);
    const { items } = await answerOf(page, project, `&followUp=${state}`);
    for (const { text } of items) await expect(rows(page).filter({ hasText: text })).toHaveCount(1);
  }
  await stateMenu(page).selectOption("unspecified");
  await expect(rows(page)).toHaveCount(unspecifiedOriginCount);
  await page.reload();
  await expect(rows(page).filter({ hasText: UNMARKED })).toHaveCount(1);
});

test("a thousand decisions load to 500, the total stands, and another state starts at the top", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(listOf(many, "unknown"));
  const total = (await answerOf(page, many)).followUpCounts.unknown;
  expect(total).toBe(MANY - 60);
  const shown = page.getByTestId("user-decisions-shown");
  const more = page.getByTestId("user-decisions-more");
  for (let at = 50; at <= 500; at += 50) {
    await expect(shown).toContainText(tt("attention.shownOf", { shown: count(at), count: count(total) }));
    await expect(rows(page)).toHaveCount(at);
    if (at < 500) await more.click();
  }
  await expect(more).toHaveCount(0);
  await expect(page.getByTestId("user-decisions-capped")).toBeVisible();
  const texts = await rows(page).evaluateAll((all) => all.map((row) => row.getAttribute("data-decision-id")));
  expect(new Set(texts).size).toBe(500);

  await rows(page).last().scrollIntoViewIfNeeded();
  await stateMenu(page).selectOption("done");
  await expect(rows(page)).toHaveCount(50);
  await expect(rows(page).first()).toBeInViewport();
});

test("nothing found, a failed read and no decision at all are three pages @cross-browser", async ({ page }) => {
  const project = addProject("Quiet shop");
  await page.goto(listOf(project));
  const none = page.getByTestId("user-decisions-empty");
  await expect(none).toContainText(tt("followUp.empty.filtered"));
  await expect(none.getByRole("button", { name: tt("common.clearFilters") })).toBeVisible();

  await page.goto(`${empty.url}/sessions/outstanding?show=decisions`);
  await expect(none).toContainText(tt("followUp.empty.all"));
  await expect(none).toContainText(tt("followUp.empty.allNote"));

  await page.route("**/api/session-decisions?*", (route) => route.fulfill({ status: 500, json: {} }));
  await page.reload();
  const failed = page.getByTestId("user-decisions-error");
  await expect(failed).toBeVisible({ timeout: 20_000 });
  await expect(none).toHaveCount(0);
  await page.unroute("**/api/session-decisions?*");
  await failed.getByRole("button", { name: tt("common.retry") }).click();
  await expect(none).toContainText(tt("followUp.empty.all"));
});

test("the list is used from the keyboard and the focus is never lost @cross-browser", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const project = addProject("Keyed shop");
  withStore((store) =>
    save(store, project, {
      title: "訂單匯出",
      decisions: [left("第一個決定"), left("第二個決定"), left("第三個決定")],
      nextSteps: [LEFT],
    }),
  );
  await page.goto(`${server.url}/sessions/outstanding?itemProject=${project.id}&decisionProject=${project.id}`);
  await expect(page.getByTestId("outstanding-item")).toHaveCount(1);
  await subjectMenu(page).focus();
  await subjectMenu(page).selectOption("decisions");
  await expect(rows(page)).toHaveCount(3);
  await expect(subjectMenu(page)).toBeFocused();
  await expect(page.getByRole("searchbox", { name: tt("outstanding.searchItems") })).toHaveCount(0);

  await stateMenu(page).focus();
  await stateMenu(page).selectOption("all");
  await expect(stateMenu(page)).toBeFocused();
  await expect(rows(page)).toHaveCount(3);

  const next = reader(page).getByRole("button", { name: tt("followUp.next") });
  const previous = reader(page).getByRole("button", { name: tt("followUp.previous") });
  const title = reader(page).getByRole("heading", { level: 2 });
  const first = await title.textContent();
  await expect(reader(page)).toContainText(tt("attention.position", { index: 1, total: 3 }));
  await next.focus();
  await page.keyboard.press("Enter");
  await expect(title).not.toHaveText(first!);
  await expect(reader(page)).toContainText(tt("attention.position", { index: 2, total: 3 }));
  await page.keyboard.press("Enter");
  await expect(next).toBeDisabled();
  await expect(previous).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(title).toHaveText(first!);
  await expect(next).toBeFocused();

  await subjectMenu(page).selectOption("items");
  await expect(page.getByTestId("outstanding-item")).toHaveCount(1);
  await expect(subjectMenu(page)).toBeFocused();
  await page.getByRole("button", { name: tt("outstanding.selectItems") }).click();
  await page.getByRole("checkbox", { name: tt("outstanding.selectOpenItem", { text: LEFT }) }).check();
  await expect(page.getByRole("button", { name: tt("outstanding.markDone"), exact: true })).toBeVisible();
});

test("on a phone a decision and an open item are read in place of the list, and back leads to it @cross-browser", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const project = addProject("Pocket shop");
  withStore((store) => save(store, project, { title: "訂單匯出", decisions: [left(DECISION)], nextSteps: [LEFT] }));
  const items = `${server.url}/sessions/outstanding?itemProject=${project.id}`;
  for (const [address, row, read] of [
    [listOf(project), "user-decision", "user-decision-reader"],
    [items, "outstanding-item", "outstanding-reader"],
  ] as const) {
    await page.goto(address);
    await page.getByTestId(row).getByRole("button").first().click();
    await expect(page.getByTestId(read)).toBeVisible();
    await expect(page.getByTestId(row)).toBeHidden();
    await page.getByRole("button", { name: tt("session.backToList") }).click();
    await expect(page.getByTestId(read)).toHaveCount(0);
    await expect(page.getByTestId(row)).toBeInViewport();
  }
});

test("another tab closes the open item and this one shows it when it is looked at again @cross-browser", async ({
  page,
  context,
}) => {
  const project = addProject("Two tabs shop");
  withStore((store) => save(store, project, { title: "訂單匯出", decisions: [left(DECISION)], nextSteps: [LEFT] }));
  await page.goto(listOf(project, "all"));
  await expect(rows(page)).toContainText(LEFT);

  const other = await context.newPage();
  await other.goto(`${server.url}/sessions/outstanding?itemProject=${project.id}`);
  await other.getByTestId("outstanding-item").click();
  await other.getByRole("button", { name: tt("outstanding.markDoneAction"), exact: true }).click();
  await expect(other.getByTestId("outstanding-item")).toHaveCount(0);

  await page.bringToFront();
  await expect(rows(page)).not.toContainText(LEFT);
  await expect(rows(page).getByRole("img", { name: tt("followUp.done") })).toBeVisible();
});

test("a slow answer of one state never replaces the state chosen after it", async ({ page }) => {
  const project = seedOfEach("Quick shop");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/session-decisions?*followUp=unknown*", async (route) => {
    await held;
    await route.continue().catch(() => undefined);
  });
  await page.goto(listOf(project));
  await expect(rows(page)).toContainText(DECISION);
  const asked = page.waitForRequest(/followUp=unknown/);
  await stateMenu(page).selectOption("unknown");
  await asked;
  await stateMenu(page).selectOption("rule");
  await expect(rows(page)).toContainText(RULE);
  release();
  await page.waitForTimeout(500);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText(RULE);
});

test("a decision whose state was not read is listed as the others are and cannot be told", async ({ page }) => {
  const project = seedOfEach("Unread shop");
  await page.route("**/api/session-decisions?*", async (route) => {
    const response = await route.fetch();
    const answer = (await response.json()) as Answer;
    for (const item of answer.items) if (item.text === DECISION) delete item.followUp;
    await route.fulfill({ response, json: answer });
  });
  await page.goto(listOf(project, "all"));
  await expect(rows(page)).toHaveCount(5);
  await expect(rows(page).filter({ hasText: DECISION })).toContainText(tt("followUp.why.unread"));
});

for (const locale of ["zh-TW", "en-US"] as const)
  for (const width of [1440, 390])
    test(`${locale} ${width}px: a row shows what is wrong with a decision however long the title after it is`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((chosen) => localStorage.setItem("work-intelligence:locale", chosen), locale);
      const project = addProject(`Long title shop ${locale} ${width}`);
      const title = "匯出檔改用分 and every amount in it ".repeat(5).trim();
      const closer = withStore((store) => {
        save(store, project, { title: "訂單匯出", decisions: [left(DECISION)], nextSteps: [LEFT] });
        return save(store, project, { title, closes: [itemOf(store, project, LEFT)], failed: true });
      });
      const line = rows(page).getByTitle(title);
      await page.goto(listOf(project, "all"));
      await expect(line).toHaveText(
        textIn(locale, "followUp.basisFailedThen", { note: textIn(locale, "followUp.closedBy", { title }) }),
      );
      expect(await shownStart(line)).toContain(textIn(locale, "followUp.basisFailed"));

      withStore((store) => store.setSessionVoid({ sessionId: closer, voided: true, reason: "虛構示範" }));
      await expect(line).toHaveText(textIn(locale, "followUp.why.voided", { title }));
      expect(await shownStart(line)).toContain(textIn(locale, "followUp.why.voided", { title: "" }).trim());
    });

test("a Session says the state and the reason the list says", async ({ page }) => {
  const project = addProject("Same words shop");
  const session = withStore((store) =>
    save(store, project, {
      title: "訂單匯出",
      decisions: [left(DECISION), { text: "按鈕用圓角", origin: "agent_autonomous" }],
      nextSteps: [LEFT],
    }),
  );
  const note = tt("followUp.left", { count: 1, text: LEFT });
  await page.goto(listOf(project));
  await expect(rows(page)).toContainText(note);
  await expect(reader(page)).toContainText(note);
  await page.goto(`${server.url}/sessions?project=${project.id}&session=${session}`);
  await expect(page.getByText(note, { exact: true })).toHaveCount(1);
});

for (const width of [1440, 390])
  test(`${width}px: the editor says what a save does only where it does it @cross-browser`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const project = addProject(`Edited shop ${width}`);
    const session = withStore((store) =>
      save(store, project, { title: "訂單匯出", decisions: [left(DECISION)], nextSteps: [LEFT, "補上匯出說明"] }),
    );
    await page.goto(`${server.url}/sessions?project=${project.id}&session=${session}`);
    await page.getByRole("button", { name: tt("session.editSession") }).click();
    const editor = page.getByRole("dialog", { name: tt("session.editSession") });
    const box = (label: string) =>
      editor
        .locator("label")
        .filter({ has: page.locator(".ui-field__label").getByText(label, { exact: true }) })
        .locator("textarea");
    const decisions = box(tt("common.decisions"));
    const steps = box(tt("session.nextUp"));
    const renewed = editor.getByText(tt("session.savesNewDecision"));
    const closed = editor.getByText(tt("session.savesNotNeeded"));

    await expect(decisions).toHaveValue(DECISION);
    await expect(renewed.or(closed)).toHaveCount(0);
    await decisions.fill("金額改用元儲存");
    await expect(renewed).toBeVisible();
    await decisions.fill(DECISION);
    await expect(renewed).toHaveCount(0);
    await steps.fill("補上匯出說明");
    await expect(closed).toBeVisible();
    await steps.fill(`${LEFT}\n補上匯出說明`);
    await expect(closed).toHaveCount(0);

    await decisions.fill("金額改用元儲存");
    await steps.fill("補上匯出說明");
    await editor.getByRole("button", { name: tt("common.saveChanges") }).click();
    await expect(editor).toHaveCount(0);
    const stored = withStore((store) => ({
      closed: listedAs(store, project, "not_needed"),
      done: listedAs(store, project, "completed"),
      origins: store.getSessionDetail(session)!.decisions.map(({ text, origin }) => [text, origin]),
    }));
    expect(stored).toEqual({ closed: [LEFT], done: [], origins: [["金額改用元儲存", "unspecified"]] });
  });
