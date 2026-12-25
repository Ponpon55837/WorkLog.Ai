import { describe, expect, it } from "vitest";
import {
  locateKnowledgePageSection,
  type KnowledgePageSectionTarget,
} from "../../../apps/web/src/utils/knowledge-page-location.js";

const page = (version: number, ...headings: string[]) => ({
  version,
  sections: headings.map((heading) => ({ heading })),
});
const found = (index: number, heading: string, headingUnique = true): KnowledgePageSectionTarget => ({
  index,
  heading,
  headingUnique,
  version: 3,
});

describe("where a searched section is in the page as it is now", () => {
  it.each([
    ["nothing changed", page(3, "Build", "Deploy"), found(1, "Deploy"), 1],
    ["the section moved", page(4, "Deploy", "Build"), found(1, "Deploy"), 0],
    ["the page was saved with the section where it was", page(4, "Build", "Deploy"), found(1, "Deploy"), 1],
    ["the heading differs only in case and space", page(4, "Build", " DEPLOY "), found(1, "Deploy"), 1],
    ["the heading changed", page(4, "Build", "Release"), found(1, "Deploy"), null],
    ["the section was removed", page(4, "Build"), found(1, "Deploy"), null],
    ["the heading now appears twice", page(4, "Deploy", "Deploy"), found(1, "Deploy"), null],
    // Known limit: a new section under the old heading is taken to be the same one.
    ["another section took the heading", page(4, "Build", "Deploy"), found(1, "Deploy"), 1],
    ["a repeated heading at the same version", page(3, "Notes", "Notes"), found(1, "Notes", false), 1],
    ["one of two repeated headings is left", page(4, "Notes"), found(1, "Notes", false), null],
    ["an import numbered the versions again", page(3, "Deploy", "Build"), found(1, "Deploy"), 0],
  ])("%s", (_name, current, target, expected) => {
    expect(locateKnowledgePageSection(current, target)).toBe(expected);
  });

  it("never opens another section's heading, whatever happened between the search and the open", () => {
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    const names = ["Build", "Deploy", "Notes", "Release", "Rollback"];
    for (let run = 0; run < 2000; run += 1) {
      const before = Array.from({ length: 1 + random(5) }, () => names[random(names.length)]!);
      const index = random(before.length);
      const heading = before[index]!;
      const unique = before.filter((name) => name === heading).length === 1;
      const after = [...before];
      const version = 3 + random(2);
      if (version > 3) {
        after.splice(random(after.length), random(2));
        if (random(2)) after.splice(random(after.length + 1), 0, names[random(names.length)]!);
        after.sort(() => random(3) - 1);
      }
      const current = version === 3 ? page(3, ...before) : page(version, ...after);
      const at = locateKnowledgePageSection(current, found(index, heading, unique));
      const matches = current.sections.filter((section) => section.heading === heading).length;
      if (at === null) expect(version === 3 || !unique || matches !== 1).toBe(true);
      else expect(current.sections[at]!.heading).toBe(heading);
    }
  });
});
