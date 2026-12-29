import { expect, it } from "vitest";
import { isMissingProjectRoot, MISSING_PROJECT_ROOT } from "../../packages/core/src/index.js";

it("tells the root of a project that is gone from any folder", () => {
  expect(isMissingProjectRoot(`${MISSING_PROJECT_ROOT}p-1`)).toBe(true);
  for (const root of ["/dev/null", "/home/user/missing-project:p-1", "C:\\work", ""])
    expect(isMissingProjectRoot(root)).toBe(false);
});
