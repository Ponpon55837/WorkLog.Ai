import { afterEach, describe, expect, it } from "vitest";
import { World, type Step } from "../helpers/two-computer-world.js";

const DAY = 24 * 60;
const SETUP: Step[] = [
  ["A", -800, "create", "s1"],
  ["A", -799, "create", "s2"],
  ["A", -798, "create", "s3"],
  ["A", -700, "export", "base"],
  ["B", -690, "import", "base"],
];
const READ: Step[] = [
  ["B", 0, "start", "r"],
  ["B", 5, "save", "r"],
];
const SUMMARY = ["edit", "s1", "summary", "Corrected."] as const;
/** A changes something before T and B receives it after the report. */
const arrives = (...operation: [string, ...unknown[]]): Step[] => [
  ["A", -60, ...operation],
  ["A", -50, "export", "f"],
  ...READ,
  ["B", 60, "import", "f"],
];
const writtenOnA: Step[] = [
  ["A", 0, "start", "r"],
  ["A", 5, "save", "r"],
  ["A", 50, "export", "f"],
];

interface Story {
  name: string;
  steps: Step[];
  /** What the presentation says on B, by source; a source not named is confirmed unchanged. */
  expected: Record<string, string>;
  clocks?: Record<string, number>;
  /** Added to the SETUP minutes, so a computer whose clock is a day off still wrote before it. */
  base?: number;
}

const changed = { s1: "changed" };
const unread = { s1: "unknown", s2: "unknown", s3: "unknown" };

