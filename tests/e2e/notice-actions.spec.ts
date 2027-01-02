// A notice whose words and buttons do not fit side by side gives the buttons a line of their own. Synthetic data only.
import { expect, test } from "@playwright/test";
import { addWork, closeShop, openShop, send, type Shop } from "./click-a/shop.js";
import { textIn } from "./helpers/i18n.js";

let shop: Shop | undefined;

test.afterEach(async () => {
  await closeShop(shop);
  shop = undefined;
});

for (const locale of ["zh-TW", "en-US"] as const) {
  for (const { width, sameLine } of [
    { width: 390, sameLine: false },
    { width: 1440, sameLine: true },
  ]) {
    test(`the notice of a voided work reads as lines of words at ${width} in ${locale}`, async ({ page, request }) => {
      shop = await openShop(request);
      const work = await addWork(request, shop, "Recorded twice");
      await send(request, "patch", `${shop.server.url}/api/sessions/${work}/void`, {
        voided: true,
        reason: "The same paint job was recorded twice",
      });
      await page.addInitScript((value) => window.localStorage.setItem("work-intelligence:locale", value), locale);
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${shop.server.url}/sessions?session=${work}`);

      const notice = page.getByRole("status").filter({ hasText: textIn(locale, "session.thisSessionIsVoided") });
      const title = notice.getByText(textIn(locale, "session.thisSessionIsVoided"), { exact: true });
      const restore = notice.getByRole("button", { name: textIn(locale, "session.restore"), exact: true });
      const remove = notice.getByRole("button", { name: textIn(locale, "session.deletePermanently"), exact: true });
      await expect(remove).toBeVisible();
      const words = (await title.boundingBox())!;
      const [first, last] = [(await restore.boundingBox())!, (await remove.boundingBox())!];
      const around = (await notice.boundingBox())!;

      expect(words.width).toBeGreaterThanOrEqual(160);
      expect(first.y < words.y + words.height).toBe(sameLine);
      expect(first.y).toBe(last.y);
      expect(last.x + last.width).toBeLessThanOrEqual(around.x + around.width);
      expect(await notice.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    });
  }
}
