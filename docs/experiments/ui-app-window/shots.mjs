#!/usr/bin/env node
// Side by side: the current window (left) and the new one (right), at the three window sizes, 2x, as WebP.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = dirname(fileURLToPath(import.meta.url));
const PREVIEW = pathToFileURL(join(here, "preview.html")).href;
const SIZES = { default: "920x760", minimum: "720x560", enlarged: "1600x1000" };
const STATES = [
  ["normal", "status"], ["normal", "agent"], ["normal", "settings"], ["normal", "data"], ["normal", "diagnostics"],
  ["starting", "status"], ["failed", "status"], ["update", "settings", "#update-section, [data-id=update-check]"], ["list200", "data"],
  ["migrate", "status"], ["port", "status"], ["risk", "status"], ["legacy", "status"], ["setup", "setup"], ["setupChoose", "setup"],
];
/** Opened by a click, at the default size. */
const OPENED = [
  ["normal", "agent", ["preview"], "agent-plan"],
  ["normal", "agent", ["page-more"], "agent-menu"],
  ["normal", "data", ["page-more"], "data-menu"],
  ["normal", "diagnostics", ["export-diagnostics"], "diagnostics-dialog"],
  ["legacy", "status", ["legacy-disable"], "legacy-plan"],
];
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1700, height: 1200 }, deviceScaleFactor: 2, colorScheme: "dark" });

async function shot(version, scenario, tab, size, presses = [], reveal) {
  const page = await context.newPage();
  await page.goto(`${PREVIEW}#${new URLSearchParams({ version, scenario, tab, size, quick: "1" })}`);
  const element = await page.waitForSelector("iframe");
  const frame = await element.contentFrame();
  await frame.waitForSelector("[role=tab][aria-selected=true]");
  await page.waitForTimeout(400);
  for (const id of presses) {
    const node = await frame.$(`[data-id="${id}"]`);
    if (node) await node.click();
    await page.waitForTimeout(300);
  }
  if (reveal) await frame.evaluate((selector) => document.querySelector(selector)?.scrollIntoView(), reveal);
  const image = await element.screenshot({ animations: "disabled" });
  await page.close();
  return image.toString("base64");
}
async function pair(file, ...rest) {
  const images = await Promise.all(["current", "new"].map((version) => shot(version, ...rest)));
  const page = await context.newPage();
  const webp = await page.evaluate(async (sources) => {
    const [a, b] = await Promise.all(sources.map(async (source) => createImageBitmap(await (await fetch(`data:image/png;base64,${source}`)).blob())));
    const canvas = new OffscreenCanvas(a.width + b.width + 48, a.height);
    const draw = canvas.getContext("2d");
    draw.fillStyle = "white";
    draw.fillRect(0, 0, canvas.width, canvas.height);
    draw.drawImage(a, 0, 0);
    draw.drawImage(b, a.width + 48, 0);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/webp", quality: 0.8 })).arrayBuffer());
    return bytes.toBase64();
  }, images);
  await page.close();
  mkdirSync(dirname(join(here, "shots", file)), { recursive: true });
  writeFileSync(join(here, "shots", file), Buffer.from(webp, "base64"));
}
const jobs = [
  ...Object.entries(SIZES).flatMap(([name, size]) => STATES.map(([scenario, tab, reveal]) => () => pair(`${name}/${scenario}-${tab}.webp`, scenario, tab, size, [], reveal))),
  ...OPENED.map(([scenario, tab, presses, name]) => () => pair(`opened/${name}.webp`, scenario, tab, SIZES.default, presses)),
];
await Promise.all(Array.from({ length: 3 }, async () => { while (jobs.length > 0) await jobs.shift()(); }));
await browser.close();
process.stdout.write("done\n");
