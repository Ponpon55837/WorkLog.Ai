import { expect, type Page } from "@playwright/test";
import { tt } from "./i18n.js";

/**
 * Opens one of the two requests under the list of what waits. They move down as each group of the list answers, and a
 * press that starts before that ends beside the button; a row is shown as chosen once every group has answered.
 */
export async function openAsk(page: Page, row: "askReviewRow" | "askCandidatesRow"): Promise<void> {
  const pending = page.getByTestId("knowledge-pending");
  await expect(pending.locator('[aria-current="true"], [data-pending-key][aria-pressed="true"]')).toHaveCount(1);
  await pending.getByRole("button", { name: tt(`knowledge.${row}`) }).click();
}
