import console from "node:console";
import process from "node:process";
import { runPnpm } from "./run-pnpm.mjs";

const allProjects = ["chromium", "firefox", "webkit"];
// CI runs one browser per job through E2E_PROJECTS (comma-separated); locally every project runs in order.
const requestedProjects = (process.env.E2E_PROJECTS ?? "")
  .split(",")
  .map((project) => project.trim())
  .filter(Boolean);
const unknownProjects = requestedProjects.filter((project) => !allProjects.includes(project));
if (unknownProjects.length > 0) {
  console.error(`Unknown E2E_PROJECTS value: ${unknownProjects.join(", ")}`);
  process.exit(1);
}
const projects = requestedProjects.length > 0 ? requestedProjects : allProjects;
const extraArgs = process.argv.slice(2);

// A failing test is retried in place by Playwright (`retries` in playwright.config.ts); a failed project is not run
// again from the start, so a real failure turns red as soon as its project finishes.
for (const project of projects) {
  const result = runPnpm(
    ["exec", "playwright", "test", `--project=${project}`, `--output=test-results/${project}`, ...extraArgs],
    { stdio: "inherit" },
  );
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(1);
  }
}
