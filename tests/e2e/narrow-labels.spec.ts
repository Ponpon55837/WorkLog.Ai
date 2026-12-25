import { expect, test } from "@playwright/test";
import { textIn } from "./helpers/i18n.js";

// English is the longer of the two languages.
test("the Knowledge tabs keep their own width on a narrow screen @cross-browser", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("work-intelligence:locale", "en-US"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/knowledge/candidates");
  const tabs = page.getByRole("tablist", { name: textIn("en-US", "knowledge.workKnowledgeTabs") }).getByRole("tab");
  await expect(tabs).toHaveCount(3);
  const spill = () => tabs.evaluateAll((all) => all.map((tab) => tab.scrollWidth - tab.clientWidth));
  await expect.poll(spill).toEqual([0, 0, 0]);
});
