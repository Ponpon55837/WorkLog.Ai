import { expect, it } from "vitest";
import { MCP_READS } from "../helpers/damaged-cell-entries.js";
import { callOf, operationOf, REGISTERED_READS } from "../helpers/mcp-write-entries.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { KNOWN } from "../helpers/damaged-cell-known.js";

it("asks every operation that reads", () => {
  expect([...new Set(Object.keys(MCP_READS).map(operationOf))].sort()).toEqual(REGISTERED_READS);
});

tryDamagedCells(MCP_READS, callOf, KNOWN);
