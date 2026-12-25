/* global document, getComputedStyle, innerWidth */
// Usage: node measure.mjs <chromium|firefox|webkit> <executable> <base URL of a server with synthetic Sessions>
// Scrolls the text of an open Session with the wheel and reports whether anything in the column beside it moved.
import process from "node:process";
import { createRequire } from "node:module";

const { default: playwright } = await import(createRequire(process.cwd() + "/").resolve("@playwright/test"));
const [name, executablePath, base] = process.argv.slice(2);
const browser = await playwright[name].launch({ executablePath });
// 720 x 450 is what a 1440 x 900 window gives the page at 200% zoom; 1280 x 512 is 2560 x 1024 at 200%.
const sizes = [
  [2560, 1200],
  [1800, 1200],
  [1440, 900],
  [1280, 512],
  [1024, 900],
  [720, 450],
  [390, 844],
];
for (const [width, height] of sizes) {
  const page = await browser.newPage({ viewport: { width, height }, locale: "zh-TW", reducedMotion: "reduce" });
  await page.goto(`${base}/sessions`);
  await page.getByTestId("session-row").first().getByRole("button").first().click();
  await page.locator(".ui-side-panel .session-panel").first().waitFor();
  await page.waitForTimeout(400);
  const read = () =>
    page.evaluate(() => {
      const q = (selector) => document.querySelector(selector);
      const side = q(".ui-side-panel__side");
      return {
        text: q(".ui-side-panel__body").scrollTop,
        outer: q(".ui-side-panel__content").scrollTop,
        side: side.scrollTop,
        tops: [side, ...side.querySelectorAll("*")].map((element) => element.getBoundingClientRect().top),
      };
    });
  // Make the text long enough to scroll at every size.
  await page.evaluate(() => (document.querySelector(".ui-side-panel__body > *").style.paddingBottom = "3000px"));
  const before = await read();
  const box = await page.locator(".ui-side-panel__body").boundingBox();
  await page.mouse.move(box.x + 60, box.y + 40);
  for (let i = 0; i < 5; i += 1) await page.mouse.wheel(0, 200);
  await page.waitForTimeout(400);
  const after = await read();
  const info = await page.evaluate(() => {
    const split = getComputedStyle(document.querySelector(".ui-side-panel__content")).display === "grid";
    const role = document.querySelector(".ui-side-panel").getAttribute("role");
    return { split, role, overflowX: document.documentElement.scrollWidth - innerWidth };
  });
  const moved = Math.max(...after.tops.map((top, index) => Math.abs(top - before.tops[index])));
  console.log(
    [name, `${width}x${height}`, info.split ? "two columns" : "one column", info.role].join("\t") +
      `\ttext scrolled ${after.text}\twhole panel scrolled ${after.outer}\tside moved ${info.split ? `${moved}px (${after.tops.length} elements)` : "n/a"}\toverflow ${info.overflowX}`,
  );
  await page.close();
}
await browser.close();
