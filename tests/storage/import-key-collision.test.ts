// Two computers used one idempotency key for two Sessions: an import leaves both, whole (#659).
import { afterAll, describe, expect, it } from "vitest";
import { at } from "../helpers/repro-fixture.js";
import {
  bringIn,
  exportOf,
  finalizeUnderKey,
  firstComputer,
  nextComputer,
  partsOf,
  record,
  type Computer,
} from "../helpers/two-computers.js";

const CASES = ["same content", "other content", "other project"] as const;
const DIRECTIONS = ["A to B", "B to A"] as const;
const STRATEGIES = ["merge", "newer-wins"] as const;
const SCOPES = ["whole file", "one project of a larger file"] as const;
const CELLS = CASES.flatMap((content) =>
  DIRECTIONS.flatMap((direction) =>
    STRATEGIES.flatMap((strategy) => SCOPES.map((scope) => [content, direction, strategy, scope] as const)),
  ),
);
const report: string[] = [];

afterAll(() => {
  if (process.env.IMPORT_KEYS_REPORT) console.log(report.join("\n"));
});

const sum = (counts: object) => Object.values(counts).reduce((total: number, count: number) => total + count, 0);

/** The two holders of the key: of one project, or B's of a project of its own. */
function holders(content: (typeof CASES)[number]): [Computer, Computer] {
  const a = firstComputer();
  const b = nextComputer(a);
  if (content !== "other project") return [a, b];
  const project = b.f.project("elsewhere");
  const shared = b.f.finalize(project, "elsewhere", { completedAt: at(0), files: ["src/e.ts"] });
  return [a, { f: b.f, ...project, shared }];
}

describe("two Sessions under one key", () => {
  it.each(CELLS)("%s, %s, %s, %s: both stand whole, and a call sent again makes no third", (...cell) => {
    const [content, direction, strategy, scope] = cell;
    const [a, b] = holders(content);
    const idA = record(a, "one");
    const idB = record(b, content === "same content" ? "one" : "two");
    const [from, into, coming, held] = direction === "A to B" ? [a, b, idA, idB] : [b, a, idB, idA];
    const larger = scope !== "whole file";
    if (larger) from.f.finalize(from.f.project("unrelated"), "unrelated", { completedAt: at(1), files: ["x.ts"] });
    const sent = partsOf(from, coming);
    const before = partsOf(into, held);

    const preview = bringIn(into, exportOf(from, larger), strategy, larger ? from.id : undefined);

    const arrived = partsOf(into, coming);
    const groups = preview.conflictGroups.map((g) => `${g.table}×${g.count} ${g.category}「${g.reason}」`);
    report.push([cell.join(", "), `in ${sum(arrived)}/${sum(sent)}`, sum(preview.conflicts), ...groups].join(" | "));
    expect(Object.values(sent)).not.toContain(0);
    expect(arrived).toEqual(sent);
    expect(partsOf(into, held)).toEqual(before);
    expect(preview.conflictGroups).toEqual([]);

    const count = () => into.f.db.prepare("SELECT COUNT(*) AS n FROM sessions").get()!.n;
    const sessions = count();
    const own = content !== "same content" && into === b ? "two" : "one";
    expect(finalizeUnderKey(into, own)).toMatchObject({ duplicate: true, session: { id: held } });
    expect(count()).toBe(sessions);
  });
});
