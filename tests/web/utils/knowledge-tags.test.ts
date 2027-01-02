import { expect, it } from "vitest";
import type { KnowledgeRecord } from "@work-intelligence/core";
import { changedValues, knowledgeFormOf, knowledgeFormWords } from "../../../apps/web/src/utils/knowledge-form.js";

const form = knowledgeFormOf({
  kind: "gotcha",
  title: "Gate",
  body: "Opens at dawn.",
  tags: ["甲、乙"],
  references: [],
  appliesTo: [],
  status: "active",
} as unknown as KnowledgeRecord);

it("separates tags at the commas of either keyboard, a path and a reference only at a comma or a line", () => {
  const typed = "甲，乙、丙, 丁\n甲";
  const words = knowledgeFormWords({ ...form, tags: typed, references: typed, appliesTo: typed });
  expect(words.tags).toEqual(["甲", "乙", "丙", "丁"]);
  expect(words.references).toEqual(["甲，乙、丙", "丁", "甲"]);
  expect(words.appliesTo).toEqual(words.references);
});

it("leaves stored tags as they are while another field is changed", () => {
  expect(changedValues({ ...form, title: "Gates" }, form)).toEqual({ title: "Gates" });
});
