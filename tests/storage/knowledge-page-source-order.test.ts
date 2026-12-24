import { afterEach, describe, expect, it } from "vitest";
import { World, type Step } from "../helpers/two-computer-world.js";

const SETUP: Step[] = [
  ["A", -800, "create", "s1"],
  ["A", -799, "create", "s2"],
  ["A", -700, "export", "base"],
  ["B", -690, "import", "base"],
  ["C", -690, "import", "base"],
];
const EDIT = ["edit", "s1", "summary", "Corrected."] as const;
const PAGE: Step = ["B", 0, "writePage", ["s1"]];

interface Story {
  name: string;
  steps: Step[];
  /** What a read on B says changed. */
  changed: string[];
}

const STORIES: Story[] = [
  { name: "nothing about the source", steps: [PAGE, ["B", 10, "edit", "s2", "summary", "Other."]], changed: [] },
  { name: "edited here after the save", steps: [PAGE, ["B", 10, ...EDIT]], changed: ["s1"] },
  {
    name: "a summary edited on A before the read, imported after the save",
    steps: [["A", -60, ...EDIT], ["A", -50, "export", "f"], PAGE, ["B", 10, "import", "f"]],
    changed: ["s1"],
  },
  {
    name: "a file list edited on A before the read, imported after the save",
    steps: [
      ["A", -60, "edit", "s1", "files", ["src/other.ts"]],
      ["A", -50, "export", "f"],
      PAGE,
      ["B", 10, "import", "f"],
    ],
    changed: ["s1"],
  },
  {
    name: "edited on A and imported before the page is written",
    steps: [["A", -60, ...EDIT], ["A", -50, "export", "f"], ["B", -40, "import", "f"], PAGE],
    changed: [],
  },
  {
    name: "a page written on A arrives with the edit its writer had read",
    steps: [
      ["A", -60, ...EDIT],
      ["A", 0, "writePage", ["s1"]],
      ["A", 5, "export", "f"],
      ["B", 10, "import", "f"],
    ],
    changed: [],
  },
  {
    name: "a page written on A, and an earlier edit of C that arrives later",
    steps: [
      ["C", -60, ...EDIT],
      ["C", -50, "export", "c"],
      ["A", 0, "writePage", ["s1"]],
      ["A", 5, "export", "a"],
      ["B", 10, "import", "a"],
      ["B", 20, "import", "c"],
    ],
    changed: ["s1"],
  },
  {
    name: "read and saved again after the import",
    steps: [
      ["A", -60, ...EDIT],
      ["A", -50, "export", "f"],
      PAGE,
      ["B", 10, "import", "f"],
      ["B", 20, "writePage", ["s1"]],
    ],
    changed: [],
  },
];

const worlds: World[] = [];
function world(): World {
  const made = new World();
  worlds.push(made);
  return made;
}

afterEach(() => {
  for (const made of worlds.splice(0)) made.close();
});

describe("whether a cited source of a Knowledge page changed", () => {
  it.each(STORIES)("$name", ({ steps, changed }) => {
    const subject = world().run(SETUP).run(steps);
    expect(subject.changedOnPage("B")).toEqual(changed);
  });

  // The read stops short of its own point when its list is cut, so a change it did show is reported once more.
  it("reports an edit once more after a save whose list of late records was cut", { timeout: 60_000 }, () => {
    const late = Array.from({ length: 80 }, (_, index): Step => [
      "A",
      -900 + index / 100,
      "create",
      `late${index}`,
      ["src/s1.ts"],
    ]);
    const subject = world()
      .run(SETUP)
      .run([PAGE, ...late, ["A", 5, "export", "f"], ["B", 10, "import", "f"], ["B", 20, ...EDIT]])
      .run([["B", 30, "writePage", ["s1"]]]);
    expect(subject.changedOnPage("B")).toEqual(["s1"]);
  });
});
