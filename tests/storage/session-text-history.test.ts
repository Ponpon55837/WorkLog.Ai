// The Sessions list's text search over random histories (#659): whatever the index has applied, every answer is the one a
// plain substring test of the facts gives, and once settled the index is the one a build from the facts leaves.
import { describe, expect, it, vi } from "vitest";
import { runSearchHistories } from "../helpers/session-search-world.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../helpers/seeded-ids.js")).seededIds(await original()));

const COUNT = Number(process.env.WI_SEARCH_HISTORIES ?? 60);
const FIRST = Number(process.env.WI_SEARCH_FIRST ?? 0);

const KINDS = [
  "add",
  "title",
  "summary",
  "void",
  "restore",
  "retime",
  "far time",
  "move",
  "import",
  "delete",
  "pause",
  "raw text",
  "bad json",
  "event",
  "oversized",
  "build again",
  "interrupted slice",
  "reopen",
  "asked unbuilt",
  "asked behind",
  "asked current",
  "asked read-only",
  "asked under a write lock",
  "asked with matches",
  "walk continued",
];

describe("the Sessions text search over random histories", () => {
  it("answers what the texts themselves hold", { timeout: 600_000 }, () => {
    const { checks, totals } = runSearchHistories(FIRST, COUNT, 12);
    if (process.env.WI_SEARCH_HISTORIES) console.log(JSON.stringify({ checks, totals }));
    expect(checks).toBeGreaterThan(COUNT * 12);
    for (const kind of KINDS) expect(totals[kind], kind).toBeGreaterThan(0);
  });
});
