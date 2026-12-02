import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import base from "../../playwright.config.ts";

// Runs the open and fixed browser reproductions of tests/redesign with the settings of the repo's own e2e run
// (server, database, locale). WI_PLAYWRIGHT_CHROMIUM names a Chromium binary when the one Playwright expects is absent.
// WI_REPRO_BUILD_ROOT points the server at another checkout's build (the base ref) while the test itself runs from here.
const buildRoot = process.env.WI_REPRO_BUILD_ROOT;
const serverRoot = buildRoot ?? fileURLToPath(new URL("../..", import.meta.url));
const executablePath = process.env.WI_PLAYWRIGHT_CHROMIUM;
export default defineConfig({
  ...base,
  testDir: ".",
  webServer: (Array.isArray(base.webServer) ? base.webServer : []).map((server) => ({
    ...server,
    command: `node ${serverRoot}/tests/e2e/server.mjs`,
    cwd: serverRoot,
  })),
  testMatch: ["open/*.spec.ts", "fixed/*.spec.ts"],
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
