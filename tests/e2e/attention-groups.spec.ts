import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { AttentionItem, AttentionPage } from "../../packages/core/src/index.js";
import { tt } from "./helpers/i18n.js";

interface Orchard {
  id: string;
  name: string;
  root: string;
}

const roots: string[] = [];
let written = 0;

test.afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function post(request: APIRequestContext, path: string, data: unknown): Promise<unknown> {
  const response = await request.post(path, { data });
  expect(response.ok(), `${path} ${await response.text()}`).toBeTruthy();
  return response.json();
}

async function orchard(request: APIRequestContext, name: string): Promise<Orchard> {
  const root = mkdtempSync(join(tmpdir(), "attention-groups-fictional-"));
  roots.push(root);
  // A run of the same tests before this one left projects of the same names.
  const unique = `${name} ${root.slice(-6)}`;
  const { id } = (await post(request, "/api/projects", { name: unique, rootPath: root })) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  return { id, name: unique, root };
}

async function finalize(
  request: APIRequestContext,
  { root }: Orchard,
  work: { decisions?: number; nextSteps?: string[]; contradicted?: string[]; missing?: boolean },
): Promise<void> {
  await post(request, "/api/work/finalize", {
    projectRoot: root,
    idempotencyKey: `${root}-${(written += 1)}`,
    title: `Fictional work ${written}`,
    summary: "Fictional work.",
    contradictedKnowledgeIds: work.contradicted ?? [],
    changedFiles: work.missing ? [] : ["src/fictional.ts"],
    verification: { status: work.missing ? "not_run" : "passed" },
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: Array.from({ length: work.decisions ?? 0 }, (_, index) => ({
        text: `Fictional decision ${written}-${index}`,
        origin: "agent_autonomous",
      })),
      verification: [],
      nextSteps: work.nextSteps ?? [],
    },
  });
}

/**
 * One row of each other kind these requests can make: two rules in doubt, a requested page, a backfill request and
 * unfinished items. A Session written through them always states its details, so none lacks any.
 */
async function otherKinds(request: APIRequestContext, project: Orchard): Promise<void> {
  const contradicted: string[] = [];
  for (const key of ["one", "two"]) {
    const saved = (await post(request, "/api/knowledge", {
      projectRoot: project.root,
      idempotencyKey: `rule-${key}`,
      kind: "gotcha",
      title: `Fictional rule ${key}`,
      body: `Fictional rule ${key}.`,
      appliesTo: ["src/other.ts"],
    })) as { knowledge: { id: string } };
    contradicted.push(saved.knowledge.id);
  }
  await finalize(request, project, { contradicted, nextSteps: ["One", "Two"] });
  await finalize(request, project, { missing: true });
  await post(request, "/api/knowledge-pages/update-requests", { projectRoot: project.root, slug: "architecture" });
  await post(request, "/api/backfill/metadata-requests", { projectId: project.id });
}

async function listed(request: APIRequestContext, query: string): Promise<AttentionPage> {
  return (await (await request.get(`/api/attention?${query}`)).json()) as AttentionPage;
}

async function open(page: Page, filter: { project?: Orchard; kind?: string } = {}): Promise<Locator> {
  const query = new URLSearchParams();
  if (filter.project) query.set("attentionProject", filter.project.id);
  if (filter.kind) query.set("attentionKind", filter.kind);
  await page.goto(`/dashboard?${query}`);
  return page.getByTestId("attention-box");
}

const rows = (box: Locator) => box.getByRole("list", { name: tt("attention.list") }).locator(":scope > li");
const groupTitle = (count: number) => tt("attention.groupTitles.decision", { count });
const groupOf = (box: Locator, project: Orchard, count: number) =>
  box
    .getByTestId("attention-group")
    .filter({ hasText: project.name })
    .filter({ hasText: groupTitle(count) });

// A merged row opens on its title; one that heads the list on a wide screen is open already.
async function unfold(page: Page, group: Locator): Promise<void> {
  // The reader opens only after the page has chosen its first pointer, and with it what to unfold.
  await expect(page.getByTestId("attention-reader")).toBeVisible();
  const title = group.locator(".today-row__title").first();
  if ((await title.getAttribute("aria-expanded")) !== "true") await title.click();
  await expect(group.getByRole("list")).toBeVisible();
}

test("200 decisions of one project are one counted row, and the other kinds are on the first page @cross-browser", async ({
  page,
  request,
}) => {
  const busy = await orchard(request, "Busy");
  await otherKinds(request, busy);
  for (let left = 200; left > 0; left -= 20) await finalize(request, busy, { decisions: 20 });
  let reads = 0;
  page.on(
    "request",
    (sent) => (reads += sent.url().includes("/api/attention?") && sent.url().includes("cursor=") ? 1 : 0),
  );

  const box = await open(page);
  const group = groupOf(box, busy, 200);
  await expect(group).toHaveCount(1);
  for (const kind of ["backfill", "knowledge", "knowledgePage", "outstanding"] as const)
    await expect(
      rows(box)
        .filter({ hasText: busy.name })
        .filter({ has: page.getByRole("img", { name: tt(`attention.kinds.${kind}`), exact: true }) }),
    ).not.toHaveCount(0);
  expect(reads).toBe(0);

  await unfold(page, group);
  await expect(group.getByRole("listitem")).toHaveCount(4);
  await expect(group).toContainText(tt("attention.groupMore", { count: 197 }));
  await expect(group.getByRole("link", { name: tt("attention.openSource") }).first()).toHaveAttribute(
    "href",
    new RegExp(`/knowledge/decisions\\?project=${busy.id}`),
  );
});

