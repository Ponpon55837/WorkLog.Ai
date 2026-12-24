// The repository's own Playwright settings, run against the tests of another tree: no retries, no trace, one browser.
// run.mjs sets the variables; neither the repository's test command nor CI reads this file.
import { join } from "node:path";
import process from "node:process";
import base from "../../../playwright.config.ts";

const {
  EXIT_ROOTS_TREE,
  EXIT_ROOTS_OUT,
  EXIT_ROOTS_CHROMIUM = "/opt/pw-browsers/chromium_headless_shell",
} = process.env;
if (!EXIT_ROOTS_TREE || !EXIT_ROOTS_OUT) throw new Error("Start this through run.mjs.");

export default {
  ...base,
  testDir: join(EXIT_ROOTS_TREE, "tests/e2e"),
  outputDir: EXIT_ROOTS_OUT,
  retries: 0,
  use: { ...base.use, trace: "off", screenshot: "off" },
  projects: base.projects
    .map((given) => ({ ...given, grep: undefined }))
    .map((project) =>
      project.name === "chromium"
        ? { ...project, use: { ...project.use, launchOptions: { executablePath: EXIT_ROOTS_CHROMIUM } } }
        : project,
    ),
  webServer: base.webServer.map((server) => ({ ...server, cwd: EXIT_ROOTS_TREE })),
};
