import { describe, expect, it } from "vitest";
import { describeUnknownOperation, suggestOperations } from "../../apps/mcp/src/unknown-operation.js";

const READ = ["work_get_context", "work_get_file_history", "work_search_knowledge", "work_recall"];

describe("suggestOperations", () => {
  it("lists names within edit distance three, nearest first", () => {
    expect(suggestOperations("work_get_contex", READ)).toEqual(["work_get_context"]);
    expect(suggestOperations("work_recal", ["work_recall", "work_recap", "work_get_context"])).toEqual([
      "work_recall",
      "work_recap",
    ]);
  });

  it("falls back to names sharing at least two tokens, most shared first", () => {
    expect(suggestOperations("work_list_knowledge_pages", READ)).toEqual([]);
    expect(suggestOperations("work_get_knowledge_file", READ)).toEqual(["work_get_file_history"]);
  });

  it("accepts one shared token when it is half of a two-token name", () => {
    expect(suggestOperations("work_list_knowledge", READ)).toEqual(["work_search_knowledge"]);
  });

  it("ignores the work prefix and a single shared token", () => {
    expect(suggestOperations("work_get_nothing_at_all", READ)).toEqual([]);
  });

  it("returns at most three names", () => {
    const many = ["work_aaaa", "work_aaab", "work_aaac", "work_aaad"];
    expect(suggestOperations("work_aaax", many)).toHaveLength(3);
  });
});

describe("describeUnknownOperation", () => {
  const operations = [
    { name: "work_get_context", dispatcherName: "work_read" },
    { name: "work_finalize_session", dispatcherName: "work_write_idempotent" },
  ];

  it("omits suggestions when nothing is close", () => {
    const body = describeUnknownOperation("work_zzz", "work_read", operations);
    expect(body).not.toHaveProperty("suggestions");
  });

  it("names the other dispatcher when only its operation is close", () => {
    expect(describeUnknownOperation("work_finalize_sesion", "work_read", operations)).toEqual({
      code: "UNKNOWN_OPERATION",
      error: "work_finalize_session is served by work_write_idempotent; call that dispatcher.",
      dispatcher: "work_write_idempotent",
    });
  });

  it("does not echo an empty or unsafe name", () => {
    expect(describeUnknownOperation("", "work_read", operations).error).toBe("Unknown operation for work_read.");
    expect(describeUnknownOperation("a b", "work_read", operations).error).toBe("Unknown operation for work_read.");
  });

  it("does not compare a name too long to echo against the operations", () => {
    const body = describeUnknownOperation(`work_get_context${"x".repeat(1_000_000)}`, "work_read", operations);
    expect(body).toEqual({
      code: "UNKNOWN_OPERATION",
      error: "Unknown operation for work_read.",
      index: "work-intelligence://agent/tool-contracts",
    });
  });
});
