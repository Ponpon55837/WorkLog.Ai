// The controls of the work history page: the user's decisions, and the Session read beside the list.
import { expect, test } from "@playwright/test";
import { addWork, closeShop, openShop, read, send, type Shop } from "./click-a/shop.js";
import { tt } from "./helpers/i18n.js";

const OLD_DECISION = "Close the gate at dusk";
const DECISION = "Open the gate at dawn";

let shop: Shop;
let work: string;

test.beforeAll(async ({ request }) => {
  shop = await openShop(request);
  const decided = (text: string) => ({ decisions: [{ text, origin: "user_requested" }] });
  await addWork(request, shop, "Hang the gate", { ...decided(OLD_DECISION), completedAt: "2024-01-15T04:00:00.000Z" });
  work = await addWork(request, shop, "Paint the gate", decided(DECISION));
  for (const title of ["Hinge", "Latch"])
    await send(request, "post", `${shop.server.url}/api/knowledge`, {
      projectRoot: shop.root,
      idempotencyKey: title,
      sessionId: work,
      kind: "gotcha",
      title,
      body: `Oil the ${title}.`,
    });
  await send(request, "post", `${shop.server.url}/api/sessions/${work}/evidence`, {
    kind: "test",
    reference: "artifacts/gate.txt",
    summary: "The gate swings.",
  });
});

test.afterAll(() => closeShop(shop));

test.describe("the decisions the user made @cross-browser", () => {
  test("a range of days narrows them, and clearing the filters brings them back", async ({ page }) => {
    await page.goto(`${shop.server.url}/sessions/outstanding?show=decisions&decisionState=all`);
    const box = page.getByTestId("user-decisions-box");
    const rows = box.getByTestId("user-decision");
    await expect(rows).toHaveCount(2);
    await box.getByRole("button", { name: tt("outstanding.sourceSessionDate") }).click();
    await page
      .getByRole("dialog", { name: tt("ui.chooseDateRange") })
      .getByRole("button", { name: tt("ui.last7Days"), exact: true })
      .click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(DECISION);
    await page.keyboard.press("Escape");
    await box.getByRole("button", { name: tt("common.clearFilters") }).click();
    await expect(rows).toHaveCount(2);
  });

  test("filters that left nothing are cleared from where the list would be", async ({ page }) => {
    await page.goto(
      `${shop.server.url}/sessions/outstanding?show=decisions&decisionState=all&decisionFrom=2020-01-01&decisionTo=2020-01-02`,
    );
    const none = page.getByTestId("user-decisions-empty");
    await none.getByRole("button", { name: tt("common.clearFilters") }).click();
    await expect(none).toHaveCount(0);
    await expect(page.getByTestId("user-decision")).toHaveCount(2);
  });

  test("the work a decision was made in is opened from it", async ({ page }) => {
    await page.goto(`${shop.server.url}/sessions/outstanding?show=decisions&decisionState=all`);
    await page.getByTestId("user-decision").filter({ hasText: DECISION }).getByRole("button").first().click();
    await page
      .getByTestId("user-decision-reader")
      .getByRole("button", { name: tt("outstanding.readWholeSession", { title: "Paint the gate" }) })
      .click();
    await expect(page).toHaveURL(new RegExp(`session=${work}`));
    await expect(page.getByRole("heading", { name: "Paint the gate" })).toBeVisible();
  });
});

test.describe("what a record is tied to @cross-browser", () => {
  test("the work a knowledge entry is from unfolds what else it left, and folds it again", async ({ page }) => {
    await page.goto(`${shop.server.url}/knowledge/list?project=${shop.id}`);
    await page.getByTestId("knowledge-row").filter({ hasText: "Hinge" }).getByRole("button").click();
    const grow = page.getByRole("button", { name: tt("session.growRelations", { title: "Paint the gate" }) });
    const other = page.locator(".relation-branch").getByRole("link", { name: "Latch" });
    await grow.click();
    await expect(other).toBeVisible();
    await grow.click();
    await expect(other).toHaveCount(0);
  });

  test("evidence is marked wrong with a reason from its own row", async ({ page, request }) => {
    await page.goto(`${shop.server.url}/sessions?session=${work}`);
    await page.getByText(tt("session.sectionEvidence"), { exact: true }).click();
    const evidence = page.getByTestId("session-evidence");
    await evidence.getByRole("button", { name: tt("session.markWrongShort") }).click();
    const dialog = page.getByRole("dialog", { name: tt("session.markEvidenceAsWrong") });
    await dialog.getByRole("textbox").fill("The wrong gate.");
    await dialog.getByRole("button", { name: tt("session.markAsWrong") }).click();
    await expect(dialog).toBeHidden();
    await expect(evidence).toContainText(tt("session.reasonValue", { reason: "The wrong gate." }));
    const detail = await read<{ evidence: { voided?: { reason: string } }[] }>(
      request,
      `${shop.server.url}/api/sessions/${work}`,
    );
    expect(detail.evidence[0]?.voided?.reason).toBe("The wrong gate.");
  });
});

test.describe("the page's own search @cross-browser", () => {
  test.use({ viewport: { width: 700, height: 800 } });

  test("opens where the menu beside the page is folded away", async ({ page }) => {
    await page.goto(`${shop.server.url}/sessions`);
    await page
      .locator(".page-header")
      .getByRole("button", { name: tt("layout.searchSessionsKnowledgeOrJump") })
      .click();
    await expect(page.getByRole("dialog").getByRole("combobox")).toBeFocused();
  });
});
