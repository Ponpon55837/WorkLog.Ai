// What clicking through the changed pages found. Synthetic data only. `test.fail` marks a finding that still stands; it
// becomes an ordinary test with the fix. Every step before the last expectation holds today.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { tt, ttPattern } from "../helpers/i18n.js";
import { addPage, addWork, closeShop, openShop, paste, read, send, type Shop } from "./shop.js";

let shop: Shop;

test.beforeEach(async ({ request }) => {
  shop = await openShop(request);
});

test.afterEach(async () => {
  await closeShop(shop);
});

test("H1: a paused project still says how many works it holds", async ({ page, request }) => {
  test.fail();
  for (const title of ["Paint the door", "Oil the hinge", "Sweep the floor"]) await addWork(request, shop, title);
  await page.goto(`${shop.server.url}/projects`);
  const detail = page.locator("main");
  await expect(detail.getByText(tt("manage.workCount", { n: 3 }), { exact: true })).toBeVisible();
  await detail.getByRole("radio", { name: tt("manage.recordPaused") }).click();
  await expect(
    page.getByText(tt("projects.projectStatusChanged", { name: "Harbour shop", value: tt("status.paused") })),
  ).toBeVisible();
  const stored = await read<{ projects: { sessions: number }[] }>(request, `${shop.server.url}/api/export/projects`);
  expect(stored.projects[0]?.sessions).toBe(3);
  await page.reload();
  await expect(detail.getByText(tt("manage.deleteThisProjectCountHint", { n: 3 }))).toBeVisible();
});

test("H2: the heatmap of a report counts the works the report counts", async ({ page, request }) => {
  test.fail();
  await addWork(request, shop, "Paint the door");
  await addWork(request, shop, "Oil the hinge", { verification: { status: "in_progress" } });
  await page.goto(`${shop.server.url}/reports/overview?period=day`);
  await expect(page.getByRole("heading", { name: tt("reports.completedTitle", { count: 1 }) })).toBeVisible();
  await page.goto(`${shop.server.url}/reports/trend?period=day`);
  await expect(page.getByText(tt("reports.heatmapTotal", { count: 1 }))).toBeVisible();
});

test("M1: a reload warns before it drops what was typed in the Session editor", async ({ page, request }) => {
  test.fail();
  const id = await addWork(request, shop, "Paint the door");
  await page.goto(`${shop.server.url}/sessions?session=${id}`);
  await page.getByRole("button", { name: tt("session.editSession") }).click();
  const summary = page
    .getByRole("dialog", { name: tt("session.editSession") })
    .getByRole("textbox", { name: ttPattern("session.summary") });
  await summary.click();
  await summary.pressSequentially(" Typed by hand.");
  let warned = false;
  page.on("dialog", (dialog) => {
    warned = true;
    void dialog.accept();
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Paint the door" })).toBeVisible();
  const kept = await page.getByText("Typed by hand.").count();
  expect(warned || kept > 0).toBe(true);
});

test("M2: a field that cuts a long paste says so", async ({ page, request }) => {
  test.fail();
  const id = await addWork(request, shop, "Paint the door");
  await page.goto(`${shop.server.url}/sessions?session=${id}`);
  await page.getByRole("button", { name: tt("session.editSession") }).click();
  const dialog = page.getByRole("dialog", { name: tt("session.editSession") });
  const field = dialog.getByRole("textbox", { name: ttPattern("session.verificationNotes") });
  await field.click();
  await paste(page, `${"a".repeat(2_500)}END`);
  const held = await field.inputValue();
  const told = /2,?000|2,?503|上限|超過|太長/.test(await dialog.innerText());
  expect(held.endsWith("END") || told).toBe(true);
});

test("M3: a permanent deletion shows that it is under way", async ({ page, request }) => {
  test.fail();
  const id = await addWork(request, shop, "Paint the door");
  await send(request, "patch", `${shop.server.url}/api/sessions/${id}/void`, { voided: true, reason: "Test" });
  await page.route("**/api/sessions/*", async (route) => {
    if (route.request().method() === "DELETE") await new Promise((resolve) => setTimeout(resolve, 4_000));
    await route.continue();
  });
  await page.goto(`${shop.server.url}/sessions?session=${id}`);
  const remove = page.getByRole("button", { name: tt("session.deletePermanently"), exact: true });
  await remove.click();
  const sent = page.waitForRequest((request) => request.method() === "DELETE");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: tt("session.deletePermanently") })
    .click();
  await sent;
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const busy = page.locator("main [aria-busy=true]");
  const disabled = page.getByRole("button", { name: ttPattern("session.deletePermanently"), disabled: true });
  await expect(busy.or(disabled).first()).toBeVisible({ timeout: 2_000 });
});

