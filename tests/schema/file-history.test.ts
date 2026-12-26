import { describe, expect, it } from "vitest";
import { MAX_CHANGED_PATH_LENGTH } from "../../packages/core/src/index.js";
import {
  contextQuerySchema,
  fileHistoryQuerySchema,
  finalizeSessionInputSchema,
  hotspotSessionsQuerySchema,
  recallQuerySchema,
  updateSessionMetadataInputSchema,
  isRepositoryRelativePath,
} from "../../packages/schema/src/index.js";

const root = "/fictional/lighthouse";

describe("file history query", () => {
  it("accepts repository-relative paths with either separator", () => {
    for (const path of [
      ...["src/lamp/beam.ts", "./src/lamp/beam.ts", "src\\lamp\\beam.ts", "README.md", "a..b/c.ts"],
      // Names a write stores.
      ...["~tmp/a.ts", "~/a.ts", "x:notes/a.ts", "c:a.ts", "src/tab\tname.ts", " lead.ts", " "],
    ]) {
      expect(isRepositoryRelativePath(path), path).toBe(true);
    }
  });

  it("rejects an empty path, a leading separator, parent segments and U+0000", () => {
    for (const path of [
      "",
      "/etc/hosts",
      "/etc/passwd",
      "../q",
      "\\\\server\\share\\a.ts",
      "../a.ts",
      "src/../../a.ts",
      "src\\..\\a.ts",
      "src/\u0000a.ts",
    ]) {
      expect(isRepositoryRelativePath(path), JSON.stringify(path)).toBe(false);
    }
  });

  it("bounds the path count, rejects unknown keys, and pages one path only", () => {
    // A keyset cursor's shape only; which list, database and path it belongs to is checked by the store.
    const cursor = "WzEsImZpbGVIaXN0b3J5LnNlc3Npb25zIl0";
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a.ts"], cursor }).success).toBe(true);
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a.ts", "b.ts"], cursor }).success).toBe(
      false,
    );
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: [] }).success).toBe(false);
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a", "b", "c", "d"] }).success).toBe(false);
    const longest = "a".repeat(MAX_CHANGED_PATH_LENGTH);
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: [longest] }).success).toBe(true);
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: [`${longest}a`] }).success).toBe(false);
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a.ts"], limit: 11 }).success).toBe(false);
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a.ts"], depth: 1 }).success).toBe(false);
  });

  it("takes every path a write takes and no longer one, and says the limit", () => {
    expect(MAX_CHANGED_PATH_LENGTH).toBe(1_000);
    const session = {
      projectRoot: root,
      idempotencyKey: "k",
      title: "t",
      summary: "s",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      verification: { status: "passed" },
    };
    const issuesWith = {
      "a write": (path: string) => finalizeSessionInputSchema.safeParse({ ...session, changedFiles: [path] }),
      "a write's rename": (path: string) =>
        finalizeSessionInputSchema.safeParse({
          ...session,
          changedFiles: ["b"],
          changedFileChanges: [{ path: "b", previousPath: path, status: "renamed" }],
        }),
      "a metadata update": (path: string) =>
        updateSessionMetadataInputSchema.safeParse({ sessionId: "s", idempotencyKey: "k", changedFiles: [path] }),
      "file history": (path: string) => fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: [path] }),
      "a hotspot's Sessions": (path: string) => hotspotSessionsQuerySchema.safeParse({ projectId: "p", path }),
      recall: (path: string) => recallQuerySchema.safeParse({ projectRoot: root, paths: [path] }),
      context: (path: string) => contextQuerySchema.safeParse({ projectRoot: root, paths: [path] }),
    };
    for (const [name, parse] of Object.entries(issuesWith)) {
      expect(parse("a".repeat(1_000)).error?.issues, `${name}: 1,000 characters`).toBeUndefined();
      const refused = parse("a".repeat(1_001)).error?.issues;
      expect(refused, `${name}: 1,001 characters`).toMatchObject([{ code: "too_big", maximum: 1_000 }]);
      expect(refused![0]!.message, name).toContain("1000");
    }
  });

  it("refuses a cursor that is not a keyset cursor's shape", () => {
    for (const forged of ["not a cursor", "!!", "a".repeat(2_000)]) {
      expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a.ts"], cursor: forged }).success).toBe(
        false,
      );
    }
  });
});