test("one project keeps a row per kind, one kind a row per project, and both list single reminders @cross-browser", async ({
  page,
  request,
}) => {
  const [first, second] = [await orchard(request, "First"), await orchard(request, "Second")];
  await otherKinds(request, first);
  await finalize(request, first, { decisions: 5 });
  await finalize(request, second, { decisions: 1 });

  let box = await open(page, { project: first });
  // Decisions, rules in doubt, the page, the backfill request and unfinished items.
  await expect(rows(box)).toHaveCount(5);
  await expect(box.getByTestId("attention-group")).toHaveCount(2);
  await expect(groupOf(box, first, 5)).toHaveCount(1);
  await expect(box.getByTestId("attention-merged")).toHaveText(tt("attention.mergedRows", { rows: 5 }));
  // All of it is on screen, so there is nothing to say of how much is shown.
  await expect(box.getByTestId("attention-shown")).toHaveCount(0);

  box = await open(page, { kind: "decision" });
  await expect(groupOf(box, first, 5)).toHaveCount(1);
  // One decision is that decision, which the reader settles.
  const single = rows(box).filter({ hasText: second.name });
  await expect(single).toHaveCount(1);
  await single.getByRole("button").click();
  await expect(page.getByTestId("attention-reader").getByRole("button", { name: tt("common.confirm") })).toBeVisible();
  await expect(single.getByTestId("attention-group")).toHaveCount(0);

  box = await open(page, { project: first, kind: "decision" });
  await expect(rows(box)).toHaveCount(5);
  await expect(box.getByTestId("attention-group")).toHaveCount(0);
});

test("a group shrinks to a single reminder and to nothing as its members are put away @cross-browser", async ({
  page,
  request,
}) => {
  const project = await orchard(request, "Quiet");
  await finalize(request, project, { decisions: 3 });
  const box = await open(page, { project });
  const hide = async () => {
    await page
      .getByTestId("attention-reader")
      .getByRole("button", { name: tt("attention.preferenceActions") })
      .click();
    await page.getByRole("menuitem", { name: tt("attention.hide"), exact: true }).click();
  };
  await expect(groupOf(box, project, 3)).toHaveCount(1);
  await unfold(page, groupOf(box, project, 3));

  await hide();
  // The group stays open, so the next member can be put away from it.
  await expect(groupOf(box, project, 2).getByRole("listitem")).toHaveCount(2);
  await hide();
  await expect(box.getByTestId("attention-group")).toHaveCount(0);
  await expect(rows(box)).toHaveCount(1);
  await hide();
  await expect(box).toContainText(tt("attention.allSuppressed", { count: 3 }));
  await expect(rows(box)).toHaveCount(0);
});

for (const { change, act, count } of [
  {
    change: "a decision was added to a row below",
    act: (request: APIRequestContext, { below }: { below: Orchard }) => finalize(request, below, { decisions: 1 }),
    count: { below: 4, above: 3 },
  },
  {
    change: "the newest of the row above was reviewed",
    act: async (request: APIRequestContext, { above }: { above: Orchard }) => {
      const [newest] = (await listed(request, `projectId=${above.id}&kind=decision`)).items as AttentionItem[];
      const { sourceId } = newest!;
      const reviewed = await request.patch(`/api/session-decisions/${sourceId}/review`, {
        data: { projectRoot: above.root, reviewStatus: "confirmed" },
      });
      expect(reviewed.ok()).toBeTruthy();
    },
    count: { below: 3, above: 2 },
  },
]) {
  test(`loading more after ${change} reads the list again and shows each row once @cross-browser`, async ({
    page,
    request,
  }) => {
    const below = await orchard(request, "Below");
    for (let i = 0; i < 3; i += 1) await finalize(request, below, { decisions: 1 });
    const above = await orchard(request, "Above");
    for (let i = 0; i < 3; i += 1) await finalize(request, above, { decisions: 1 });
    // One row to a page, and no change event: only the refused cursor can say that the list moved.
    await page.route("**/api/events", (route) => route.abort());
    await page.route("**/api/attention?*", (route) =>
      route.continue({ url: route.request().url().replace("limit=50", "limit=1") }),
    );
    const refused: string[] = [];
    page.on("response", (response) => {
      if (response.url().includes("cursor=")) void response.text().then((body) => refused.push(body));
    });
    const box = await open(page, { kind: "decision" });
    await expect(rows(box)).toHaveCount(1);
    await expect(rows(box)).toContainText(groupTitle(3));

    await act(request, { below, above });
    await box.getByTestId("attention-more").click();

    await expect(rows(box)).toHaveCount(2);
    for (const [project, members] of [
      [below, count.below],
      [above, count.above],
    ] as const)
      await expect(groupOf(box, project, members)).toHaveCount(1);
    expect(refused[0]).toContain("data_changed");
    await expect(box.getByRole("alert")).toHaveCount(0);
  });
}
