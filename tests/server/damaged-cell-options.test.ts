import { expect, it } from "vitest";
import { DamagedWorlds } from "../helpers/damaged-cell.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { REST_READ_OPTIONS } from "../helpers/damaged-cell-rest-options.js";
import { callOf } from "../helpers/rest-write-entries.js";
import { WriteWorlds } from "../helpers/write-world.js";

it("has a next page wherever it asks for one", { timeout: 300_000 }, async () => {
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

it("finds something wherever it lists", { timeout: 300_000 }, async () => {
  const worlds = new DamagedWorlds();
  const LIST = /^(?:items|itemIds|proposals|requests|steps|summaries)$/u;
  const isEmpty = ([key, value]: readonly [string, unknown]) =>
    LIST.test(key) && Array.isArray(value) && value.length === 0;
  const empty: string[] = [];
  try {
    for (const [name, entry] of Object.entries(REST_READ_OPTIONS)) {
      const { body } = await callOf(name)(worlds.open(entry), entry);
      const { first = body } = body as { first?: unknown };
      if (Object.entries(first as object).some(isEmpty)) empty.push(name);
    }
  } finally {
    worlds.close();
  }
  expect(empty).toEqual([]);
});

tryDamagedCells(REST_READ_OPTIONS, callOf);
