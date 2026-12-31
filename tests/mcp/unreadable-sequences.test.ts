import { describe } from "vitest";
import { testUnreadableSequences } from "../helpers/unreadable-sequences.js";

describe("no item and no decision is lost to a summary nobody can read", () => {
  for (let first = 1; first <= 300; first += 25) testUnreadableSequences(first, 25);
});
