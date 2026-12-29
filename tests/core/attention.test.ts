import { expect, it } from "vitest";
import {
  ATTENTION_KINDS,
  isAttentionItemGroup,
  isGroupedAttentionKind,
  type AttentionItem,
  type AttentionItemGroup,
} from "../../packages/core/src/index.js";

const item: AttentionItem = {
  id: "decision:review:d1",
  kind: "decision",
  reason: "review",
  title: "Prune the fictional orchard first",
  projectId: "p1",
  sourceId: "d1",
  updatedAt: "2030-01-01T00:00:00.000Z",
  sourceRevision: "1",
  target: { kind: "decision", sourceId: "d1", projectId: "p1" },
};
const group: AttentionItemGroup = {
  id: "decision:review:p1",
  kind: "decision",
  reason: "review",
  projectId: "p1",
  count: 2,
  updatedAt: item.updatedAt,
  preview: [item],
};

it("groups the kinds whose reminders are single records, and no others", () => {
  expect(ATTENTION_KINDS.filter(isGroupedAttentionKind)).toEqual(["decision", "knowledge", "knowledge_page"]);
});

it("tells a group row from a single reminder of the same kind", () => {
  expect([item, group].map(isAttentionItemGroup)).toEqual([false, true]);
});
