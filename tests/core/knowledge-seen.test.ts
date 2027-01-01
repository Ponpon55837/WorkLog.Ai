import { describe, expect, it } from "vitest";
import {
  contradictionsShown,
  KNOWLEDGE_CONTENT_FIELDS,
  knowledgeContentOf,
  knowledgeSeenOf,
  type KnowledgeRecord,
  type KnowledgeReview,
} from "../../packages/core/src/index.js";

const AT = "2026-05-01T09:00:00.000Z";
const RECORD: KnowledgeRecord = {
  id: "synthetic-knowledge",
  projectId: "synthetic-project",
  idempotencyKey: "synthetic-key",
  kind: "gotcha",
  title: "Synthetic title",
  body: "Synthetic body",
  tags: ["synthetic"],
  references: ["docs/synthetic.md"],
  status: "active",
  createdAt: AT,
  updatedAt: AT,
  appliesTo: ["src/synthetic.ts"],
};
const CONTENT = {
  kind: "gotcha",
  title: "Synthetic title",
  body: "Synthetic body",
  tags: ["synthetic"],
  references: ["docs/synthetic.md"],
  status: "active",
  appliesTo: ["src/synthetic.ts"],
};

describe("contradictionsShown", () => {
  const shown: Array<[string, KnowledgeReview | undefined, string[]]> = [
    ["no review", undefined, []],
    ["a voided source, which names a Session too", { reason: "source_voided", sessionId: "s1", at: AT }, []],
    ["one contradiction", { reason: "contradicted", sessionId: "s1", at: AT }, ["s1"]],
    ["several", { reason: "contradicted", sessionId: "s2", sessionIds: ["s1", "s2"], at: AT }, ["s1", "s2"]],
    ["one whose Session is gone", { reason: "contradicted", at: AT }, []],
  ];

  it.each(shown)("names the Sessions a screen showed: %s", (_, review, sessions) => {
    expect(contradictionsShown(review)).toEqual(sessions);
  });
});

describe("what a screen shows of a Knowledge record", () => {
  it("is every content field and nothing the screen does not judge", () => {
    expect(knowledgeContentOf(RECORD)).toEqual(CONTENT);
    expect(Object.keys(knowledgeContentOf(RECORD)).sort()).toEqual([...KNOWLEDGE_CONTENT_FIELDS].sort());
  });

  it("adds the mark of a convention or its withdrawal, and no key for one that is not there", () => {
    const conventionWithdrawal = { at: AT, by: "user", reason: "unmarked" } as const;
    expect(Object.keys(knowledgeSeenOf(RECORD)).sort()).toEqual(Object.keys(CONTENT).sort());
    expect(knowledgeSeenOf({ ...RECORD, conventionConfirmedAt: AT })).toStrictEqual({
      ...CONTENT,
      conventionConfirmedAt: AT,
    });
    expect(knowledgeSeenOf({ ...RECORD, conventionWithdrawal })).toStrictEqual({ ...CONTENT, conventionWithdrawal });
  });
});
