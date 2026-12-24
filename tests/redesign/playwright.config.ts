import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import base from "../../playwright.config.ts";

// Runs any open browser reproductions of tests/redesign/open (none at present: what is open there are vitest tests of
// phase 3), and the fixed ones that moved to tests/e2e, with the settings of the repo's own e2e run (server, database,
// locale). WI_PLAYWRIGHT_CHROMIUM names a Chromium binary when the one Playwright expects is absent.
// WI_REPRO_BUILD_ROOT points the server at another checkout's build (the base ref) while the test itself runs from here.
const buildRoot = process.env.WI_REPRO_BUILD_ROOT;
const serverRoot = buildRoot ?? fileURLToPath(new URL("../..", import.meta.url));
const executablePath = process.env.WI_PLAYWRIGHT_CHROMIUM;
// A reproduction is judged on one attempt: retries (on in the base config under CI) would run it again against the same
// server database, where the first attempt's projects make a second set of same-named rows, and the last attempt's
// error (a strict-mode locator error, not the assertion) would decide the verdict.
export default defineConfig({
  ...base,
  retries: 0,
  testDir: "../..",
  webServer: (Array.isArray(base.webServer) ? base.webServer : []).map((server) => ({
    ...server,
    command: `node ${serverRoot}/tests/e2e/server.mjs`,
    cwd: serverRoot,
  })),
  testMatch: ["tests/redesign/open/*.spec.ts", "tests/e2e/*.spec.ts"],
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        ...(executablePath && existsSync(executablePath) ? { launchOptions: { executablePath } } : {}),
      },
    },
  ],
});
