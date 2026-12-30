// #630: a Knowledge result of the command palette opens that one record by id and project, not every record with its title.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { textIn } from "./helpers/i18n.js";

type Seeded = { id: string; root: string; knowledgeId: string };

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function runTag(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// Every name carries a run tag: browser projects and in-place retries share one server database.
async function seedSameTitle(request: APIRequestContext, name: string, title: string): Promise<Seeded> {
  const root = mkdtempSync(join(tmpdir(), "palette-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name, rootPath: root } });
  const project = (await created.json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `palette-source-${root}`,
      title: `Source of ${name}`,
      summary: "Fictional session.",
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    },
  });
  expect(saved.ok()).toBeTruthy();
  const knowledgeId = await addKnowledge(request, root, `palette-rule-${root}`, title, `Body of ${name}`);
  return { id: project.id, root, knowledgeId };
}

async function addKnowledge(
  request: APIRequestContext,
  root: string,
  idempotencyKey: string,
  title: string,
  body: string,
): Promise<string> {
  const knowledge = await request.post("/api/knowledge", {
    data: { projectRoot: root, idempotencyKey, kind: "gotcha", title, body, appliesTo: ["src/a.ts"] },
  });
  expect(knowledge.ok(), await knowledge.text()).toBeTruthy();
  return ((await knowledge.json()) as { knowledge: { id: string } }).knowledge.id;
}

async function choosePaletteOption(page: Page, title: string, project: string, index: number): Promise<void> {
  await page.getByRole("button", { name: textIn("zh-TW", "layout.searchSessionsKnowledgeOrJump") }).click();
  const palette = page.getByRole("dialog", { name: textIn("zh-TW", "common.searchOrJumpToA") });
  await palette.getByRole("combobox").fill(title);
  await palette
    .getByRole("option", { name: new RegExp(project) })
    .nth(index)
    .click();
}

test("choosing a Knowledge record in the palette opens that record, not every record with the same title @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const title = `Same fictional title ${tag}`;
  const alpha = await seedSameTitle(request, `Palette Alpha ${tag}`, title);
  await seedSameTitle(request, `Palette Beta ${tag}`, title);
  const history = page.getByTestId("knowledge-reader");

  await page.goto("/dashboard");
  // Today lays out as columns: its search box is in the list, and the navigation's own goes once the page is up.
  await expect(page.locator(".workbench__find")).toBeVisible();
  await choosePaletteOption(page, title, `Palette Alpha ${tag}`, 0);
  await expect(page).toHaveURL(new RegExp(`[?&]knowledge=${alpha.knowledgeId}(?:&|$)`));
  const url = new URL(page.url());
  expect(url.searchParams.get("project")).toBe(alpha.id);
  expect(url.searchParams.has("q")).toBe(false);
  await expect(history).toBeVisible();
  await expect(history).toContainText(`Body of Palette Alpha ${tag}`);
  await expect(history).not.toContainText(`Body of Palette Beta ${tag}`);
  const main = page.locator("main");
  await expect(main).toContainText(`Body of Palette Alpha ${tag}`);
  await expect(main).not.toContainText(`Body of Palette Beta ${tag}`);

  // Two records with one title in one project: the project filter alone cannot tell them apart, only the id can.
  const twin = await seedSameTitle(request, `Palette Twin ${tag}`, `Twin fictional title ${tag}`);
  const bodies = new Map([[twin.knowledgeId, `Body of Palette Twin ${tag}`]]);
  const secondBody = `Other wording for the twin ${tag}`;
  bodies.set(
    await addKnowledge(request, twin.root, "palette-rule-2", `Twin fictional title ${tag}`, secondBody),
    secondBody,
  );
  const opened = new Set<string>();
  // Design change: the reader stays on screen, so the next choice replaces it instead of following a closed panel.
  let previousId = new URL(page.url()).searchParams.get("knowledge");
  for (const index of [0, 1]) {
    await choosePaletteOption(page, `Twin fictional title ${tag}`, `Palette Twin ${tag}`, index);
    await expect.poll(() => new URL(page.url()).searchParams.get("knowledge")).not.toBe(previousId);
    const id = new URL(page.url()).searchParams.get("knowledge") ?? "";
    previousId = id;
    const body = bodies.get(id);
    expect(body, `opened ${id}`).toBeDefined();
    await expect(history).toBeVisible();
    for (const [otherId, text] of bodies) {
      if (otherId === id) await expect(history).toContainText(text);
      else await expect(history).not.toContainText(text);
    }
    opened.add(id);
  }
  expect([...opened].sort()).toEqual([...bodies.keys()].sort());
});

