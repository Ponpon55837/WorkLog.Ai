// A record the address names that cannot be opened is never stood in for by another one. Synthetic data only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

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
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: project.root,
      idempotencyKey: `named-${tag}`,
      title: `Named source ${tag}`,
      changedFiles: [],
      summary: "Fictional session.",
      verification: { status: "passed" },
      workSummary: {
        outcomes: [],
        scope: [],
        verification: [],
        nextSteps: [],
        decisions: [{ text: `Fictional waiting decision ${tag}`, origin: "agent_autonomous" }],
      },
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();

  await page.goto(`/knowledge/decisions?project=${project.id}&decision=${NO_SUCH_ID}`);
  await expect(page.locator(".ui-empty", { hasText: tt("knowledge.decisionNotFound") })).toBeVisible();
  await expect(page.getByTestId("agent-decision-reader")).toHaveCount(0);
  // Picking a record is what opens one again.
  await page.getByTestId("agent-decision-item").getByRole("button").first().click();
  await expect(page.getByTestId("agent-decision-reader")).toBeVisible();

  await page.goto(`/knowledge/pages?knowledgePage=${NO_SUCH_ID}`);
  await expect(page.locator(".ui-empty", { hasText: tt("format.knowledgePageNotListed") })).toBeVisible();
  await expect(page.getByTestId("knowledge-page-reader")).toHaveCount(0);
});
