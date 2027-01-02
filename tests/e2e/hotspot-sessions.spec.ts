import { rmSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { tt, ttPattern } from "./helpers/i18n.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

let root = "";
let projectId = "";
test.beforeAll(async ({ request }) => {
  root = makeTemporaryDirectory("hotspot-fictional-");
  const project = await request.post("/api/projects", { data: { name: "Hotspot Orchard", rootPath: root } });
  projectId = ((await project.json()) as { id: string }).id;
  expect((await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  // One more than the list's page.
  for (let i = 0; i < 21; i++) {
    const response = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `hotspot-members-${root}-${i}`,
        title: `Hotspot fictional work ${i}`,
        summary: "Fictional evidence.",
        changedFiles: ["src/orchard.ts"],
        verification: { status: "passed" },
        completedAt: new Date(Date.now() - (21 - i) * 60_000).toISOString(),
      },
    });
    expect(response.ok()).toBeTruthy();
  }
});
test.afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test("lists every Session of a file hotspot and opens one", async ({ page }) => {
  // Other tests write to the same server meanwhile, and a write starts the list over at its first page.
  await page.route("**/api/events", () => undefined);
  await page.goto(`/graph/hotspots?project=${projectId}`);
  const row = page.getByTestId("graph-hotspots").getByTestId("hotspot").filter({ hasText: "src/orchard.ts" });
  await row.getByRole("button").click();
  const all = page.getByTestId("hotspot-all-sessions");
  await all.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: tt("graph.hotspotWorkRecords") });
  await expect(panel.getByTestId("hotspot-session")).toHaveCount(20);
  await expect(panel.getByTestId("hotspot-sessions-meta")).toContainText("Hotspot Orchard");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(all).toBeFocused();

  await page.keyboard.press("Enter");
  await panel.getByTestId("hotspot-sessions-more").click();
  await expect(panel.getByTestId("hotspot-session")).toHaveCount(21);
  await expect(panel.getByTestId("hotspot-sessions-more")).toBeHidden();
  await panel.getByRole("button", { name: "Hotspot fictional work 0", exact: true }).click();
  // The Session stands beside the list, in the reader's place.
  const detail = page.getByRole("region", { name: tt("session.sessionDetails") });
  await expect(detail).toContainText("Hotspot fictional work 0");
  await expect(panel).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
  await expect(all).toBeFocused();
  await expect(row).toContainText(ttPattern("graph.changeCount"));
});

test("finds a file by its name, and lets go of the search over all time", async ({ page, request }) => {
  const response = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `hotspot-find-${root}`,
      title: "Find fictional work",
      summary: "Fictional evidence.",
      changedFiles: ["src/orchard.ts", "docs/harvest.md"],
      verification: { status: "passed" },
    },
  });
  expect(response.ok()).toBeTruthy();
  await page.goto(`/graph/hotspots?project=${projectId}`);
  const board = page.getByTestId("graph-hotspots");
  const files = board.getByTestId("hotspot");
  const orchard = files.filter({ hasText: "src/orchard.ts" });
  const harvest = files.filter({ hasText: "docs/harvest.md" });
  const search = board.getByRole("searchbox", { name: tt("graph.findFileName") });
  await expect(orchard).toBeVisible();

  await search.fill("HARVEST");
  await expect(orchard).toHaveCount(0);
  await expect(harvest).toBeVisible();
  await expect(files).toHaveCount(1);

  await search.fill("");
  await expect(orchard).toBeVisible();

  await search.fill("lighthouse");
  await expect(board.getByText(tt("graph.noFileMatches", { text: "lighthouse" }))).toBeVisible();
  await board.getByRole("button", { name: tt("graph.clearSearch") }).click();
  await expect(orchard).toBeVisible();

  await search.fill("harvest");
  await expect(orchard).toHaveCount(0);
  await board.getByRole("combobox", { name: tt("graph.chooseHotspotPeriod") }).selectOption("all");
  await expect(search).toBeDisabled();
  await expect(search).toHaveValue("");
  await expect(orchard).toBeVisible();
  await expect(board.getByRole("alert")).toHaveCount(0);
});

test("splits a file's changes into failed, never run and everything else @cross-browser", async ({ page, request }) => {
  const results = [
    { status: "passed" },
    { status: "passed", gaps: ["Not tried on a phone."] },
    { status: "in_progress" },
    { status: "failed" },
    { status: "not_run" },
    { status: "not_run" },
  ] as const;
  for (const [i, verification] of results.entries()) {
    const response = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `hotspot-split-${root}-${i}`,
        title: `Split fictional work ${i}`,
        summary: "Fictional evidence.",
        changedFiles: ["src/split.ts"],
        verification,
      },
    });
    expect(response.ok()).toBeTruthy();
  }
  await page.goto(`/graph/hotspots?project=${projectId}`);
  const board = page.getByTestId("graph-hotspots");
  await board.getByTestId("hotspot").filter({ hasText: "src/split.ts" }).getByRole("button").click();
  const detail = board.getByTestId("hotspot-detail");
  await expect(detail).toContainText(tt("graph.changedWithFailures", { total: 6, failed: 1 }));
  for (const [label, count] of [
    ["graph.verificationPassed", 1],
    ["common.partiallyVerified", 1],
    ["graph.failedSegment", 1],
    // Only never run is "no verification", as over all time; the one in progress is told apart.
    ["graph.noVerification", 2],
    ["graph.restSegment", 1],
  ] as const) {
    await expect(detail).toContainText(`${tt(label)} ${count}`);
  }
  await expect(board.getByTestId("hotspot-recent").getByRole("heading")).toHaveText(tt("graph.lastFive"));
  await expect(board.getByTestId("hotspot-recent").locator("time").first()).toHaveText(/^\d+ 月 \d+ 日$/);

  // Over all time the passes are not counted: only failed and never run are told apart.
  await board.getByRole("combobox", { name: tt("graph.chooseHotspotPeriod") }).selectOption("all");
  await board.getByTestId("hotspot").filter({ hasText: "src/split.ts" }).getByRole("button").click();
  for (const [label, count] of [
    ["graph.otherSegment", 3],
    ["graph.failedSegment", 1],
    ["graph.noVerification", 2],
  ] as const) {
    await expect(detail).toContainText(`${tt(label)} ${count}`);
  }
});
