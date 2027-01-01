// A record the address names that cannot be opened is never stood in for by another one. Synthetic data only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { tt } from "./helpers/i18n.js";
import { letPass } from "../helpers/waits.js";

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const runTag = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";

type Project = { id: string; root: string };

async function trackedProject(request: APIRequestContext, name: string): Promise<Project> {
  const root = mkdtempSync(join(tmpdir(), "named-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name, rootPath: root } });
  const { id } = (await created.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  return { id, root };
}

/** One finished work with a step still open and a decision still waiting, so every page has a record to stand in. */
async function addWork(request: APIRequestContext, project: Project, tag: string): Promise<string> {
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: project.root,
      idempotencyKey: `named-${tag}`,
      title: `Named source ${tag}`,
      changedFiles: [],
      summary: "Fictional session.",
      verification: { status: "failed" },
      workSummary: {
        outcomes: [],
        scope: [],
        verification: [],
        nextSteps: [`Fictional open step ${tag}`],
        decisions: [{ text: `Fictional waiting decision ${tag}`, origin: "agent_autonomous" }],
      },
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  return ((await saved.json()) as { session: { id: string } }).session.id;
}

async function addKnowledge(request: APIRequestContext, project: Project, title: string, body: string) {
  const saved = await request.post("/api/knowledge", {
    data: { projectRoot: project.root, idempotencyKey: `named-${title}-${body}`, kind: "gotcha", title, body },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  return ((await saved.json()) as { knowledge: { id: string } }).knowledge.id;
}

for (const gone of ["its project is no longer tracked", "it no longer exists"] as const) {
  test(`a link opens no other record of the same title when ${gone}`, async ({ page, request }) => {
    const tag = runTag();
    const title = `Link rule ${tag}`;
    const alpha = await trackedProject(request, `Link Alpha ${tag}`);
    const beta = await trackedProject(request, `Link Beta ${tag}`);
    const wanted = await addKnowledge(request, alpha, title, `Body of alpha ${tag}`);
    const paused = gone === "its project is no longer tracked";
    await addKnowledge(request, paused ? beta : alpha, title, `Body of the other ${tag}`);
    if (paused)
      expect((await request.patch(`/api/projects/${alpha.id}`, { data: { status: "paused" } })).ok()).toBeTruthy();
    await page.goto(`/knowledge/list?project=${alpha.id}&knowledge=${paused ? wanted : NO_SUCH_ID}`);
    const reason = tt(paused ? "knowledge.knowledgeProjectNotFound" : "knowledge.knowledgeGone");
    await expect(page.locator(".ui-toast-host")).toContainText(reason);
    // The list has settled by now; the reader still says why it shows nothing.
    await page.waitForTimeout(1_000);
    await expect(page.getByTestId("knowledge-reader")).toHaveCount(0);
    await expect(page.locator(".ui-empty", { hasText: reason })).toBeVisible();
  });
}

test("a link to a Knowledge page or a decision that is not listed shows no other one", async ({ page, request }) => {
  const tag = runTag();
  const project = await trackedProject(request, `Named ${tag}`);
  await addWork(request, project, tag);

  await page.goto(`/knowledge/decisions?project=${project.id}&decision=${NO_SUCH_ID}`);
  await expect(page.locator(".ui-empty", { hasText: tt("knowledge.decisionNotWaiting") })).toBeVisible();
  await expect(page.getByTestId("agent-decision-reader")).toHaveCount(0);
  // Picking a record is what opens one again.
  await page.getByTestId("agent-decision-item").getByRole("button").first().click();
  await expect(page.getByTestId("agent-decision-reader")).toBeVisible();

  await page.goto(`/knowledge/pages?knowledgePage=${NO_SUCH_ID}`);
  await expect(page.locator(".ui-empty", { hasText: tt("format.knowledgePageNotListed") })).toBeVisible();
  await expect(page.getByTestId("knowledge-page-reader")).toHaveCount(0);
});

const SESSION_LISTS = [
  { name: "Sessions", path: "/sessions?project=", row: '[data-testid="session-row"]', list: "**/api/sessions?*" },
  { name: "Today", path: "/dashboard?attentionProject=", row: ".attention__list > li", list: "**/api/attention*" },
  {
    name: "Open items",
    path: "/sessions/outstanding?itemProject=",
    row: '[data-testid="outstanding-item"]',
    list: "**/api/outstanding-items*",
  },
] as const;
for (const { name, path, row, list } of SESSION_LISTS)
  for (const order of ["after", "before"] as const) {
    test(`${name} shows no other record for a Session that is gone, answered ${order} its list`, async ({
      page,
      request,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const tag = runTag();
      const project = await trackedProject(request, `Gone ${tag}`);
      await addWork(request, project, tag);
      const gone = `**/api/sessions/${NO_SUCH_ID}*`;
      await page.route(order === "before" ? list : gone, async (route) => {
        await letPass(1_200, "this answer comes after the other one");
        await route.continue();
      });
      await page.goto(`${path}${project.id}&session=${NO_SUCH_ID}`);
      await expect(page.locator(".ui-empty", { hasText: tt("session.sessionNotFound") })).toBeVisible();
      await expect(page.locator(row).first()).toBeVisible();
      // The list has settled by now; nothing on it is read in the place of the one that was named.
      await page.waitForTimeout(1_000);
      await expect(page.locator(".ui-empty", { hasText: tt("session.sessionNotFound") })).toBeVisible();
      await expect(page.locator(row).locator('[aria-current="true"]')).toHaveCount(0);
      await expect(page).not.toHaveURL(/session=/);
      // Picking a record is what opens one again.
      await page.locator(row).first().getByRole("button").first().click();
      await expect(page.locator(".ui-empty", { hasText: tt("session.sessionNotFound") })).toHaveCount(0);
    });
  }

test("a decision beyond the ones the list reads is said to be not loaded, never not found", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const project = await trackedProject(request, `Beyond ${tag}`);
  await addWork(request, project, tag);
  // No news of other tests' writes, which would have the page read again as this one ends.
  await page.route("**/api/events", () => undefined);
  await page.route("**/api/session-decisions?*", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items: { id: string }[]; pendingCount: number };
    const [first] = body.items;
    const items = Array.from({ length: 200 }, (_, index) => ({ ...first, id: `${first!.id}-${index}` }));
    await route.fulfill({ response, json: { ...body, items, total: 201, pendingCount: 201 } });
  });
  await page.goto(`/knowledge/decisions?project=${project.id}&decision=${NO_SUCH_ID}`);
  const reason = tt("knowledge.decisionNotLoaded", { shown: 200, count: 201 });
  await expect(page.locator(".ui-empty", { hasText: reason })).toBeVisible();
  await expect(page.getByTestId("agent-decision-reader")).toHaveCount(0);
});
