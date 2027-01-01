// The agreed screens, measured: the same positions and type sizes on all eight pages at 1440×900, within 2px.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { saveKnowledgePageAfterReading, withAgentStore } from "./helpers/agent-store.js";
import { textIn } from "./helpers/i18n.js";
import { KNOWLEDGE_PAGE_DEFAULTS } from "../../packages/core/dist/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

test.use({ viewport: { width: 1440, height: 900 } });

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

interface Seeded {
  id: string;
  name: string;
  /** Sentences written into the records, to find the text each reader shows. */
  body: Record<"decision" | "summary" | "knowledge" | "section" | "report", string>;
}

async function ok<T>(response: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}

/** One project of its own with something for each of the eight pages to open. */
async function seed(request: APIRequestContext): Promise<Seeded> {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const parent = makeTemporaryDirectory("agreed-fictional-");
  roots.push(parent);
  const root = join(parent, "bay-books");
  mkdirSync(root);
  const name = `海灣書店 ${tag}`;
  const { id } = await ok<{ id: string }>(await request.post("/api/projects", { data: { name, rootPath: root } }));
  await ok(await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } }));
  const body = {
    decision: `不再支援密碼登入 ${tag}`,
    summary: `使用者輸入信箱後收到六位數驗證碼 ${tag}。`,
    knowledge: `帳號沒有密碼，需要確認身分時寄驗證碼 ${tag}。`,
    section: `顧客只需要信箱 ${tag}。`,
    report: `書店的登入改用信箱驗證碼 ${tag}。`,
  };
  const finalize = async (key: string, title: string, extra: Record<string, unknown>): Promise<string> => {
    const saved = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `agreed-${tag}-${key}`,
        title: `${title} ${tag}`,
        summary: body.summary,
        completedAt: new Date(Date.now() - Number(key) * 60_000).toISOString(),
        changedFiles: ["src/a.ts"],
        verification: { status: "passed" },
        ...extra,
      },
    });
    return (await ok<{ session: { id: string } }>(saved)).session.id;
  };
  const first = await finalize("2", "登入加上驗證碼", {});
  const second = await finalize("1", "登入改成電子郵件驗證碼", {
    parentSessionId: first,
    workSummary: {
      outcomes: ["驗證碼的產生與寄送"],
      scope: [],
      decisions: [{ text: body.decision, origin: "agent_autonomous" }],
      verification: [],
      nextSteps: ["寄信範本加深色樣式"],
    },
  });
  withAgentStore((store) => {
    store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `agreed-k-${tag}`,
        kind: "decision",
        title: `登入只用信箱驗證碼 ${tag}`,
        body: body.knowledge,
        sessionId: first,
      },
      "agent",
    );
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
    saveKnowledgePageAfterReading(store, {
      projectRoot: root,
      slug: "architecture",
      sections: [{ heading: "一句話", content: body.section, sourceSessionIds: [second] }],
      idempotencyKey: `agreed-page-${tag}`,
      reviewToken: "",
    });
    store.requestKnowledgeCandidates(root);
    const context = store.getKnowledgeCandidateContext({ projectRoot: root });
    if (context.outcome !== "knowledge_candidate_context") throw new Error("No candidate request to answer.");
    store.submitKnowledgeCandidates({
      requestId: context.request.id!,
      candidates: [
        {
          sourceSessionId: second,
          kind: "gotcha",
          title: `驗證碼十分鐘後失效 ${tag}`,
          body: "超過要重寄。",
          rationale: "測試",
        },
      ],
    });
  });
  const date = new Date().toISOString().slice(0, 10);
  const requested = await ok<{ request: { id: string } }>(
    await request.post("/api/reports/synthesis-requests", { data: { period: "week", date, projectId: id } }),
  );
  await ok(await request.get(`/api/reports/synthesis-requests/${requested.request.id}/context`));
  await ok(
    await request.post("/api/reports/summaries", {
      data: {
        requestId: requested.request.id,
        title: `登入改用驗證碼 ${tag}`,
        executiveSummary: body.report,
        themes: [],
        highlights: [{ title: "已經可以用的", detail: "驗證碼登入。", sourceSessionIds: [second] }],
        verification: [],
        risks: [],
        decisions: [],
        nextSteps: [],
        sourceSessionIds: [first, second],
        generatedByAgent: "claude",
        promptVersion: "agreed-v1",
      },
    }),
  );
  return { id, name, body };
}

