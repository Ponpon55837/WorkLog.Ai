// Own settings for the reproductions: no retries, one browser a run, no project-wide state. run.mjs starts the server and sets
// the variables; this file is not used by the repository's own test command or by CI.
import process from "node:process";
import { defineConfig } from "@playwright/test";

const { EXIT_FLAKY_BASE_URL, EXIT_FLAKY_TEMP, EXIT_FLAKY_BROWSER = "chromium" } = process.env;
const executablePath = process.env.EXIT_FLAKY_CHROMIUM ?? "/opt/pw-browsers/chromium";
if (!EXIT_FLAKY_BASE_URL || !EXIT_FLAKY_TEMP) throw new Error("Start this through run.mjs.");

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.mjs",
  outputDir: `${EXIT_FLAKY_TEMP}/results`,
  timeout: 15_000,
  expect: { timeout: 4_000 },
  retries: 0,
  fullyParallel: true,
  workers: 2,
  use: {
    browserName: EXIT_FLAKY_BROWSER,
    launchOptions: EXIT_FLAKY_BROWSER === "chromium" ? { executablePath } : {},
    baseURL: EXIT_FLAKY_BASE_URL,
    locale: "zh-TW",
    colorScheme: "dark",
    reducedMotion: "reduce",
  },
});