const STORIES: Story[] = [
  { name: "nothing happens", steps: READ, expected: {} },
  { name: "a summary edited on A before T arrives after", steps: arrives(...SUMMARY), expected: changed },
  {
    name: "a verification edited on A before T arrives after",
    steps: arrives("edit", "s1", "verification", "failed"),
    expected: changed,
  },
  {
    name: "a file list edited on A before T arrives after",
    steps: arrives("edit", "s1", "files", ["src/other.ts"]),
    expected: changed,
  },
  { name: "edited here after T", steps: [...READ, ["B", 60, ...SUMMARY]], expected: changed },
  {
    name: "edited and put back",
    steps: [...READ, ["B", 60, ...SUMMARY], ["B", 70, "edit", "s1", "summary", "Summary s1."]],
    expected: changed,
  },
  { name: "linked after T", steps: [...READ, ["B", 60, "link", "s1", "s2"]], expected: {} },
  { name: "Evidence attached after T", steps: [...READ, ["B", 60, "evidence", "s1"]], expected: {} },
  { name: "a link alone arrives", steps: arrives("link", "s1", "s2"), expected: {} },
  { name: "voided after T", steps: [...READ, ["B", 60, "void", "s1"]], expected: { s1: "voided" } },
  {
    name: "voided and restored after T",
    steps: [...READ, ["B", 60, "void", "s1"], ["B", 70, "restore", "s1"]],
    expected: changed,
  },
  { name: "voided on A before T arrives after", steps: arrives("void", "s1"), expected: { s1: "voided" } },
  { name: "the same content imported after T", steps: [...READ, ["B", 60, "import", "base"]], expected: {} },
  {
    name: "deleted for good after T",
    steps: [...READ, ["B", 60, "void", "s1"], ["B", 70, "delete", "s1"]],
    expected: { s1: "missing" },
  },
  {
    name: "an imported report with the same sources",
    steps: [...writtenOnA, ["B", 60, "import", "f"]],
    expected: unread,
  },
  {
    name: "an imported report whose source this computer edited before",
    steps: [["B", -60, ...SUMMARY], ...writtenOnA, ["B", 60, "import", "f"]],
    expected: unread,
  },
  {
    name: "an imported report whose source is edited here later",
    steps: [...writtenOnA, ["B", 60, "import", "f"], ["B", 70, ...SUMMARY]],
    expected: unread,
  },
  {
    name: "A a day ahead: edited and received before T",
    clocks: { A: DAY },
    base: DAY * 2,
    steps: [["A", -60, ...SUMMARY], ["A", -50, "export", "f"], ["B", -40, "import", "f"], ...READ],
    expected: {},
  },
  {
    name: "A a day behind: edited after T",
    clocks: { A: -DAY },
    base: DAY * 2,
    steps: [...READ, ["A", 30, ...SUMMARY], ["A", 40, "export", "f"], ["B", 60, "import", "f"]],
    expected: changed,
  },
  { name: "the clock set back a day, then an edit", steps: [...READ, ["B", 60 - DAY, ...SUMMARY]], expected: changed },
  {
    name: "edited in the millisecond after the read",
    steps: [
      ["B", 0, "start", "r"],
      ["B", 0, ...SUMMARY],
      ["B", 5, "save", "r"],
    ],
    expected: changed,
  },
  { name: "edited in the millisecond before the read", steps: [["B", 0, ...SUMMARY], ...READ], expected: {} },
  {
    name: "edited before and after the read in one millisecond",
    steps: [
      ["B", 0, "edit", "s1", "summary", "First."],
      ["B", 0, "start", "r"],
      ["B", 0, ...SUMMARY],
      ["B", 5, "save", "r"],
    ],
    expected: changed,
  },
  {
    // A bare row write leaves the counter at its stamp, so R equals it: the source is unchanged since the read.
    name: "last write before the read",
    steps: [
      ["B", 0, "ask", "r"],
      ["B", 0, "oldSecret", "s1"],
      ["B", 0, "resume", "r"],
      ["B", 5, "save", "r"],
    ],
    expected: {},
  },
  {
    name: "an import puts an older content back",
    steps: [
      ["B", -60, ...SUMMARY],
      ["A", -45, "edit", "s1", "summary", "First."],
      ["A", -40, "edit", "s1", "summary", "Summary s1."],
      ["A", -30, "export", "f"],
      ...READ,
      ["B", 60, "import", "f"],
    ],
    expected: changed,
  },
  {
    name: "an older content that was only linked later does not replace the edit here",
    steps: [
      ["B", -60, ...SUMMARY],
      ["A", -40, "link", "s1", "s2"],
      ["A", -30, "export", "f"],
      ...READ,
      ["B", 60, "import", "f"],
    ],
    expected: {},
  },
  {
    name: "edited after the start and before the page was read",
    steps: [
      ["B", 0, "start", "r", 1],
      ["B", 1, ...SUMMARY],
      ["B", 2, "page", "r"],
      ["B", 5, "save", "r"],
    ],
    expected: changed,
  },
  {
    name: "edited after the read and before the save",
    steps: [
      ["B", 0, "start", "r"],
      ["B", 2, ...SUMMARY],
      ["B", 5, "save", "r"],
    ],
    expected: changed,
  },
  {
    name: "an old secret masked after T",
    steps: [["B", -60, "oldSecret", "s1"], ...READ, ["B", 60, "mask", "s1"]],
    expected: changed,
  },
  {
    name: "without R, an edit on A before T",
    steps: [...arrives(...SUMMARY), ["B", 70, "forget", "r"]],
    expected: unread,
  },
  {
    name: "without R, edited here after T",
    steps: [...READ, ["B", 60, ...SUMMARY], ["B", 70, "forget", "r"]],
    expected: unread,
  },
  {
    // The content time was written by A, two days ahead: it is not evidence of a change after T.
    name: "without R, a source edited before T on a computer ahead of this one",
    clocks: { A: 2 * DAY },
    base: DAY * 3,
    steps: [...arrives(...SUMMARY), ["B", 70, "forget", "r"]],
    expected: unread,
  },
  { name: "without R, nothing happens", steps: [...READ, ["B", 70, "forget", "r"]], expected: unread },
  {
    // B's database is a copy of A's with the request still open: A's report was not read on B, whatever B's Agent read.
    name: "the summary of a request arrives while this computer's Agent is reading it",
    steps: [
      ["A", -40, "ask", "shared"],
      ["A", -30, "backup", "copy"],
      ["B", -20, "restoreBackup", "copy"],
      ["B", -10, ...SUMMARY],
      ["B", 0, "resume", "shared"],
      ["A", 1, "resume", "shared"],
      ["A", 10, "save", "shared"],
      ["A", 20, "export", "done"],
      ["B", 30, "import", "done"],
    ],
    expected: unread,
  },
];

const worlds: World[] = [];
const world = (clocks?: Record<string, number>) => {
  const made = new World(clocks);
  worlds.push(made);
  return made;
};

afterEach(() => {
  for (const made of worlds.splice(0)) made.close();
});

describe("what a report presentation says about its sources", () => {
  it.each(STORIES)("$name", ({ name: _name, steps, expected, clocks, base = 0 }) => {
    const subject = world(clocks);
    subject.run(SETUP.map(([on, at, ...rest]) => [on, at - base, ...rest] as unknown as Step));
    subject.run(steps);
    const report = steps.some(([, , , first]) => first === "shared") ? "shared" : "r";
    expect(subject.flagged("B", report)).toEqual(expected);
  });
});
