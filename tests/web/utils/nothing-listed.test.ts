import { expect, it } from "vitest";
import { nothingListed } from "../../../apps/web/src/utils/nothing-listed";

it.each([
  ["read, empty", { rows: 0, read: true }, true],
  ["read, empty, an empty failure text", { rows: 0, read: true, error: "" }, true],
  ["read, with rows", { rows: 1, read: true }, false],
  ["still being read", { rows: 0, read: false }, false],
  ["failed", { rows: 0, read: false, error: "down" }, false],
  ["read once, then failed", { rows: 0, read: true, error: new Error("down") }, false],
])("says a list holds nothing: %s", (_case, list, expected) => {
  expect(nothingListed(list)).toBe(expected);
});
