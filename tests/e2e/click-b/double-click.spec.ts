// Findings B1, B4, B5, B15 and B16: what the second half of a double click does once the first half has moved the screen on.
import { expect, test, type Page } from "@playwright/test";
import { letPass } from "../../helpers/waits.js";
import { tt } from "../helpers/i18n.js";
import { addRule, addSession, closeSite, doubleClickByHand, openSite, rows, type Site } from "./site.js";

/** A press that does nothing leaves nothing to wait for. */
const secondPressActs = () => letPass(1000, "what the second press starts has to show by then");

let site: Site;
test.beforeEach(async () => {
  site = await openSite("double-click");
});
test.afterEach(() => closeSite(site));

/** As an Agent proposes them. */
function submitCandidates(sourceSessionId: string, titles: string[]): void {
  site.store.requestKnowledgeCandidates(site.root);
  const context = site.store.getKnowledgeCandidateContext({ projectRoot: site.root });
  if (context.outcome !== "knowledge_candidate_context") throw new Error(context.outcome);
  site.store.submitKnowledgeCandidates({
    requestId: context.request.id!,
    candidates: titles.map((title) => ({
      sourceSessionId,
      kind: "gotcha" as const,
      title,
      body: "Made up.",
      rationale: "It squeaks.",
    })),
  });
}

/** Each of a work of its own. */
function submitDecisions(texts: string[]): void {
  for (const text of texts) {
    const decisions = [{ text, origin: "agent_autonomous" as const }];
    addSession(site, `Work of ${text}`, {
      workSummary: { outcomes: [], scope: [], decisions, verification: [], nextSteps: [] },
    });
  }
}

test("B1: a double click on Confirm leaves the next decision alone", async ({ page }) => {
  submitDecisions(["Decision 1", "Decision 2", "Decision 3"]);
  const waiting = () => rows(site, "session_decisions").filter((row) => row.review_status === "pending").length;
  await page.goto(`${site.server.url}/knowledge/pending`);
  const confirm = page.getByRole("main").getByRole("button", { name: tt("common.confirm"), exact: true });
  await expect(page.getByRole("main").getByRole("heading", { name: "Decision 3" })).toBeVisible();
  expect(waiting()).toBe(3);
  await doubleClickByHand(page, confirm, () =>
    expect(page.getByRole("main").getByRole("heading", { name: "Decision 2" })).toBeVisible(),
  );
  await expect.poll(waiting).toBeLessThan(3);
  await secondPressActs();
  expect(waiting()).toBe(2);
});

test("B1: a double click on Accept leaves the next candidate alone", async ({ page }) => {
  const sourceSessionId = addSession(site, "Oil the gate");
  submitCandidates(sourceSessionId, ["Hinge", "Latch", "Bolt"]);
  const waiting = () => rows(site, "knowledge_candidates").filter(({ status }) => status === "proposed").length;
  await page.goto(`${site.server.url}/knowledge/candidates`);
  const listed = page.getByTestId("knowledge-candidate-row");
  await expect(listed).toHaveCount(3);
  await listed.first().getByRole("button").click();
  const accept = page.getByRole("main").getByRole("button", { name: tt("knowledge.accept"), exact: true });
  await doubleClickByHand(page, accept, () => expect(listed).toHaveCount(2));
  await secondPressActs();
  expect(waiting()).toBe(2);
});

test("B1: double clicks on Mark done, Not needed and Reopen leave the next open item alone", async ({ page }) => {
  const nextSteps = ["Fix the fence", "Fill the trough", "Paint the shed", "Mend the net"];
  addSession(site, "Left work", {
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
  });
  const open = () => rows(site, "outstanding_items").filter(({ status }) => status === "pending").length;
  expect(open()).toBe(4);
  await page.goto(`${site.server.url}/sessions/outstanding`);
  const heading = page.getByRole("main").getByRole("heading", { level: 2 }).last();
  const press = async (label: string) => {
    const before = (await heading.textContent())!;
    const button = page.getByRole("main").getByRole("button", { name: label, exact: true });
    await doubleClickByHand(page, button, () => expect(heading).not.toHaveText(before));
    await secondPressActs();
  };
  await expect(heading).toHaveText(nextSteps[0]!);
  for (const [label, left] of [
    [tt("outstanding.markDoneAction"), 3],
    [tt("outstanding.markDoneAction"), 2],
    [tt("outstanding.notNeededShort"), 1],
  ] as const) {
    await press(label);
    expect(open()).toBe(left);
  }
  await page.goto(`${site.server.url}/sessions/outstanding?itemStatus=completed`);
  await expect(
    page.getByRole("main").getByRole("button", { name: tt("outstanding.reopen"), exact: true }),
  ).toBeVisible();
  await press(tt("outstanding.reopen"));
  expect(open()).toBe(2);
});

test("B1: a double click on Snooze leaves the next one on Today", async ({ page }) => {
  submitDecisions(["First decision", "Second decision", "Third decision"]);
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/attention")) sent.push(request.url());
  });
  await page.goto(`${site.server.url}/dashboard`);
  const title = page.getByTestId("attention-reader").getByRole("heading", { level: 2 });
  const before = (await title.textContent())!;
  const snooze = page
    .getByTestId("attention-reader")
    .getByRole("button", { name: tt("attention.snooze"), exact: true });
  await doubleClickByHand(page, snooze, () => expect(title).not.toHaveText(before));
  await secondPressActs();
  expect(sent).toHaveLength(1);
});

