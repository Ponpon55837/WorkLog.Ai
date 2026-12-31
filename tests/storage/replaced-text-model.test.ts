// Whose each item of a text is, against an oracle that remembers who last put it there (#747). Every wrong rule below
// was one that somebody proposed or built; each must be found out by the same sequences.
import { describe, expect, it } from "vitest";
import { judgeText, type TextMarks } from "../../packages/storage/src/replaced-text.js";
import { mulberry32 } from "../helpers/graph-world.js";

type Writer = "agent" | "web" | "import";
type Judge = typeof judgeText;
const WRITERS: readonly Writer[] = ["agent", "web", "import"];
const WORDS = ["a", "b", "c", "d", "e"];
const [SEQUENCES, WRITES] = [5_000, 12];

/** The writes that should have been told and were not, and those told of nothing lost. */
function against(judge: Judge, field: "list" | "text") {
  const found = { missed: 0, extra: 0, widest: 0 };
  for (let seed = 1; seed <= SEQUENCES; seed += 1) {
    const random = mulberry32(seed);
    const pick = (n: number) => Math.floor(random() * n);
    let items: string[] = [];
    let marks: TextMarks = {};
    let origin = new Map<string, Writer>();
    for (let write = 0; write < WRITES; write += 1) {
      const writer = WRITERS[pick(3)]!;
      const next = field === "text" ? [WORDS[pick(5)]!] : WORDS.filter(() => pick(2) === 0);
      const lost = items.filter((item) => !next.includes(item));
      const due = writer === "agent" && lost.some((item) => origin.get(item) !== "agent");
      const stored = (list: string[]) => (field === "text" ? (list[0] ?? "") : list);
      const judged = judge(marks, [{ field: "f", previous: stored(items), next: stored(next) }], writer);
      const told = judged.kept.length > 0;
      if (due && !told) found.missed += 1;
      if (told && !due) found.extra += 1;
      marks = judged.marks;
      found.widest = Math.max(found.widest, (marks.f ?? "").length);
      origin = new Map(next.map((item) => [item, items.includes(item) ? origin.get(item)! : writer]));
      items = next;
    }
  }
  return found;
}

const WRONG: Record<string, Judge> = {
  "a person's write leaves the marks": (marks, changes, writer) =>
    writer === "web" ? { kept: [], marks } : judgeText(marks, changes, writer),
  "an import leaves the marks": (marks, changes, writer) =>
    writer === "import" ? { kept: [], marks } : judgeText(marks, changes, writer),
  "what an Agent sends back becomes its own": (marks, changes, writer) =>
    writer === "agent"
      ? {
          kept: judgeText(marks, changes, writer).kept,
          marks: judgeText(
            {},
            changes.map((change) => ({ ...change, previous: [] })),
            writer,
          ).marks,
        }
      : judgeText(marks, changes, writer),
  "one mark for the whole field": (marks, changes, writer) => {
    const whole = changes.map(({ field, previous, next }) => ({
      field,
      previous: JSON.stringify(previous),
      next: JSON.stringify(next),
    }));
    return judgeText(marks, whole, writer);
  },
};

describe("whose the items of a text are", () => {
  it.each(["list", "text"] as const)("is what an oracle says after every write: %s", (field) => {
    // Eight digits an item, so five items take forty.
    expect(against(judgeText, field)).toEqual({ missed: 0, extra: 0, widest: field === "list" ? 40 : 8 });
  });

  it.each(Object.entries(WRONG))("is told apart from: %s", (_name, judge) => {
    const { missed, extra } = against(judge, "list");
    expect(missed + extra).toBeGreaterThan(100);
  });
});
