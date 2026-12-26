import { describe, expect, it } from "vitest";
import type { ProjectRecord } from "../../../packages/core/src/index.js";
import { changedPaths } from "../../../apps/web/src/utils/changed-files.js";
import { inAddedOrder } from "../../../apps/web/src/utils/project-order.js";
import { verificationNote } from "../../../apps/web/src/utils/verification-note.js";

describe("changedPaths", () => {
  it("counts a renamed file once, under its new name", () => {
    const paths = changedPaths({
      changedFiles: ["src/old.ts", "src/new.ts", "src/other.ts"],
      changedFileChanges: [{ path: "src/new.ts", status: "renamed", previousPath: "src/old.ts" }],
    });
    expect(paths).toEqual(["src/new.ts", "src/other.ts"]);
  });

  it("keeps every file of a record without per-file changes", () => {
    expect(changedPaths({ changedFiles: ["a.ts", "b.ts"], changedFileChanges: [] })).toEqual(["a.ts", "b.ts"]);
  });
});

describe("verificationNote", () => {
  it("drops a summary that only repeats the checks, whatever joins them", () => {
    expect(verificationNote("Unit tests 84 passed; types clean.", ["types clean", "Unit tests: 84 passed"])).toBe("");
  });

  it("keeps a summary that says anything more", () => {
    const summary = "Unit tests 84 passed, the retry path by hand.";
    expect(verificationNote(summary, ["Unit tests 84 passed"])).toBe(summary);
    expect(verificationNote(undefined, ["Unit tests 84 passed"])).toBe("");
  });

  it("takes the longer check out first, so one check inside another leaves nothing behind", () => {
    expect(verificationNote("lint and types, lint", ["lint", "lint and types"])).toBe("");
  });
});

describe("inAddedOrder", () => {
  it("lists projects by when they were added and leaves the answer it was given alone", () => {
    const project = (id: string, createdAt: string) => ({ id, createdAt }) as ProjectRecord;
    const answer = [project("b", "2030-02-01T00:00:00.000Z"), project("a", "2030-01-01T00:00:00.000Z")];
    expect(inAddedOrder(answer).map((item) => item.id)).toEqual(["a", "b"]);
    expect(answer.map((item) => item.id)).toEqual(["b", "a"]);
  });
});
