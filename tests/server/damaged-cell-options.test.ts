import { expect, it } from "vitest";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { REST_READ_OPTIONS } from "../helpers/damaged-cell-rest-options.js";
import { callOf } from "../helpers/rest-write-entries.js";
import { WriteWorlds } from "../helpers/write-world.js";

it("has a next page wherever it asks for one", async () => {
  const worlds = new WriteWorlds();
  try {
    for (const [name, entry] of Object.entries(REST_READ_OPTIONS)) {
      if (!entry.continues) continue;
      const { body } = await callOf(name)(worlds.open(entry), entry);
      expect(body, name).toHaveProperty("next");
    }
  } finally {
    worlds.close();
  }
});

tryDamagedCells(REST_READ_OPTIONS, callOf);
