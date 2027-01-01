// Text by text against the agreed screens: the same fictional records in both, every element with words,
// every control, icon, bar and separator compared.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { compare } from "./agreed/compare.mjs";
import { productValues } from "./agreed/data-layer.mjs";
import {
  agreedData,
  agreedNames,
  measureAgreed,
  measureEnglish,
  measureMutants,
  measureProduct,
} from "./agreed/measure.mjs";
import { MUTANTS } from "./agreed/mutants.mjs";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const preload = pathToFileURL(resolve("tests/e2e/agreed/fake-now.mjs")).href;
const out = process.env.AGREED_MATCH_OUT;
const clock = { TZ: "Asia/Taipei", AGREED_CLOCK_OFFSET: String(Date.parse("2026-12-25T14:30:00+08:00") - Date.now()) };

test.use({ viewport: { width: 1440, height: 900 } });

test("the eight screens read as the agreed ones do", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "measured in one engine");
  test.setTimeout(90_000);
  const directory = makeTemporaryDirectory("agreed-input-");
  const servers: OwnServer[] = [];
  try {
    const input = await agreedData(browser);
    for (const mode of ["main", "graph"] as const) {
      const server = await startOwnServer(`agreed-${mode}`, { preload, env: clock });
      servers.push(server);
      const file = join(directory, `${mode}.json`);
      writeFileSync(file, JSON.stringify(input[mode]));
      execFileSync(
        process.execPath,
        ["--import", preload, "tests/e2e/agreed/seed.mjs", mode, file, server.url, server.database],
        { encoding: "utf8", env: { ...process.env, ...clock }, maxBuffer: 1 << 24 },
      );
    }
    const [main, graph] = servers as [OwnServer, OwnServer];
    const shots = (side: string) =>
      out
        ? async (page: import("@playwright/test").Page, screen: string) => {
            mkdirSync(out, { recursive: true });
            await page.screenshot({ path: join(out, `${screen}-${side}.png`) });
          }
        : undefined;
    const urls = (screen: string) => (screen === "graph" ? graph.url : main.url);
    const values = await productValues(urls, await agreedNames(browser));
    const [agreed, { result, missed }] = await Promise.all([
      measureAgreed(browser, shots("agreed"), values),
      measureProduct(browser, urls, {
        shot: shots("product"),
      }),
    ]);
    const rows = compare(agreed, result);
    if (out) writeFileSync(join(out, "diff.json"), JSON.stringify(rows));
    expect(missed).toEqual([]);
    // The same page against itself reads zero, so what is listed below comes from the product.
    expect(compare(agreed, agreed)).toEqual([]);
    expect(rows.map((r) => `${r.screen} ${r.kind} ${r.el} ${r.a} → ${r.p}`)).toEqual([]);
    // A comparison that reads zero proves something only if one mistake of each kind does not.
    const [mutants, ...english] = await Promise.all([
      measureMutants(browser, urls, MUTANTS),
      measureEnglish(browser, urls, 1440),
      measureEnglish(browser, urls, 1024),
      measureEnglish(browser, urls, 390),
    ]);
    expect(english.flat()).toEqual([]);
    const count = (screen: string, page: unknown) => compare({ [screen]: agreed[screen] }, { [screen]: page }).length;
    expect(mutants.filter(({ screen, result }) => count(screen, result) === 0).map(({ name }) => name)).toEqual([]);
    expect(mutants.filter(({ screen, after }) => count(screen, after) > 0).map(({ name }) => name)).toEqual([]);
    expect(mutants).toHaveLength(MUTANTS.length);
  } finally {
    for (const server of servers) await server.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});
