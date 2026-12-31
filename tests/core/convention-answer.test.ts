import { expect, it } from "vitest";
import {
  conventionAnswer,
  KNOWLEDGE_CONVENTION_ACTORS,
  KNOWLEDGE_CONVENTION_WITHDRAWAL_REASONS,
} from "../../packages/core/src/index.js";

it("reads a withdrawal by who made it, and by its reason where no person did", () => {
  const read = KNOWLEDGE_CONVENTION_ACTORS.map((by) => [
    by,
    KNOWLEDGE_CONVENTION_WITHDRAWAL_REASONS.map((reason) => `${reason}: ${conventionAnswer({ by, reason })}`),
  ]);
  const byReason = [
    "unmarked: person",
    "archived: consequence",
    "superseded: consequence",
    "needs_review: doubt",
    "agent_edit: consequence",
    "import_cap: consequence",
    "import_changed: consequence",
  ];
  expect(read).toEqual([
    ["user", KNOWLEDGE_CONVENTION_WITHDRAWAL_REASONS.map((reason) => `${reason}: person`)],
    ["agent", byReason],
    ["system", byReason],
  ]);
});

it.each([
  { by: "team", reason: "archived" },
  { by: "system", reason: "merged" },
  { by: "system", reason: "toString" },
  { by: "system" },
  {},
])("takes a word it does not know for a person's answer: %o", (withdrawal) => {
  expect(conventionAnswer(withdrawal)).toBe("person");
});
