import { expect, it } from "vitest";
import { MCP_READ_OPTIONS, MCP_READ_PAGES, MCP_WRITE_OPTIONS } from "../helpers/damaged-cell-options.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { callOf } from "../helpers/mcp-write-entries.js";
import { WriteWorlds } from "../helpers/write-world.js";

const CONTINUED = Object.entries({ ...MCP_READ_OPTIONS, ...MCP_READ_PAGES, ...MCP_WRITE_OPTIONS }).filter(
  ([, entry]) => entry.continues,
);

it("has a next page wherever an entry asks for one", { timeout: 300_000 }, async () => {
  const worlds = new WriteWorlds();
  const without: string[] = [];
  try {
    for (const [name, entry] of CONTINUED) {
      const { failed, body } = await callOf(name)(worlds.open(entry), entry);
      if (failed || !Object.hasOwn(body as object, "next"))
        without.push(`${name}: ${JSON.stringify(body).slice(0, 300)}`);
    }
  } finally {
    worlds.close();
  }
  expect(without).toEqual([]);
});

tryDamagedCells(MCP_READ_PAGES, callOf);
