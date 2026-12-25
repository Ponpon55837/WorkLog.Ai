import { describe, expect, it } from "vitest";
import { pathCandidates } from "../../packages/storage/src/file-history-paths.js";
import { extractChangedFiles } from "../../packages/storage/src/handoff-parser.js";

/** `İ` is one code unit and its lowercase is two, so a lowercased name is longer than the name written. */
const NAME = "İ-project";

describe("a root or project name whose lowercase is longer", () => {
  it.each([
    [`/work/${NAME}/src/a.ts`, "src/a.ts"],
    [`/WORK/${NAME}/src/a.ts`, "src/a.ts"],
    [`/work/${NAME}`, undefined],
    [`${NAME}/src/a.ts`, "src/a.ts"],
    ["/elsewhere/src/a.ts", "/elsewhere/src/a.ts"],
  ])("cuts %s at the length of the text it matched", (input, expected) => {
    const found = pathCandidates(input, "key", [{ name: NAME, rootPath: `/work/${NAME}/` }]);
    expect(found.at(-1)?.shown).toBe(expected);
  });

  it("cuts a project name from a handoff's changed file the same way", () => {
    expect(extractChangedFiles(`changedFiles: ["${NAME}/src/a.ts"]`, `/work/${NAME}`)).toEqual(["src/a.ts"]);
  });
});