test("M4: a page changed just before Enter opens at its section or says why not", async ({ page, request }) => {
  const source = await addWork(request, shop, "Paint the door");
  const filler = Array.from({ length: 12 }, (_, line) => `- Routine note ${line + 1}`).join("\n");
  const sections = (last: string) =>
    [
      ...["Ropes", "Fenders", "Lights"].map((heading) => ({ heading, content: filler })),
      { heading: last, content: "Drain the bilgepump." },
    ].map((section) => ({ ...section, sourceSessionIds: [source] }));
  const pageId = addPage(shop, "notes", sections("Winter 0"));
  await page.goto(`${shop.server.url}/knowledge/pages?project=${shop.id}&knowledgePage=${pageId}`);
  const reader = page.getByTestId("knowledge-page-reader");
  await expect(reader.getByRole("heading", { name: "Ropes" })).toBeVisible();

  const notice = page.getByText(tt("format.knowledgePageSectionMoved"));
  // The reading that is taken for the newest is replaced within milliseconds: several rounds, and every one must hold.
  for (let round = 1; round <= 12; round += 1) {
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog");
    await palette.getByRole("combobox").fill("bilgepump");
    await expect(palette.getByRole("option", { name: `Winter ${round - 1}` })).toHaveAttribute("aria-selected", "true");
    await send(request, "patch", `${shop.server.url}/api/knowledge-pages/${pageId}`, {
      sections: sections(`Winter ${round}`),
    });
    await page.keyboard.press("Enter");
    const section = reader.getByRole("heading", { name: `Winter ${round}`, exact: true }).and(page.locator(":focus"));
    await expect(notice.or(section).first()).toBeVisible({ timeout: 3_000 });
    await page.reload();
    await expect(reader.getByRole("heading", { name: `Winter ${round}`, exact: true })).toBeVisible();
  }
});

test("L1: tags typed with full-width commas become separate tags", async ({ page, request }) => {
  test.fail();
  const { knowledge } = await send<{ knowledge: { id: string } }>(request, "post", `${shop.server.url}/api/knowledge`, {
    projectRoot: shop.root,
    idempotencyKey: "gate",
    kind: "gotcha",
    title: "Gate",
    body: "Opens at dawn.",
  });
  await page.goto(`${shop.server.url}/knowledge/list?knowledge=${knowledge.id}`);
  await page
    .getByRole("button", { name: tt("knowledge.edit"), exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  const typed = "甲，乙、丙";
  await dialog.getByRole("textbox", { name: ttPattern("knowledge.tags") }).fill(typed);
  const saved = page.waitForResponse((response) => response.request().method() === "PATCH");
  await dialog.getByRole("button", { name: ttPattern("common.save") }).click();
  const answer = (await (await saved).json()) as { knowledge: { tags: string[] } };
  expect(answer.knowledge.tags).toEqual(["甲", "乙", "丙"]);
});

test("L2: a double click on a button that asks leaves the question open", async ({ page, request }) => {
  test.fail();
  await addWork(request, shop, "Paint the door");
  await page.goto(`${shop.server.url}/projects`);
  const remove = page.getByRole("button", { name: tt("projects.permanentlyDelete", { name: "Harbour shop" }) });
  await remove.scrollIntoViewIfNeeded();
  const box = (await remove.boundingBox())!;
  await page.mouse.click(box.x + 12, box.y + 9);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.mouse.click(box.x + 12, box.y + 9);
  // Long enough for a dialog that closes to be gone.
  await page.waitForTimeout(600);
  expect(await page.getByRole("dialog").count()).toBe(1);
});

test("L3: after a reload the next record is still one key away", async ({ page, request }) => {
  test.fail(true, "Left until after 1.8.0.");
  for (const title of ["Paint the door", "Oil the hinge", "Sweep the floor"]) await addWork(request, shop, title);
  await page.goto(`${shop.server.url}/sessions`);
  await page.getByRole("button", { name: "Oil the hinge", exact: true }).click();
  const next = page.getByRole("button", { name: tt("session.nextJ") });
  await expect(page.getByRole("heading", { name: "Oil the hinge" })).toBeVisible();
  await expect(next).toBeEnabled();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Oil the hinge" })).toBeVisible();
  await expect(next).toBeEnabled();
});

test("L4: the guide names the batch checkbox as the screen does", async ({ page, request }) => {
  test.fail();
  await addWork(request, shop, "Paint the door", { nextSteps: ["Second coat"] });
  await page.goto(`${shop.server.url}/sessions/outstanding`);
  await page.getByRole("button", { name: tt("outstanding.selectItems") }).click();
  await expect(page.getByRole("checkbox", { name: tt("outstanding.selectAllOpenItemsOn") })).toBeVisible();
  const guide = readFileSync(new URL("../../../docs/user-guide.md", import.meta.url), "utf8");
  expect(guide).not.toContain("「選取本頁」");
});
