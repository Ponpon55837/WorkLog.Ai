import { describe, expect, it } from "vitest";
import { attentionQuerySchema } from "../../packages/schema/src/index.js";

describe("the attention list query", () => {
  it("takes the first rows of every kind, or one page of a kind, never both", () => {
    const issues = (query: unknown) =>
      attentionQuerySchema.safeParse(query).error?.issues.map(({ path, message }) => [path.join("."), message]) ?? [];
    expect(issues({ rows: "5" })).toEqual([]);
    expect(issues({ limit: "5" })).toEqual([]);
    expect(issues({ rows: "5", limit: "5" })).toEqual([["rows", "rows goes with neither cursor nor limit."]]);
  });
});
