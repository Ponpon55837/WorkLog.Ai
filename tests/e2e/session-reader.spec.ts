import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

const projectRoot = fileURLToPath(new URL("../../e2e-session-reader-fixture", import.meta.url));
// One unbroken word, the hardest thing for a narrow column to hold.
const LONG = `Reader_fixture_${"with_a_long_unbroken_name_".repeat(2)}end`;

async function seed(request: APIRequestContext, key: string): Promise<string> {
  const project = await request.post("/api/projects", { data: { rootPath: projectRoot, name: LONG } });
  const { id } = (await project.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBe(true);
  const response = await request.post("/api/work/finalize", {
    data: {
      projectRoot,
      idempotencyKey: `session-reader-${key}-${process.pid}`,
      title: `Reader fixture ${key}`,
      summary: "Synthetic record for the reading area.",
      workSummary: { outcomes: ["One outcome."], scope: [], decisions: [], verification: [], nextSteps: [] },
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
  await timing.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(timing.getByText(sessionId)).toBeVisible();
});

test("puts the facts under the title until there is a column beside the text @cross-browser", async ({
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
  await expect(beside).toHaveCount(0);
  await expect(facts).toHaveCount(1);
  const top = async (locator: Locator) => (await locator.boundingBox())!.y;
  const title = await top(panel.getByRole("heading", { level: 2 }));
  const card = await top(facts);
  expect(card).toBeGreaterThan(title);
  expect(card).toBeLessThan(await top(panel.getByTestId("session-work-summary")));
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
  const facts = (await panel.getByTestId("session-facts").boundingBox())!;
  const article = (await panel.getByTestId("session-work-summary").boundingBox())!;
  expect(facts.x).toBeGreaterThanOrEqual(article.x + article.width);
  expect(facts.y).toBeLessThan(article.y);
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
  const title = await middle(header.getByRole("heading", { level: 1 }));
  const menu = await middle(header.getByRole("combobox"));
  const search = await middle(header.getByRole("button", { name: tt("layout.searchSessionsKnowledgeOrJump") }));
  expect(Math.abs(menu - title)).toBeLessThan(8);
  expect(Math.abs(search - title)).toBeLessThan(8);
  await expect(page.getByRole("tab", { name: tt("sessions.work") })).toHaveText(tt("sessions.work"));
});
