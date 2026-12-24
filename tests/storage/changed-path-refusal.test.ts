/* A path the path tables cannot hold is refused when it is written, not left for the projection to skip (#659). */
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { InvalidChangedPathError, normalizeChangedFilePath } from "../../packages/storage/src/session-record-codecs.js";

const root = resolve("/fictional/project");

it.each(["", "a\0b.ts", "\0"])("refuses %j", (path) => {
  expect(() => normalizeChangedFilePath(root, path)).toThrow(InvalidChangedPathError);
});

it("keeps other unusual names", () => {
  expect(normalizeChangedFilePath(root, "a\u0001b.ts")).toBe("a\u0001b.ts");
});
