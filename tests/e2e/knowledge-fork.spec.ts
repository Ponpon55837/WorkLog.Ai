// #722: rules that replaced the same one all stay in effect, and the user decides about them on one screen.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

interface Fixture {
  projectId: string;
  /** Records a rule, in place of another when that one is named, and answers its id. */
  record: (title: string, body: string, replaces?: string) => Promise<string>;
  rewrite: (id: string, body: string) => Promise<void>;
  archive: (id: string) => Promise<void>;
  status: (id: string) => Promise<string>;
}

async function seed(request: APIRequestContext): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), "knowledge-fork-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name: "Fictional ferry", rootPath: root } });
  const projectId = ((await created.json()) as { id: string }).id;
  expect((await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  const finalized = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `fork-source-${root}`,
      title: "Fictional ferry rules",
      summary: "Fictional work.",
      completedAt: "2024-01-15T00:00:00.000Z",
      changedFiles: [],
      verification: { status: "passed" },
    },
  });
  const sessionId = ((await finalized.json()) as { session: { id: string } }).session.id;
  return {
    projectId,
    record: async (title, body, replaces) => {
      const saved = await request.post("/api/knowledge", {
        data: {
          projectRoot: root,
          idempotencyKey: title,
          sessionId,
          kind: "pattern",
          title,
          body,
          ...(replaces ? { supersedesId: replaces } : {}),
        },
      });
      expect(saved.ok(), await saved.text()).toBeTruthy();
      return ((await saved.json()) as { knowledge: { id: string } }).knowledge.id;
    },
    rewrite: async (id, body) => {
      const saved = await request.patch(`/api/knowledge/${id}`, { data: { projectRoot: root, body } });
      expect(saved.ok(), await saved.text()).toBeTruthy();
    },
    archive: async (id) => {
      const saved = await request.patch(`/api/knowledge/${id}`, { data: { projectRoot: root, status: "archived" } });
      expect(saved.ok(), await saved.text()).toBeTruthy();
    },
    status: async (id) => {
      const read = await request.get(`/api/knowledge/${id}/history`, { params: { projectRoot: root, limit: "1" } });
      return ((await read.json()) as { knowledge: { status: string } }).knowledge.status;
    },
  };
}

const forkOf = (page: Page) => page.getByTestId("knowledge-fork");
const standing = (page: Page) => forkOf(page).locator(".fork__rules").getByTestId("knowledge-fork-rule");
const keepAll = (page: Page, count: number) =>
  forkOf(page).getByRole("button", { name: tt("knowledge.fork.keepAll", { count }) });
const reminders = (page: Page) => page.getByTestId("attention-box").locator("[data-row]");

async function openPending(page: Page, { projectId }: Fixture): Promise<void> {
  await page.goto(`/dashboard?attentionProject=${projectId}&attentionKind=knowledge`);
  await expect(page.getByTestId("attention-box")).toBeVisible();
}

/** Keeps what the screen shows as it is while the data changes. */
async function holdChanges(page: Page): Promise<void> {
  await page.route("**/api/events", () => undefined);
}

function countKeeps(page: Page): () => number {
  let sent = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/fork/keep")) sent += 1;
  });
  return () => sent;
}

test("two rules are shown whole and kept from the keyboard; a new one asks again", async ({ page, request }) => {
  const project = await seed(request);
  const old = await project.record("Close at six", "The ferry closes at six.");
  const ids = [
    await project.record("Close at seven", `${"Every word of a long rule. ".repeat(400)}Seven it is.`, old),
    await project.record("Close at sunset", "Close when the sun is down.", old),
  ];
  await openPending(page, project);

  await expect(standing(page)).toHaveCount(2);
  await expect(forkOf(page)).toContainText("Seven it is.");
  await expect(forkOf(page)).toContainText("Close when the sun is down.");
  await expect(standing(page).first().getByRole("link", { name: "Fictional ferry rules" })).toBeVisible();
  await expect(standing(page).first().locator("time")).toBeVisible();
  const replaced = forkOf(page).getByText("The ferry closes at six.");
  await expect(replaced).toBeHidden();
  await forkOf(page).locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(replaced).toBeVisible();
  const accessibility = await new AxeBuilder({ page }).include('[data-testid="knowledge-fork"]').analyze();
  expect(accessibility.violations).toEqual([]);

  await keepAll(page, 2).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(tt("knowledge.fork.kept"))).toBeVisible();
  await expect(reminders(page)).toHaveCount(0);
  for (const id of ids) expect(await project.status(id)).toBe("active");
  expect(await project.status(old)).toBe("archived");
  await page.reload();
  await expect(page.getByTestId("attention-box")).toBeVisible();
  await expect(reminders(page)).toHaveCount(0);

  await project.record("Close at low tide", "Close when the tide is out.", old);
  await expect(standing(page)).toHaveCount(3);
  await expect(keepAll(page, 3)).toBeEnabled();
});

test("one of three is archived and the other two are still asked about", async ({ page, request }) => {
  const project = await seed(request);
  const old = await project.record("Two lights", "Show two lights.");
  const red = await project.record("Red light", "Show a red light.", old);
  await project.record("Green light", "Show a green light.", old);
  await project.record("White light", "Show a white light.", old);
  await openPending(page, project);

  await expect(standing(page)).toHaveCount(3);
  await forkOf(page)
    .getByRole("button", { name: tt("knowledge.fork.archiveNamed", { title: "Red light" }) })
    .click();
  await expect(standing(page)).toHaveCount(2);
  await expect(forkOf(page)).not.toContainText("Show a red light.");
  expect(await project.status(red)).toBe("archived");
  await forkOf(page)
    .getByRole("button", { name: tt("knowledge.fork.archiveNamed", { title: "Green light" }) })
    .click();
  await expect(reminders(page)).toHaveCount(0);
});