test("B5: a double click on Archive leaves the other rules in effect", async ({ page }) => {
  const replaced = addRule(site, "First rule");
  const rules = [1, 2, 3].map((at) => addRule(site, `Side rule ${at}`, replaced));
  const active = () =>
    rows(site, "knowledge").filter(({ id, status }) => rules.includes(String(id)) && status === "active").length;
  await page.goto(`${site.server.url}/knowledge/list?knowledge=${rules[0]}`);
  await page.getByRole("link", { name: tt("knowledge.fork.decide") }).click();
  const shown = page.getByTestId("knowledge-fork-rule");
  await expect(shown).toHaveCount(3);
  expect(active()).toBe(3);
  await doubleClickByHand(page, shown.first().getByRole("button"), () => expect(shown).toHaveCount(2));
  await expect.poll(active).toBeLessThan(3);
  await secondPressActs();
  expect(active()).toBe(2);
});

/** Keeps the writes to `path` waiting, as a slow server does. */
async function holdWrites(page: Page, path: RegExp): Promise<{ seen: () => number; release: () => void }> {
  let seen = 0;
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(path, async (route) => {
    if (route.request().method() !== "GET") {
      seen += 1;
      await released;
    }
    await route.continue();
  });
  return { seen: () => seen, release };
}

test("B4: a double click on Accept sends the answer once", async ({ page }) => {
  const sourceSessionId = addSession(site, "Oil the gate");
  submitCandidates(sourceSessionId, ["Hinge"]);
  await page.goto(`${site.server.url}/knowledge/candidates`);
  await page.getByTestId("knowledge-candidate-row").getByRole("button").click();
  const held = await holdWrites(page, /\/api\/knowledge\/candidates\//);
  const accept = page.getByRole("main").getByRole("button", { name: tt("knowledge.accept"), exact: true });
  await doubleClickByHand(page, accept, () => expect.poll(held.seen).toBe(1));
  held.release();
  await expect.poll(() => rows(site, "knowledge_candidates")[0]?.status).toBe("accepted");
  await secondPressActs();
  expect(held.seen()).toBe(1);
});

test("B15: a double click on Reopen stays in the cleanup panel", async ({ page }) => {
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const nextSteps = ["Fix the fence", "Fill the trough"];
  const workSummary = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps };
  addSession(site, "Left work", { workSummary, completedAt: at(20) });
  const done = addSession(site, "Later work", { completedAt: at(10) });
  const asked = site.store.createOutstandingCleanupRequest({ projectId: site.projectId, idempotencyKey: "clean" });
  if (!("request" in asked) || !asked.request) throw new Error(asked.outcome);
  const requestId = asked.request.id;
  const context = site.store.getOutstandingCleanupContext({ requestId });
  if (context.outcome !== "outstanding_cleanup_context") throw new Error(context.outcome);
  const ids = context.items.map(({ id }) => id);
  const sent = site.store.submitOutstandingCleanupProposals({
    requestId,
    idempotencyKey: "verdicts",
    examinedItemIds: ids,
    proposals: ids.map((itemId) => ({
      itemId,
      status: "completed" as const,
      reason: "Done later.",
      evidenceSessionIds: [done],
    })),
  });
  expect(sent.outcome).toBe("outstanding_cleanup_proposals_submitted");
  await page.goto(
    `${site.server.url}/sessions/outstanding?itemProject=${site.projectId}&cleanup=review&cleanupRequest=${requestId}`,
  );
  const panel = page.getByRole("dialog", { name: tt("outstanding.tidyOpenItems"), exact: true });
  const reopen = panel.getByRole("button", { name: tt("outstanding.reopenItem", { text: "" }) });
  await expect(reopen).toHaveCount(2);
  await doubleClickByHand(page, reopen.first(), () => expect(reopen).toHaveCount(1));
  await secondPressActs();
  expect(await panel.isVisible()).toBe(true);
});

test("B16: a double click on Remove section leaves the next section in the draft", async ({ page }) => {
  const sourceSessionIds = [addSession(site, "Ropes")];
  const named = { projectRoot: site.root, slug: "architecture" };
  site.store.requestKnowledgePageUpdate(named);
  const read = site.store.getKnowledgePageContext(named);
  if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
  const sections = ["One", "Two", "Three"].map((heading) => ({ heading, content: "Made up.", sourceSessionIds }));
  const input = { ...named, idempotencyKey: "first", reviewToken: read.reviewToken, sections };
  expect(site.store.saveKnowledgePage(input).outcome).toBe("knowledge_page_saved");
  await page.goto(`${site.server.url}/knowledge/pages`);
  await page
    .getByTestId("knowledge-page-reader")
    .getByRole("button", { name: tt("knowledge.editedByHand") })
    .click();
  const dialog = page.getByRole("dialog", { name: tt("knowledge.editKnowledgePage") });
  const headings = dialog.getByRole("textbox", { name: tt("knowledge.sectionTitle") });
  await expect(headings).toHaveCount(3);
  const remove = dialog.getByRole("button", { name: tt("knowledge.removeSection", { value: 1 }) });
  await doubleClickByHand(page, remove, () => expect(headings).toHaveCount(2));
  await secondPressActs();
  await expect(headings.first()).toHaveValue("Two", { timeout: 3000 });
});
