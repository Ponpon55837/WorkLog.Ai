import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

// The layout of the Workbench is CSS alone, so its own style block is laid out here over the structure its template
// renders (tests/web/components/workbench.test.ts holds that structure). No server or page is needed.
const source = readFileSync(new URL("../../apps/web/src/components/layout/Workbench.vue", import.meta.url), "utf8");
const style = /<style scoped>([\s\S]*)<\/style>/.exec(source)![1]!.replace(/:deep\(([^()]*)\)/g, "$1");

// The widths are written in the shared tokens; without them the rules would not apply at all.
const tokens = readFileSync(new URL("../../packages/ui-tokens/tokens.css", import.meta.url), "utf8");

const markup = `<style>${tokens}</style><style>html,body{margin:0;height:100%}body{display:flex;flex-direction:column}*{box-sizing:border-box}${style}</style>
<div class="workbench">
  <div class="workbench__list"><div class="workbench__body">list</div></div>
  <div class="workbench__reader workbench__reader--split">
    <div class="workbench__columns">
      <div class="workbench__main">reading</div>
      <div class="workbench__side">side</div>
    </div>
  </div>
</div>`;

for (const [width, beside] of [
  [1800, true],
  [1012, false],
  [800, false],
] as const) {
  test(`puts the side column ${beside ? "beside" : "under"} the reading column at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.setContent(markup);
    const main = (await page.locator(".workbench__main").boundingBox())!;
    const side = (await page.locator(".workbench__side").boundingBox())!;
    if (beside) {
      expect(side.y).toBe(main.y);
      expect(side.x).toBeGreaterThanOrEqual(main.x + main.width);
    } else {
      expect(side.x).toBe(main.x);
      expect(side.y).toBeGreaterThanOrEqual(main.y + main.height);
    }
  });
}
