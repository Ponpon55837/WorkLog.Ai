import { expect, type Locator, type Page } from "@playwright/test";
import { tt } from "./i18n.js";

/** The agreed screens' distances at each window width: the text's from the reading area, the last button's from the window. */
export const READER_GUTTER = { 1024: 32, 1440: 52, 1800: 48 } as const;
export const TOOLS_INSET = 16;

/** How far the reading area's full page button stands from the window's right edge. */
export async function toolsInset(page: Page): Promise<number> {
  const button = page.getByRole("button", { name: tt("session.fullPage") }).filter({ visible: true });
  const box = (await button.boundingBox())!;
  return page.viewportSize()!.width - (box.x + box.width);
}

async function textGutter(area: Locator, text: Locator): Promise<number> {
  const [around, inside] = await Promise.all([area.boundingBox(), text.boundingBox()]);
  return inside!.x - around!.x;
}

/** Both edges of one reading area, within a pixel of the agreed screens. */
export async function expectReaderEdges(
  page: Page,
  {
    area,
    text,
    width,
    measure,
  }: {
    area: Locator;
    text: Locator;
    width: keyof typeof READER_GUTTER;
    /** For a page without a side column: its text is this wide and centred, once there is room beyond the gutter. */
    measure?: number;
  },
): Promise<void> {
  await expect(text).toBeVisible();
  const gutter = async () =>
    measure ? Math.max(READER_GUTTER[width], ((await area.boundingBox())!.width - measure) / 2) : READER_GUTTER[width];
  await expect
    .poll(async () => Math.abs((await textGutter(area, text)) - (await gutter())), { message: `text ${width}` })
    .toBeLessThanOrEqual(1);
  await expect
    .poll(async () => Math.abs((await toolsInset(page)) - TOOLS_INSET), { message: `tools ${width}` })
    .toBeLessThanOrEqual(1);
}
