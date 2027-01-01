import { expect, it } from "vitest";
import { MCP_PAGE_CONFIRMED, MCP_SENT_AGAIN } from "../helpers/damaged-cell-entries.js";
import { callOf, operationOf, REGISTERED_WRITES } from "../helpers/mcp-write-entries.js";
import { ENTRIES } from "../helpers/write-side-effects.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";

it("asks every operation that writes", () => {
  expect([...new Set(Object.keys(ENTRIES).map(operationOf))].sort()).toEqual(REGISTERED_WRITES);
});

tryDamagedCells({ ...ENTRIES, ...MCP_PAGE_CONFIRMED, ...MCP_SENT_AGAIN }, callOf);
