import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { withAgentStore } from "./helpers/agent-store.js";
import { filterSelect } from "./helpers/filter-select.js";
import { tt } from "./helpers/i18n.js";

const roots: string[] = [];

test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function project(request: APIRequestContext, name: string) {
  const root = mkdtempSync(join(tmpdir(), "toasts-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name, rootPath: root } });
  const { id } = (await created.json()) as { id: string };
  await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } });
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `toasts-${id}`,
      title: "Pruned the rows",
      summary: "Fictional summary.",
      changedFiles: ["src/rows.ts"],
      verification: { status: "passed" },
      workSummary: {
        outcomes: ["Pruned"],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["Prune the last row"],
      },
    },
  });
  expect(saved.ok()).toBeTruthy();
  return { id, root, name, sessionId: ((await saved.json()) as { session: { id: string } }).session.id };
}

/** How much of `target` the toasts lie over, in square pixels. */
async function covered(page: Page, target: Locator): Promise<number> {
  const over = (await target.boundingBox())!;
  let area = 0;
  for (const toast of await page.locator(".ui-toast").all()) {
    const box = (await toast.boundingBox())!;
    const width = Math.min(over.x + over.width, box.x + box.width) - Math.max(over.x, box.x);
    const height = Math.min(over.y + over.height, box.y + box.height) - Math.max(over.y, box.y);
    area += Math.max(0, width) * Math.max(0, height);
  }
  return area;
}

/** Three copies in a row, whose notices say whether they worked; either way they stack. */
async function stackThree(page: Page, copy: Locator): Promise<void> {
  for (let count = 1; count <= 3; count += 1) {
    await copy.click();
    await expect(page.locator(".ui-toast")).toHaveCount(count);
  }
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 375, height: 667 },
]) {
  test(`three toasts leave the buttons of a small dialog free at ${viewport.width} wide`, async ({ page, request }) => {
    const { sessionId } = await project(request, "Toasts Dialog");
    await page.setViewportSize(viewport);
    await page.goto(`/sessions?session=${sessionId}`);
    const panel = page.locator(".ui-side-panel");
    await stackThree(page, panel.getByRole("button", { name: tt("session.copyLink"), exact: true }));
    await panel.getByRole("button", { name: tt("session.moreActions"), exact: true }).click();
    await page.getByRole("menuitem", { name: tt("session.voidSession") }).click();
    const dialog = page.getByRole("dialog", { name: tt("session.voidSession") });
    for (const button of await dialog.locator(".ui-dialog__footer").getByRole("button").all()) {
      await expect.poll(() => covered(page, button), { timeout: 20_000 }).toBe(0);
    }
    await expect(page.locator(".ui-toast")).toHaveCount(3);
    await expect(page.locator(".ui-toast").first()).toBeInViewport({ ratio: 1 });
  });
}

test("toasts do not climb over the bar of a panel to clear a pager in it, on a low screen", async ({
  page,
  request,
}) => {
  const { id } = await project(request, "Toasts Panel");
  expect(
    (
      await request.post("/api/outstanding-cleanup/requests", { data: { projectId: id, idempotencyKey: `tidy-${id}` } })
    ).ok(),
  ).toBeTruthy();
  await page.setViewportSize({ width: 700, height: 375 });
  await page.goto(`/sessions/outstanding?itemProject=${id}`);
  await page.getByRole("button", { name: tt("outstanding.tidyOpenItems"), exact: true }).click();
  const panel = page.getByRole("dialog", { name: tt("outstanding.tidyOpenItems"), exact: true });
  const copy = panel.getByRole("button", { name: tt("common.copyAgentInstruction"), exact: true });
  await copy.click();
  await copy.click();
  await expect(page.locator(".ui-toast")).toHaveCount(2);
  await panel
    .locator(".ui-box__footer")
    .first()
    .evaluate((footer) => {
      let scroller = footer.parentElement!;
      while (scroller.scrollHeight <= scroller.clientHeight + 1) scroller = scroller.parentElement!;
      scroller.scrollTop += footer.getBoundingClientRect().top - 190;
    });
  await copy.dispatchEvent("click");
  await expect(page.locator(".ui-toast")).toHaveCount(3);
  await expect
    .poll(() => covered(page, panel.getByRole("button", { name: tt("outstanding.closeOpenItemCleanup") })), {
      timeout: 20_000,
    })
    .toBe(0);
});

test("only an answer of the Agent says that candidates arrived, not another project in the filter", async ({
  page,
  request,
}) => {
  const asked = await project(request, `Toasts Asked ${Date.now()}`);
  const other = await project(request, `Toasts Other ${Date.now()}`);
  const created = await request.post("/api/knowledge/candidate-requests", { data: { projectRoot: asked.root } });
  const { request: open } = (await created.json()) as { request: { id: string } };
  const arrived = page.getByText(
    tt("knowledge.theAgentSubmittedKnowledgeCandidatesForPleaseReview", { project: asked.name }),
  );
  const requests = page.waitForResponse(/\/api\/knowledge\/candidates\?/);
  await page.goto(`/knowledge/decisions?project=${asked.id}`);
  await requests;
  const filter = filterSelect(page.locator("header"), tt("common.project"));
  const wrongNoticeWithinMs = 1_500; // Not a hang bound: the time a wrong notice is given to show.
  for (const id of [other.id, "", other.id, asked.id]) {
    await filter.selectOption(id);
    // A notice goes away by itself, so waiting for none to be left would pass after a wrong one.
    await expect(arrived.waitFor({ timeout: wrongNoticeWithinMs })).rejects.toThrow();
  }

  withAgentStore((store) => {
    store.getKnowledgeCandidateContext({ projectRoot: asked.root });
    const sent = store.submitKnowledgeCandidates({
      requestId: open.id,
      candidates: [
        {
          sourceSessionId: asked.sessionId,
          kind: "gotcha",
          title: "Prune in winter",
          body: "Fictional rule.",
          rationale: "Fictional reason.",
        },
      ],
    });
    expect(sent.outcome).toBe("knowledge_candidates_submitted");
  });
  await expect(arrived).toBeVisible({ timeout: 15_000 });
});
