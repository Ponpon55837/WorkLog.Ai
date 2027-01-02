import { expect, it } from "vitest";
import { MCP_PAGE_CONFIRMED, MCP_READS, MCP_SENT_AGAIN } from "../helpers/damaged-cell-entries.js";
import { MCP_READ_OPTIONS, MCP_READ_PAGES, MCP_WRITE_OPTIONS } from "../helpers/damaged-cell-options.js";
import { unknownEntries } from "../helpers/stored-reads.js";
import { ENTRIES, MCP_WRITE_STATES } from "../helpers/write-side-effects.js";

it("has every entry the register of stored reads names as a guard", () => {
  const reads = [MCP_READS, MCP_READ_OPTIONS, MCP_READ_PAGES];
  const writes = [ENTRIES, MCP_WRITE_STATES, MCP_WRITE_OPTIONS, MCP_PAGE_CONFIRMED, MCP_SENT_AGAIN];
  expect(unknownEntries("mcp", [...reads, ...writes])).toEqual([]);
});