test("a fork inside a fork is decided first and the outer one still asks", async ({ page, request }) => {
  const project = await seed(request);
  const outer = await project.record("Ropes", "Coil the ropes.");
  const inner = await project.record("Ropes left", "Coil them to the left.", outer);
  await project.record("Ropes right", "Coil them to the right.", outer);
  await project.record("Ropes left twice", "Coil them left, twice.", inner);
  await project.record("Ropes left thrice", "Coil them left, three times.", inner);
  await openPending(page, project);
  await expect(reminders(page)).toHaveCount(2);

  await page.goto(`/knowledge/list?project=${project.projectId}&knowledge=${inner}`);
  await expect(standing(page)).toHaveCount(2);
  await keepAll(page, 2).click();
  await expect(forkOf(page)).toHaveCount(0);

  await openPending(page, project);
  await expect(reminders(page)).toHaveCount(1);
  await expect(standing(page)).toHaveCount(3);
  await keepAll(page, 3).click();
  await expect(reminders(page)).toHaveCount(0);
  await page.goto(`/knowledge/list?project=${project.projectId}&knowledge=${outer}`);
  await expect(page.getByTestId("knowledge-reader")).toContainText("Coil the ropes.");
  await expect(forkOf(page)).toHaveCount(0);
});

test("a decision on rules that changed since writes nothing and shows what holds now", async ({ page, request }) => {
  const project = await seed(request);
  const old = await project.record("Fare", "Two coins.");
  const three = await project.record("Fare three", `${"Three coins. ".repeat(600)}`, old);
  const four = await project.record("Fare four", "Four coins.", old);
  const keeps = countKeeps(page);
  await holdChanges(page);
  await openPending(page, project);
  await expect(standing(page)).toHaveCount(2);
  const notice = page.getByTestId("knowledge-fork-changed");

  // Rewritten in place: archiving the other one would leave a text nobody read here.
  await project.rewrite(three, "Three coins and a half.");
  await forkOf(page)
    .getByRole("button", { name: tt("knowledge.fork.archiveNamed", { title: "Fare four" }) })
    .click();
  await expect(notice).toBeInViewport();
  await expect(forkOf(page)).toContainText("Three coins and a half.");
  expect(await project.status(four)).toBe("active");

  // Replaced by a newer one: the list on screen is not the one that holds.
  await project.record("Fare five", `${"Every word about the fare. ".repeat(400)}Five coins.`, four);
  await keepAll(page, 2).click();
  await expect(forkOf(page)).toContainText("Five coins.");
  await expect(forkOf(page)).not.toContainText("Four coins.");
  await expect(notice).toBeInViewport();
  await expect(notice).toHaveText(tt("knowledge.fork.changed"));
  expect(keeps()).toBe(1);
  await expect(reminders(page)).toHaveCount(1);

  await keepAll(page, 2).click();
  await expect(page.getByText(tt("knowledge.fork.kept"))).toBeVisible();
  expect(keeps()).toBe(2);
});

test("a decision on rules settled elsewhere says that nothing was saved", async ({ page, request }) => {
  const project = await seed(request);
  await holdChanges(page);
  for (const [name, press] of [
    ["Oar", () => keepAll(page, 2).click()],
    [
      "Sail",
      () =>
        forkOf(page)
          .getByRole("button", { name: /Sail long/ })
          .click(),
    ],
  ] as const) {
    const old = await project.record(name, "One.");
    const long = await project.record(`${name} long`, "A long one.", old);
    const short = await project.record(`${name} short`, "A short one.", old);
    await openPending(page, project);
    await expect(standing(page)).toHaveCount(2);
    await project.archive(short);
    await press();
    await expect(page.getByText(tt("knowledge.fork.nothingSaved"))).toBeVisible();
    await expect(reminders(page)).toHaveCount(0);
    expect(await project.status(long)).toBe("active");
  }
});

test("a rule rewritten while the screen is open is shown as it reads now", async ({ page, request }) => {
  const project = await seed(request);
  const old = await project.record("Bell", "Ring once.");
  const twice = await project.record("Bell twice", "Ring twice.", old);
  await project.record("Bell never", "Do not ring.", old);
  await openPending(page, project);
  await expect(forkOf(page)).toContainText("Ring twice.");
  await project.rewrite(twice, "Ring twice, then wait.");
  await expect(forkOf(page)).toContainText("Ring twice, then wait.");
  await expect(standing(page)).toHaveCount(2);
});

test("the Knowledge tab marks a rule that has others beside it and leads to them", async ({ page, request }) => {
  const project = await seed(request);
  const old = await project.record("Anchor", "Drop one anchor.");
  const two = await project.record("Anchor two", "Drop two anchors.", old);
  await project.record("Anchor none", "Drop no anchor.", old);
  await page.goto(`/knowledge/list?project=${project.projectId}&knowledge=${two}`);

  const mark = tt("knowledge.fork.mark", { count: 1 });
  for (const title of ["Anchor two", "Anchor none"])
    await expect(page.locator("[data-knowledge-id]", { hasText: title })).toContainText(mark);
  const notice = page.getByTestId("knowledge-fork-notice");
  await expect(notice).toContainText(tt("knowledge.fork.others", { count: 1 }));
  await notice.getByRole("link", { name: tt("knowledge.fork.decide") }).click();
  await expect(standing(page)).toHaveCount(2);
  await keepAll(page, 2).click();
  await expect(forkOf(page)).toHaveCount(0);
  await expect(page.locator("[data-knowledge-id]", { hasText: "Anchor two" })).not.toContainText(mark);
});
