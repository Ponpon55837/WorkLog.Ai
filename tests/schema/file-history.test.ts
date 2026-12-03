import { describe, expect, it } from "vitest";
import { fileHistoryQuerySchema, isRepositoryRelativePath } from "../../packages/schema/src/index.js";

const root = "/fictional/lighthouse";

describe("file history query", () => {
  it("accepts repository-relative paths with either separator", () => {
    for (const path of ["src/lamp/beam.ts", "./src/lamp/beam.ts", "src\\lamp\\beam.ts", "README.md", "a..b/c.ts"]) {
      expect(isRepositoryRelativePath(path), path).toBe(true);
    }
  });

  it("rejects absolute, home, drive, UNC, traversal, and control-character paths", () => {
    for (const path of [
      "/etc/hosts",
      "\\\\server\\share\\a.ts",
      "C:\\temp\\a.ts",
      "c:a.ts",
      "~/a.ts",
      "../a.ts",
      "src/../../a.ts",
      "src\\..\\a.ts",
      "src/\u0000a.ts",
    ]) {
      expect(isRepositoryRelativePath(path), JSON.stringify(path)).toBe(false);
    }
  });

  it("bounds the path count and length, rejects unknown keys, and pages one path only", () => {
    // A keyset cursor's shape only; which list, database and path it belongs to is checked by the store.
    const cursor = "WzEsImZpbGVIaXN0b3J5LnNlc3Npb25zIl0";
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a.ts"], cursor }).success).toBe(true);
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a.ts", "b.ts"], cursor }).success).toBe(
      false,
    );
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: [] }).success).toBe(false);
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a", "b", "c", "d"] }).success).toBe(false);
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a".repeat(501)] }).success).toBe(false);
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a.ts"], limit: 11 }).success).toBe(false);
    expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a.ts"], depth: 1 }).success).toBe(false);
  });

  it("refuses a cursor that is not a keyset cursor's shape", () => {
    for (const forged of ["not a cursor", "!!", "a".repeat(2_000)]) {
      expect(fileHistoryQuerySchema.safeParse({ projectRoot: root, paths: ["a.ts"], cursor: forged }).success).toBe(
        false,
      );
    }
  });
});
