import { expect, it } from "vitest";
import { MCP_PAGE_CONFIRMED, MCP_READS, MCP_SENT_AGAIN } from "../helpers/damaged-cell-entries.js";
import { MCP_READ_OPTIONS, MCP_READ_PAGES, MCP_WRITE_OPTIONS } from "../helpers/damaged-cell-options.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { callOf, unusedOptions } from "../helpers/mcp-write-entries.js";
import { ENTRIES, MCP_WRITE_STATES } from "../helpers/write-side-effects.js";
import { WriteWorlds } from "../helpers/write-world.js";

const TRIED = { ...MCP_WRITE_OPTIONS, ...MCP_WRITE_STATES };
/** An option that leaves the answer as it is without it. */
const WITHOUT_ENTRY: readonly string[] = [];

it("has an entry for each option of each operation", { timeout: 300_000 }, async () => {
  const worlds = new WriteWorlds();
  try {
    const all = {
      ...MCP_READS,
      ...MCP_READ_OPTIONS,
      ...MCP_READ_PAGES,
      ...ENTRIES,
      ...MCP_PAGE_CONFIRMED,
      ...MCP_SENT_AGAIN,
      ...TRIED,
    };
    expect(await unusedOptions(all, (entry) => worlds.open(entry))).toEqual(WITHOUT_ENTRY);
  } finally {
    worlds.close();
  }
});

tryDamagedCells(TRIED, callOf);
