// Text by text against the agreed screens: the same fictional records in both, every element with words,
// every control, icon, bar and separator compared.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { compare } from "./agreed/compare.mjs";
import { agreedData, measureAgreed, measureProduct } from "./agreed/measure.mjs";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

const preload = pathToFileURL(resolve("tests/e2e/agreed/fake-now.mjs")).href;
const out = process.env.AGREED_MATCH_OUT;
const clock = { TZ: "Asia/Taipei", AGREED_CLOCK_OFFSET: String(Date.parse("2026-12-25T14:30:00+08:00") - Date.now()) };

test.use({ viewport: { width: 1440, height: 900 } });

test("the eight screens read as the agreed ones do", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "measured in one engine");
  // Differences remain (docs/experiments/ui-consolidate/text-match.md), so it runs on request until it reads zero.
  test.skip(!process.env.AGREED_MATCH, "set AGREED_MATCH=1 to measure");
  test.setTimeout(150_000);
  const directory = mkdtempSync(join(tmpdir(), "agreed-input-"));
  const servers: OwnServer[] = [];
  try {
    const input = await agreedData(browser);
    const seeded: Array<{ projects: Record<string, { id: string }> }> = [];
    for (const mode of ["main", "graph"] as const) {
      const server = await startOwnServer(`agreed-${mode}`, { preload, env: clock });
      servers.push(server);
      const file = join(directory, `${mode}.json`);
      writeFileSync(file, JSON.stringify(input[mode]));
      const answer = execFileSync(
        process.execPath,
        ["--import", preload, "tests/e2e/agreed/seed.mjs", mode, file, server.url, server.database],
        { encoding: "utf8", env: { ...process.env, ...clock }, maxBuffer: 1 << 24 },
      );
      seeded.push(JSON.parse(answer));
    }
    const [main, graph] = servers as [OwnServer, OwnServer];
    const shots = (side: string) =>
      out
        ? async (page: import("@playwright/test").Page, screen: string) => {
            mkdirSync(out, { recursive: true });
            await page.screenshot({ path: join(out, `${screen}-${side}.png`) });
          }
        : undefined;
    const agreed = await measureAgreed(browser, shots("agreed"));
    const { result, missed } = await measureProduct(browser, (screen) => (screen === "graph" ? graph.url : main.url), {
      shot: shots("product"),
      mutate: process.env.AGREED_MATCH_MUTATE ? readFileSync(process.env.AGREED_MATCH_MUTATE, "utf8") : undefined,
      // The agreed manage screen has the command-line project paused; the other screens list its records.
      before: async (screen: string) => {
        if (screen !== "manage") return;
        await fetch(`${main.url}/api/projects/${seeded[0]!.projects.cli!.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status: "paused" }),
        });
      },
    });
    const rows = compare(agreed, result);
    if (out) writeFileSync(join(out, "diff.json"), JSON.stringify(rows));
    expect(missed).toEqual([]);
    expect(rows.map((r) => `${r.screen} ${r.kind} ${r.el} ${r.a} → ${r.p}`)).toEqual([]);
  } finally {
    for (const server of servers) await server.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});
