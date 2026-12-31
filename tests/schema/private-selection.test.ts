// #675: the shapes a private selection and an editor save are read by. Every expected value is written out.
import { describe, expect, it } from "vitest";
import {
  finalizeSessionInputSchema,
  privateSelectionSchema,
  saveSessionEditsInputSchema,
  storedAgentReviewPagesSchema,
  updateSessionSummaryInputSchema,
  updateSessionWorkSummaryInputSchema,
} from "../../packages/schema/src/index.js";

const block = { start: 0, end: 20 };
const save = { sessionId: "s1", idempotencyKey: "k1", baseVersion: "v1" };

describe("privateSelectionSchema", () => {
  it("names the revision the writer read and takes any number of blocks up to 50, none included", () => {
    expect(privateSelectionSchema.safeParse({ baseVersion: "v1", blocks: [] }).success).toBe(true);
    expect(privateSelectionSchema.safeParse({ baseVersion: "v1", blocks: Array(50).fill(block) }).success).toBe(true);
    expect(privateSelectionSchema.safeParse({ baseVersion: "v1", blocks: Array(51).fill(block) }).success).toBe(false);
    expect(privateSelectionSchema.safeParse({ blocks: [] }).success).toBe(false);
    expect(privateSelectionSchema.safeParse({ baseVersion: "  ", blocks: [] }).success).toBe(false);
  });

  it("reads a block as a field name (optional, trimmed) and a range of whole numbers with an end after 0", () => {
    const read = privateSelectionSchema.parse({ baseVersion: "v1", blocks: [{ field: " summary ", ...block }] });
    expect(read.blocks).toEqual([{ field: "summary", start: 0, end: 20 }]);
    for (const bad of [
      { start: -1, end: 5 },
      { start: 0, end: 0 },
      { start: 0.5, end: 5 },
      { field: "", start: 0, end: 5 },
    ]) {
      expect(privateSelectionSchema.safeParse({ baseVersion: "v1", blocks: [bad] }).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });
});

describe("the writes that take a selection", () => {
  const selection = { baseVersion: "v1", blocks: [block] };
  it("accept a privateSelection beside their own fields", () => {
    const finalize = finalizeSessionInputSchema.safeParse({
      projectRoot: "C:/tracked/project",
      idempotencyKey: "k",
      title: "T",
      summary: "S",
      changedFiles: [],
      verification: { status: "not_run" },
      privateSelection: selection,
    });
    expect(finalize.success).toBe(true);
    expect(
      updateSessionSummaryInputSchema.parse({
        sessionId: "s",
        idempotencyKey: "k",
        summary: "S",
        privateSelection: selection,
      }).privateSelection,
    ).toEqual({ baseVersion: "v1", blocks: [{ start: 0, end: 20 }] });
    expect(
      updateSessionWorkSummaryInputSchema.safeParse({
        sessionId: "s",
        idempotencyKey: "k",
        mode: "patch",
        workSummary: { outcomes: ["o"] },
        privateSelection: selection,
      }).success,
    ).toBe(true);
  });
});

describe("saveSessionEditsInputSchema", () => {
  it("takes a save of any one of the four parts", () => {
    expect(saveSessionEditsInputSchema.safeParse({ ...save, title: "T" }).success).toBe(true);
    expect(saveSessionEditsInputSchema.safeParse({ ...save, summary: "S" }).success).toBe(true);
    expect(saveSessionEditsInputSchema.safeParse({ ...save, workSummary: { outcomes: ["o"] } }).success).toBe(true);
    expect(saveSessionEditsInputSchema.safeParse({ ...save, verification: { status: "passed" } }).success).toBe(true);
  });

  it("refuses a save that names none of them, with the reason", () => {
    const none = saveSessionEditsInputSchema.safeParse(save);
    expect(none.success).toBe(false);
    expect(none.error?.issues.map((issue) => issue.message)).toEqual([
      "A save names at least one of title, summary, workSummary and verification.",
    ]);
  });

  it("needs the version it was read at and, when it selects blocks, at least one", () => {
    expect(saveSessionEditsInputSchema.safeParse({ sessionId: "s1", idempotencyKey: "k1", title: "T" }).success).toBe(
      false,
    );
    expect(saveSessionEditsInputSchema.safeParse({ ...save, title: "T", privateBlocks: [block] }).success).toBe(true);
    expect(saveSessionEditsInputSchema.safeParse({ ...save, title: "T", privateBlocks: [] }).success).toBe(false);
  });
});

describe("storedAgentReviewPagesSchema", () => {
  it("reads the pages a request stored, each with the reasons it was named for, with their total or without", () => {
    const pages = [{ slug: "a", title: "A", reasons: [] }];
    expect(storedAgentReviewPagesSchema.parse(pages)).toEqual(pages);
    expect(storedAgentReviewPagesSchema.parse({ total: 13, items: pages })).toEqual({ total: 13, items: pages });
    expect(storedAgentReviewPagesSchema.safeParse({ items: pages }).success).toBe(false);
    expect(
      storedAgentReviewPagesSchema.safeParse([{ slug: "a", title: "A", reasons: ["no_such_reason"] }]).success,
    ).toBe(false);
  });
});
