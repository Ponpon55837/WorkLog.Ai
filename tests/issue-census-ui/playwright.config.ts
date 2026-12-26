import { defineConfig } from "@playwright/test";
import base from "../redesign/playwright.config.ts";

// The browser half of the census: same server, database and locale as the repo's own e2e run, one attempt per test.
export default defineConfig({ ...base, testDir: "../..", testMatch: ["tests/issue-census-ui/*.spec.ts"] });
