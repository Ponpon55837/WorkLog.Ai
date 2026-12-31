import { expect, it } from "vitest";
import { callOf, operationOf, REGISTERED_WRITES } from "../helpers/mcp-write-entries.js";
import { ENTRIES } from "../helpers/write-side-effects.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { KNOWN } from "../helpers/damaged-cell-known.js";

it("asks every operation that writes", () => {
  expect([...new Set(Object.keys(ENTRIES).map(operationOf))].sort()).toEqual(REGISTERED_WRITES);
});

tryDamagedCells(ENTRIES, callOf, KNOWN);
