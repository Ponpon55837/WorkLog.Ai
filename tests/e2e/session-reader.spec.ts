import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import { withAgentStore } from "./helpers/agent-store.js";
import { tt, ttPattern } from "./helpers/i18n.js";
import { expectReaderEdges } from "./helpers/reader-edges.js";

const projectRoot = fileURLToPath(new URL("../../e2e-session-reader-fixture", import.meta.url));
// One unbroken word, the hardest thing for a narrow column to hold.
const LONG = `Reader_fixture_${"with_a_long_unbroken_name_".repeat(2)}end`;

async function seed(
  request: APIRequestContext,
  key: string,
  nextSteps: string[] = [],
  { decisions = [] }: { decisions?: { text: string; origin: string }[] } = {},
): Promise<string> {
  const project = await request.post("/api/projects", { data: { rootPath: projectRoot, name: LONG } });
  const { id } = (await project.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBe(true);
  const response = await request.post("/api/work/finalize", {
    data: {
      projectRoot,
      idempotencyKey: `session-reader-${key}-${process.pid}`,
      title: `Reader fixture ${key}`,
      summary: "Synthetic record for the reading area.",
      workSummary: { outcomes: ["One outcome."], scope: [], decisions, verification: [], nextSteps },
      changedFiles: ["src/a.ts"],
      completedAt: "2026-01-02T23:59:00.000Z",
      verification: { status: "passed", summary: "Unit tests." },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const saved = (await response.json()) as { session: { id: string } };
  return saved.session.id;
}

test("cuts no text off in the facts card at any width @cross-browser", async ({ page, request }, info) => {
  const sessionId = await seed(request, `facts-${info.project.name}`);
  for (const width of [390, 1024, 1440, 1800]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/sessions?session=${sessionId}`);
    const facts = page.getByTestId("session-facts");
    await expect(facts).toContainText(LONG);
    const cut = await facts.evaluate((card) => {
      const limit = card.getBoundingClientRect().right + 1;
      // An inline box reports no client width, so only boxes that have one can be asked whether they overflow.
      return [...card.querySelectorAll<HTMLElement>("dt, dd, time")]
        .filter(
          (item) =>
            item.getBoundingClientRect().right > limit ||
            (item.clientWidth > 0 && item.scrollWidth > item.clientWidth + 1),
        )
        .map((item) => item.textContent);
    });
    expect(cut, `${width}px`).toEqual([]);
  }
});

test("leaves empty sections out and opens the others from the keyboard", async ({ page, request }) => {
  const sessionId = await seed(request, "sections");
  await page.goto(`/sessions?session=${sessionId}`);
  const panel = page.locator(".ui-side-panel");
  const summary = panel.getByTestId("session-work-summary");
  await expect(summary.locator("h3")).toHaveText([tt("labels.outcomes"), tt("common.verification")]);
  await expect(summary).not.toContainText("—");
  // Nothing was attached and no diagram drawn, so neither section is there.
  for (const title of [tt("session.sectionEvidence"), tt("common.diagram")]) {
    await expect(panel.locator("summary", { hasText: title })).toHaveCount(0);
  }
  const timing = panel.getByTestId("session-timing");
  await expect(timing.getByText(sessionId)).toBeHidden();
  // It stays out of sight until the related work above it is known.
  await expect(timing.locator("summary")).toBeVisible();
  await timing.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(timing.getByText(sessionId)).toBeVisible();
});

test("lists every decision and next step in the page, not in a box that scrolls inside it @cross-browser", async ({
  page,
  request,
}, info) => {
  const texts = (name: string) => Array.from({ length: 20 }, (_, index) => `${name} ${index + 1} of the record.`);
  const decisions = texts("Decision").map((text) => ({ text, origin: "user_requested" }));
  const sessionId = await seed(request, `whole-${info.project.name}`, texts("Step"), { decisions });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/sessions?session=${sessionId}`);
    const summary = page.locator(".ui-side-panel").getByTestId("session-work-summary");
    await expect(summary.getByTestId("session-decision"), `${width}px`).toHaveCount(20);
    for (const text of ["Decision 20 of the record.", "Step 20 of the record."]) {
      await expect(summary.getByText(text), `${width}px`).toBeVisible();
    }
    const boxes = await summary.evaluate((part) =>
      [...part.querySelectorAll<HTMLElement>("*")]
        .filter((item) => /auto|scroll/.test(getComputedStyle(item).overflowY))
        .map((item) => item.getAttribute("aria-label") ?? item.className),
    );
    expect(boxes, `${width}px`).toEqual([]);
  }
});

test("puts the facts after the text until there is a column beside it @cross-browser", async ({
  page,
  request,
}, info) => {
  const sessionId = await seed(request, `place-${info.project.name}`);
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.goto(`/sessions?session=${sessionId}`);
  const panel = page.locator(".ui-side-panel");
  const facts = panel.getByTestId("session-facts");
  const beside = panel.locator(".ui-side-panel__side").getByTestId("session-facts");
  await expect(beside).toBeVisible();
  await expect(facts).toHaveCount(1);
  await page.setViewportSize({ width: 1024, height: 900 });
  // The facts under the text are another element: wait for it, not for the one that is about to leave.
  await expect(panel.locator(".session-side__facts")).toBeVisible();
  await expect(facts).toHaveCount(1);
  // In one look: the related work above the last two arrives meanwhile and moves both.
  const order = await panel
    .locator('[data-testid="session-work-summary"], [data-testid="session-timing"], [data-testid="session-facts"]')
    .evaluateAll((parts) =>
      parts
        .map((part) => ({ name: part.getAttribute("data-testid"), top: part.getBoundingClientRect().top }))
        .sort((left, right) => left.top - right.top)
        .map(({ name }) => name),
    );
  expect(order.at(-1)).toBe("session-facts");
  expect(order).toHaveLength(3);
});

test("scrolling the reader to a section leaves the page and the list where they are @cross-browser", async ({
  page,
  request,
}, info) => {
  const sessionId = await seed(request, `still-${info.project.name}`);
  for (let index = 0; index < 8; index += 1) {
    const saved = await request.post(`/api/sessions/${sessionId}/evidence`, {
      data: { kind: "test", reference: `npm test ${index}`, summary: `check ${index}` },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/sessions?session=${sessionId}`);
  const title = page.getByRole("heading", { level: 1 });
  const before = (await title.boundingBox())!.y;
  const evidence = page.locator(".ui-side-panel summary", { hasText: tt("session.sectionEvidence") });
  await evidence.click();
  await expect(page.getByTestId("session-evidence").first()).toBeVisible();
  await evidence.evaluate((element) => element.scrollIntoView({ block: "start" }));
  const scrolled = await page.evaluate(() => [
    document.scrollingElement!.scrollTop,
    document.querySelector("main")!.scrollTop,
  ]);
  expect(scrolled).toEqual([0, 0]);
  expect((await title.boundingBox())!.y).toBe(before);
});

test("stands the facts beside the article from a 900px reading area up @cross-browser", async ({
  page,
  request,
}, info) => {
  const sessionId = await seed(request, `column-${info.project.name}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/sessions?session=${sessionId}`);
  const panel = page.locator(".ui-side-panel");
  // The panel opens over the page and then moves beside the list; measure both boxes of one layout.
  await expect
    .poll(async () => {
      const facts = (await panel.getByTestId("session-facts").boundingBox())!;
      const article = (await panel.getByTestId("session-work-summary").boundingBox())!;
      return facts.x >= article.x + article.width && facts.y < article.y;
    })
    .toBe(true);
  await expect(panel.getByTestId("session-changed-files")).toContainText("src/a.ts");
});

test("keeps the title, the project menu and search on one line on a phone @cross-browser", async ({
  page,
  request,
}, info) => {
  await seed(request, `head-${info.project.name}`);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/sessions");
  const header = page.locator(".page-header");
  const middle = async (locator: Locator) => {
    const box = (await locator.boundingBox())!;
    return box.y + box.height / 2;
  };
  // On a phone the count stands under the title: the two are one block.
  const title = await middle(header.locator(".page-header__copy"));
  const menu = await middle(header.getByRole("combobox"));
  const search = await middle(header.getByRole("button", { name: tt("layout.searchSessionsKnowledgeOrJump") }));
  expect(Math.abs(menu - title)).toBeLessThan(8);
  expect(Math.abs(search - title)).toBeLessThan(8);
  await expect(page.getByRole("tab", { name: tt("sessions.work") })).toHaveText(tt("sessions.work"));
});

test("the count beside a list's title stands at its middle, whatever the fonts @cross-browser", async ({
  page,
  request,
}, info) => {
  await seed(request, `count-${info.project.name}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/sessions");
  const count = page.locator(".page-header__description");
  await expect(count).toHaveText(ttPattern("ui.listTotal"));
  const middles = await page.locator(".page-header__copy > *").evaluateAll((all) =>
    all.map((one) => {
      const { top, bottom } = one.getBoundingClientRect();
      return (top + bottom) / 2;
    }),
  );
  expect(middles).toHaveLength(2);
  expect(Math.abs(middles[0]! - middles[1]!)).toBeLessThanOrEqual(0.5);
});

test("keeps the design's gutter in the reading area at each width @cross-browser", async ({ page, request }, info) => {
  const key = `gutter-${info.project.name}`;
  const sessionId = await seed(request, key, ["Fictional next step"], {
    decisions: [{ text: `Fictional decision ${key}`, origin: "agent_autonomous" }],
  });
  withAgentStore((store) =>
    store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: `session-reader-knowledge-${key}-${process.pid}`,
        kind: "pattern",
        title: `Fictional habit ${key}`,
        body: "Fictional habit about the reading area.",
      },
      "agent",
    ),
  );
  const panel = page.locator(".ui-side-panel");
  const reader = page.locator(".workbench__reader");
  const pages = [
    {
      path: "/dashboard",
      area: reader,
      text: reader.getByTestId("attention-reader").getByRole("heading", { level: 2 }),
    },
    { path: `/sessions?session=${sessionId}`, area: panel, text: panel.getByTestId("session-work-summary") },
    {
      path: "/knowledge/list",
      area: reader,
      text: reader.getByTestId("knowledge-reader").getByRole("heading", { level: 2 }),
    },
    {
      path: "/reports?period=day&date=2026-01-02",
      area: reader,
      text: reader.locator(".reports__article > p").first(),
    },
    { path: "/projects", area: reader, text: reader.getByRole("heading", { level: 1 }), measure: 640 },
  ];
  for (const width of [1024, 1440, 1800] as const) {
    await page.setViewportSize({ width, height: 900 });
    for (const { path, area, text, measure } of pages) {
      await page.goto(path);
      if (path === "/knowledge/list") await page.getByTestId("knowledge-row").first().getByRole("button").click();
      await expectReaderEdges(page, { area, text, width, measure });
    }
  }

  // A phone holds one column: the record's text and its bar keep their narrow insets.
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(`/sessions?session=${sessionId}`);
  await expect(panel.getByTestId("session-work-summary")).toBeVisible();
  const phone = await panel.evaluate((element) => ({
    text: element.querySelector('[data-testid="session-work-summary"]')!.getBoundingClientRect().left,
    bar: parseFloat(getComputedStyle(element.querySelector(".ui-side-panel__header")!).paddingLeft),
  }));
  expect(Math.abs(phone.text - 16)).toBeLessThanOrEqual(1);
  expect(phone.bar).toBe(4);
});

test("stays closed when Esc comes before the list beside it has loaded @cross-browser", async ({
  page,
  request,
}, info) => {
  const sessionId = await seed(request, `closed-${info.project.name}`);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === "/api/sessions",
    async (route) => {
      await held;
      await route.continue();
    },
  );
  await page.goto(`/sessions?session=${sessionId}`);
  const panel = page.locator(".ui-side-panel");
  await expect(panel.getByTestId("session-work-summary")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  release();
  await expect(page.locator("[data-session-id]").first()).toBeVisible();
  // The preview would be a read of its own; give it the time one takes before saying none came.
  await page.waitForTimeout(1000);
  await expect(panel).toHaveCount(0);
});

// The distances of the agreed design, from the reading area's left edge to the title. They are measured with scrollbars
// that take no room: one that does narrows the centred column, which at 1440px moves the title in by 4px.
test("starts the title where the design does, and keeps it there as the window widens @cross-browser", async ({
  page,
  request,
}, info) => {
  const sessionId = await seed(request, `title-${info.project.name}`, ["Follow the title up"]);
  const readings = [
    { path: `/sessions?session=${sessionId}`, area: ".ui-side-panel", title: ".session-panel__title" },
    { path: "/sessions/outstanding", area: ".workbench__reader", title: ".outstanding-reader__title" },
  ];
  for (const [width, gutter] of [
    [1024, 32],
    [1440, 52],
    [1800, 48],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    for (const { path, area, title } of readings) {
      await page.goto(path);
      // A constructed sheet, because the page's security policy refuses an inline one.
      await page.evaluate(() => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync("* { scrollbar-width: none !important } ::-webkit-scrollbar { display: none }");
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      });
      if (path === "/sessions/outstanding") {
        await page.getByTestId("outstanding-item").first().locator("span[title]").first().click();
      }
      await expect(page.locator(title)).toBeVisible();
      const offset = () =>
        page
          .locator(area)
          .evaluate(
            (element, selector) =>
              element.querySelector(selector)!.getBoundingClientRect().left - element.getBoundingClientRect().left,
            title,
          );
      await expect
        .poll(async () => Math.abs((await offset()) - gutter), { message: `${path} ${width}px` })
        .toBeLessThanOrEqual(1);
    }
  }
});