interface Screen {
  path: (seeded: Seeded) => string;
  /** Opens the record where the address cannot. */
  open?: (page: Page, seeded: Seeded) => Promise<void>;
  projectMenu: boolean;
  /** A label over the title, which puts the title one line lower. */
  kicker: boolean;
  title: { size: number; weight: number };
  facts: boolean;
  heading?: number;
  text?: keyof Seeded["body"];
  /** A paragraph the page writes itself, so no seeded text finds it. */
  paragraph?: (page: Page) => Locator;
  /** A lone filter that takes the whole list column. */
  wholeFilter?: string;
  segment?: { label: string; y: number; width: number };
  /** Parts that must all show, each lower than the one before it. */
  order?: (page: Page) => Locator[];
  /** A screen reached without a project shows all of them. */
  allProjects?: boolean;
}

const large = { size: 32, weight: 500 };
const plain = { size: 24, weight: 600 };
const screens: Record<string, Screen> = {
  today: {
    path: ({ id }) => `/dashboard?attentionProject=${id}`,
    projectMenu: true,
    kicker: true,
    title: large,
    facts: true,
    heading: 16,
    text: "summary",
  },
  history: {
    path: ({ id }) => `/sessions?project=${id}`,
    projectMenu: true,
    kicker: false,
    title: plain,
    facts: true,
    heading: 16,
    text: "summary",
  },
  knowledge: {
    path: ({ id }) => `/knowledge/list?project=${id}`,
    projectMenu: true,
    kicker: false,
    title: plain,
    facts: true,
    heading: 16,
    text: "knowledge",
  },
  pages: {
    path: ({ id }) => `/knowledge/pages?project=${id}`,
    // The questions nothing has been written for stand first.
    open: async (page) => {
      await page.getByRole("button", { name: KNOWLEDGE_PAGE_DEFAULTS[0].title }).click();
    },
    projectMenu: true,
    kicker: false,
    title: plain,
    facts: true,
    heading: 20,
    text: "section",
    wholeFilter: textIn("zh-TW", "common.status"),
  },
  pending: {
    path: ({ id }) => `/knowledge/candidates?project=${id}`,
    projectMenu: true,
    kicker: true,
    title: large,
    facts: true,
    heading: 16,
    text: "summary",
    segment: { label: textIn("zh-TW", "knowledge.reviewFilterLabel"), y: 144, width: 328 },
    order: (page) => [page.getByTestId("agent-decision-review"), page.getByTestId("knowledge-candidates")],
  },
  graph: {
    path: ({ id }) => `/graph?project=${id}`,
    projectMenu: true,
    kicker: true,
    title: plain,
    facts: false,
    paragraph: (page) => page.getByTestId("thread-lead"),
    allProjects: true,
  },
  report: {
    path: ({ id }) => `/reports?project=${id}`,
    projectMenu: true,
    kicker: true,
    title: large,
    facts: false,
    heading: 16,
    text: "report",
    segment: { label: textIn("zh-TW", "reports.chooseReportPeriod"), y: 104, width: 368 },
  },
  manage: {
    path: () => "/projects",
    open: async (page, { name }) => {
      await page.getByTestId("project-row").filter({ hasText: name }).click();
    },
    projectMenu: false,
    kicker: true,
    title: plain,
    facts: false,
    heading: 16,
    order: (page) =>
      (["manage.recording", "manage.settings", "manage.dataGroup", "manage.deleteThisProject"] as const).map((key) =>
        page.getByTestId("project-detail").getByRole("heading", { name: textIn("zh-TW", key), exact: true }),
      ),
  },
};

