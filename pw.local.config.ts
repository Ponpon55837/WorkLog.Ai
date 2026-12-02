import base from "/tmp/claude-0/-home-user-WorkLog-Ai/37d804dd-3511-54e1-ae60-d3e3aaa6f8aa/scratchpad/rd/playwright.config.ts";
import { defineConfig } from "@playwright/test";
const exe = "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
export default defineConfig({
  ...base,
  testDir: "/tmp/claude-0/-home-user-WorkLog-Ai/37d804dd-3511-54e1-ae60-d3e3aaa6f8aa/scratchpad/rd/tests/e2e",
  projects: [{ name: "chromium", use: { browserName: "chromium", launchOptions: { executablePath: exe } } }],
});