test("a link to an archived Knowledge says it is archived and opens only that record @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const title = `Archived fictional title ${tag}`;
  const alpha = await seedSameTitle(request, `Archive Alpha ${tag}`, title);
  await seedSameTitle(request, `Archive Beta ${tag}`, title);
  const archived = await request.patch(`/api/knowledge/${alpha.knowledgeId}`, {
    data: { projectRoot: alpha.root, status: "archived" },
  });
  expect(archived.ok()).toBeTruthy();

  await page.goto(`/knowledge/list?project=${alpha.id}&knowledge=${alpha.knowledgeId}`);
  const history = page.getByTestId("knowledge-reader");
  await expect(history.getByText(textIn("zh-TW", "knowledge.knowledgeIsArchived"))).toBeVisible();
  await expect(history).toContainText(`Body of Archive Alpha ${tag}`);
  await expect(page.locator("main")).not.toContainText(`Body of Archive Beta ${tag}`);
});

// The view asks the server for the project list once when a link names a project its cached list does not have yet.
// Every project-list request is held here until the test releases it, so the order of events is fixed.
async function holdProjectList(page: Page): Promise<{ asked: () => number; release: () => Promise<void> }> {
  const waiting: Array<() => Promise<void>> = [];
  let holding = true;
  let count = 0;
  await page.route(
    (url) => url.pathname === "/api/projects",
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      count += 1;
      if (!holding) return route.continue();
      // A request the page has aborted meanwhile can no longer be continued.
      await new Promise<void>((resolve) =>
        waiting.push(async () => resolve(await route.continue().catch(() => undefined))),
      );
    },
  );
  return {
    asked: () => count,
    release: async () => {
      holding = false;
      await Promise.all(waiting.splice(0).map((resume) => resume()));
    },
  };
}

test("a write event while the project list reloads does not turn a palette link into project not found @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const title = `Reload fictional title ${tag}`;
  await page.goto("/dashboard");
  await expect(page.getByTestId("page-view")).toBeVisible();
  const projects = await holdProjectList(page);
  // The new project's change events ask for the project list too; that answer is held, so the cache stays without it.
  const alpha = await seedSameTitle(request, `Reload Alpha ${tag}`, title);
  await expect.poll(projects.asked).toBeGreaterThan(0);
  const beforeChoice = projects.asked();
  await choosePaletteOption(page, title, `Reload Alpha ${tag}`, 0);
  // The view's own reload of the list is now in flight.
  await expect.poll(projects.asked).toBeGreaterThan(beforeChoice);
  const beforeWrite = projects.asked();
  await page.evaluate(() => {
    new EventSource("/api/events").addEventListener("changed", () => (document.body.dataset.changeTold = "yes"));
  });
  // Another tab or an Agent writes something: its change event leaves the view's reload on its way, and the list is
  // asked for once more when that has answered.
  const other = mkdtempSync(join(tmpdir(), "palette-fictional-other-"));
  roots.push(other);
  expect((await request.post("/api/projects", { data: { name: `Reload Other ${tag}`, rootPath: other } })).ok()).toBe(
    true,
  );
  await expect(page.locator("body")).toHaveAttribute("data-change-told", "yes");
  expect(projects.asked()).toBe(beforeWrite);
  await projects.release();
  await expect.poll(projects.asked).toBeGreaterThan(beforeWrite);

  // The link stays whole and opens; an aborted reload read as "no such project" would clear both and say so.
  const history = page.getByTestId("knowledge-reader");
  await expect(history).toContainText(`Body of Reload Alpha ${tag}`);
  const url = new URL(page.url());
  expect(url.searchParams.get("knowledge")).toBe(alpha.knowledgeId);
  expect(url.searchParams.get("project")).toBe(alpha.id);
  await expect(page.getByText(textIn("zh-TW", "knowledge.knowledgeProjectNotFound"))).toHaveCount(0);
});

test("a project list that fails to load says so and keeps the Knowledge link @cross-browser", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const title = `Offline fictional title ${tag}`;
  await page.goto("/dashboard");
  await expect(page.getByTestId("page-view")).toBeVisible();
  const projects = await holdProjectList(page);
  const alpha = await seedSameTitle(request, `Offline Alpha ${tag}`, title);
  await expect.poll(projects.asked).toBeGreaterThan(0);
  // From now on the project list cannot be reached at all.
  await page.route(
    (url) => url.pathname === "/api/projects",
    (route) => (route.request().method() === "GET" ? route.abort("connectionrefused") : route.continue()),
  );
  await choosePaletteOption(page, title, `Offline Alpha ${tag}`, 0);

  await expect(page.getByText(textIn("zh-TW", "knowledge.couldNotCheckKnowledgeProject"))).toBeVisible();
  await expect(page.getByText(textIn("zh-TW", "knowledge.knowledgeProjectNotFound"))).toHaveCount(0);
  const url = new URL(page.url());
  expect(url.searchParams.get("knowledge")).toBe(alpha.knowledgeId);
  expect(url.searchParams.get("project")).toBe(alpha.id);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