/** What stands on screen, in the columns' own terms. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const shown = (element: Element) => {
      const box = element.getBoundingClientRect();
      return element.checkVisibility({ visibilityProperty: true }) && box.width > 2 && box.height > 2;
    };
    const rect = (element: Element | null | undefined) => {
      if (!element) return null;
      const { x, y, width, height, right } = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        x,
        y,
        width,
        height,
        right,
        size: parseFloat(style.fontSize),
        weight: Number(style.fontWeight),
        family: style.fontFamily,
        name: element.getAttribute("aria-label") ?? element.textContent!.trim().slice(0, 16),
      };
    };
    const all = (selector: string) => [...document.querySelectorAll(selector)].filter(shown);
    // A docked record stands where the reader is.
    const within = (selector: string) => all(`:is(.workbench__reader, .ui-side-panel--in-page) :is(${selector})`);
    const headings = within("h1, h2, h3");
    const beside = (selector: string) => within(selector).find((node) => node.getBoundingClientRect().x > 1000);
    return {
      tools: all("button, a.ui-button")
        .filter((node) => {
          const box = node.getBoundingClientRect();
          return box.x >= 464 && box.y < 56;
        })
        .map((node) => {
          const found = rect(node)!;
          // In place is not enough: a button an ancestor clips, or that something covers, cannot be pressed.
          const top = document.elementFromPoint(found.x + found.width / 2, found.y + found.height / 2);
          return { ...found, reachable: node.contains(top) };
        }),
      projectMenu: rect(all(".workbench__head .page-header__actions > *, .today__heading > .ui-select")[0]),
      row: rect(
        all(
          '.workbench__body :is([aria-current="true"], .is-selected:not([role="tab"], [role="radio"]), .report-chapters__item.is-selected)',
        )[0],
      ),
      title: rect(headings[0]),
      headings: headings.slice(1).map((node) => rect(node)!),
      term: rect(beside("dt")),
      value: rect(beside("dd")),
    };
  });
}

let seeded: Seeded;
test.beforeAll(async ({ playwright }, info) => {
  const request = await playwright.request.newContext({ baseURL: info.project.use.baseURL });
  seeded = await seed(request);
  await request.dispose();
});

for (const [screen, expected] of Object.entries(screens)) {
  test(`${screen} stands where the agreed screen does`, async ({ page }) => {
    const near = (actual: number | undefined, wanted: number, what: string) => {
      expect.soft(Math.abs((actual ?? -1000) - wanted), `${what}: ${actual} for ${wanted}`).toBeLessThanOrEqual(2);
    };
    await page.goto(expected.path(seeded));
    await expected.open?.(page, seeded);
    const area = page.locator(".workbench__reader:visible, .ui-side-panel--in-page");
    await expect(area.locator("h1:visible, h2:visible").first()).toBeVisible();
    let above = -1;
    for (const part of expected.order?.(page) ?? []) {
      await expect.soft(part).toBeVisible();
      const y = (await part.boundingBox({ timeout: 1000 }).catch(() => null))?.y ?? -1;
      expect.soft(y, `${part} stands below the part before it`).toBeGreaterThan(above);
      above = y;
    }
    if (expected.text) await expect(area.getByText(seeded.body[expected.text]).first()).toBeVisible();
    await expect(page.locator(".ui-skeleton")).toHaveCount(0);
    const found = await measure(page);

    expect.soft(found.tools.length, "toolbar buttons").toBeGreaterThan(0);
    for (const tool of found.tools) {
      near(tool.y, 12, `tool ${tool.name} y`);
      near(tool.height, 32, `tool ${tool.name} height`);
      expect.soft(tool.reachable, `tool ${tool.name} can be pressed`).toBe(true);
    }
    near(Math.max(...found.tools.map((tool) => tool.right)), 1424, "last tool's right edge");
    if (expected.projectMenu) {
      near(found.projectMenu?.x, 312, "project menu x");
      near(found.projectMenu?.y, 64, "project menu y");
      near(found.projectMenu?.width, 144, "project menu width");
      near(found.projectMenu?.height, 32, "project menu height");
    }
    near(found.row?.x, 80, "selected row x");
    near(found.row?.width, 384, "selected row width");
    near(found.row?.height, 64, "selected row height");
    near(found.title?.y, expected.kicker ? 97 : 68, "title y");
    near(found.title?.size, expected.title.size, "title size");
    // Without a family that has a bold Chinese face named, a 600 title falls back to the regular one.
    expect.soft(found.title?.family, "title fonts").toContain("Noto Sans CJK TC");
    expect.soft(found.title?.weight, "title weight").toBe(expected.title.weight);
    if (expected.facts) {
      near(found.term?.x, 1212, "facts x");
      near(found.term?.y, 76, "first fact's name y");
      near(found.term?.size, 13, "fact name size");
      near(found.value?.y, 96, "first fact's value y");
      near(found.value?.size, 14, "fact value size");
    }
    if (expected.heading) {
      expect.soft(found.headings.length, "section headings").toBeGreaterThan(0);
      for (const heading of found.headings) {
        near(heading.size, expected.heading, `heading ${heading.name} size`);
        expect.soft(heading.weight, `heading ${heading.name} weight`).toBe(600);
      }
    }
    const paragraph = expected.text ? area.getByText(seeded.body[expected.text]) : expected.paragraph?.(page);
    if (paragraph) {
      const style = await paragraph.first().evaluate((element) => {
        const { fontSize, lineHeight } = getComputedStyle(element);
        return { size: parseFloat(fontSize), line: parseFloat(lineHeight) };
      });
      near(style.size, 16, "body size");
      near(style.line, 29, "body line height");
    }
    if (expected.wholeFilter) {
      const box = await page.locator(".workbench__head").getByLabel(expected.wholeFilter).boundingBox();
      near(box?.x, 88, "filter x");
      near(box?.width, 368, "filter width");
    }
    if (expected.segment) {
      const box = await page.locator(".ui-segmented", { has: page.getByLabel(expected.segment.label) }).boundingBox();
      near(box?.x, 88, "segmented x");
      near(box?.y, expected.segment.y, "segmented y");
      near(box?.width, expected.segment.width, "segmented width");
      near(box?.height, 36, "segmented height");
    }
    if (expected.allProjects) {
      await page.goto("/graph");
      await expect(page.locator(".project-filter")).toContainText(textIn("zh-TW", "common.allProjects"));
    }
  });
}
