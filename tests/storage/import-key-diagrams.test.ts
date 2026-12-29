// The diagrams of one record written on two computers follow the text that is kept, as a whole set (#659).
import { describe, expect, it } from "vitest";
import {
  bringIn,
  exportOf,
  finalizedId,
  firstComputer,
  KEY,
  nextComputer,
  type Computer,
} from "../helpers/two-computers.js";

const source = (name: string) => JSON.stringify({ version: 1, nodes: [{ id: "n", label: name }], edges: [] });
const diagram = (name: string) => ({
  kind: "architecture" as const,
  formatVersion: 1 as const,
  title: name,
  source: source(name),
});

function finalizeWith(
  on: Computer,
  text: string,
  names: readonly string[],
  status: "passed" | "in_progress" = "passed",
  idempotencyKey = KEY,
): string {
  return finalizedId(
    on.f.store.finalizeSession({
      projectRoot: on.root,
      idempotencyKey,
      title: `Title ${text}`,
      summary: `Summary ${text}.`,
      verification: { status },
      diagrams: names.map(diagram),
    }),
  );
}

/** The text and the diagrams a computer holds of a record; `shown` leaves the void ones out. */
function held(on: Computer, id: string) {
  const { summary } = on.f.db.prepare("SELECT summary FROM sessions WHERE id = ?").get(id) as { summary: string };
  const rows = on.f.db
    .prepare(
      "SELECT title, voided_at IS NOT NULL AS voided, source FROM session_diagrams WHERE session_id = ? ORDER BY title",
    )
    .all(id) as Array<{ title: string; voided: number; source: string }>;
  for (const row of rows) expect(row.source).toContain(JSON.stringify(row.title));
  return { summary, diagrams: rows.map(({ title, voided }) => (voided ? `${title} (void)` : title)) };
}

/** One start record on both computers, with `names` of diagrams. */
function started(names: readonly string[]): [Computer, Computer, string] {
  const a = firstComputer();
  const b = nextComputer(a);
  const id = finalizeWith(a, "start", names, "in_progress");
  bringIn(b, exportOf(a));
  return [a, b, id];
}

describe("the diagrams of one record written on two computers", () => {
  const CASES: ReadonlyArray<[string, string[], string[], string[]]> = [
    ["the winning text has none", ["s"], ["a"], []],
    ["the winning text has fewer", ["s"], ["a1", "a2", "a3"], ["b1"]],
    ["the winning text has more", ["s"], ["a1"], ["b1", "b2", "b3"]],
    ["the start record had none", [], ["a1", "a2"], ["b1"]],
    ["the losing text has none", ["s"], [], ["b1", "b2"]],
  ];

  it.each(CASES)("are those of the later text everywhere, whichever file comes first: %s", (_, first, ofA, ofB) => {
    const [a, b, id] = started(first);
    finalizeWith(a, "on A", ofA, "in_progress");
    bringIn(b, exportOf(a));
    // Named by its address: its diagrams stay under the key the record was made under.
    finalizeWith(b, "on B", ofB, "passed", `record:${id}`);
    const files = [exportOf(a), exportOf(b)] as const;
    const expected = { summary: "Summary on B.", diagrams: ofB };

    for (const order of [
      [0, 1],
      [1, 0],
    ] as const) {
      const c = nextComputer(a);
      for (const from of order) bringIn(c, files[from]);
      expect(held(c, id), order.join()).toEqual(expected);
      expect(bringIn(c, files[1]).writesData).toBe(false);
    }
    const kept = bringIn(b, files[0]);
    expect(kept.conflictGroups).toEqual([]);
    const taken = bringIn(a, files[1]);
    expect([held(a, id), held(b, id)]).toEqual([expected, expected]);
    expect(taken.replacedLocal.session_diagrams ?? 0).toBe(
      Math.max(0, ofA.length - 1) + (ofA.length > 0 && ofB.length === 0 ? 1 : 0),
    );
    expect(bringIn(a, exportOf(b)).writesData).toBe(false);
  });

  it("are the ones drawn later where the record says the same", () => {
    const a = firstComputer();
    const b = nextComputer(a);
    const drawn = (name: string) => {
      const drawing = { ...diagram("Drawing"), source: source(name) };
      const result = a.f.store.finalizeSession({
        projectRoot: a.root,
        idempotencyKey: KEY,
        title: "Title",
        summary: "Summary.",
        completedAt: "2026-03-02T09:00:00.000Z",
        verification: { status: "in_progress" },
        diagrams: [drawing],
      });
      return finalizedId(result);
    };
    const sourceOn = (on: Computer) => String(on.f.db.prepare("SELECT source FROM session_diagrams").get()!.source);
    drawn("first");
    bringIn(b, exportOf(a));
    drawn("second");
    expect(sourceOn(a)).toContain(`"second"`);
    expect(bringIn(b, exportOf(a)).conflictGroups).toEqual([]);
    expect(sourceOn(b)).toBe(sourceOn(a));
    expect(bringIn(b, exportOf(a)).writesData).toBe(false);
  });

  it("are asked about where both computers drew another one for a record that says the same", () => {
    const a = firstComputer();
    const b = nextComputer(a);
    const id = finalizeWith(a, "alike", ["s"]);
    bringIn(b, exportOf(a));
    for (const [on, name] of [[a, "on A"] as const, [b, "on B"] as const]) {
      on.f.db.prepare("UPDATE session_diagrams SET source = ? WHERE session_id = ?").run(source(name), id);
    }
    const sourceOn = (on: Computer) => on.f.db.prepare("SELECT source FROM session_diagrams").all();
    for (const [to, from, here] of [[b, a, "on B"] as const, [a, b, "on A"] as const]) {
      const { conflictGroups } = bringIn(to, exportOf(from));
      expect(conflictGroups.map(({ table, category }) => [table, category])).toEqual([
        ["session_diagrams", "both_changed"],
      ]);
      expect(sourceOn(to)).toEqual([{ source: source(here) }]);
    }
  });

  it("stay with each computer's text where both completed the record without knowing it", () => {
    const [a, b, id] = started(["s"]);
    finalizeWith(a, "on A", ["a1", "a2"]);
    finalizeWith(b, "on B", ["b1"], "passed", `record:${id}`);
    const files = [exportOf(a), exportOf(b)] as const;
    for (const [on, file] of [[a, files[1]] as const, [b, files[0]] as const]) {
      const { conflictGroups } = bringIn(on, file);
      expect(conflictGroups.map(({ table, category }) => [table, category])).toEqual([["sessions", "both_changed"]]);
      // The history of the other one came along the first time.
      expect(bringIn(on, file).writesData).toBe(false);
    }
    expect(held(a, id)).toEqual({ summary: "Summary on A.", diagrams: ["a1", "a2"] });
    expect(held(b, id)).toEqual({ summary: "Summary on B.", diagrams: ["b1"] });
  });

  it("stay as they are where the text that wins is not taken, as `merge` reports it", () => {
    const [a, b, id] = started(["s"]);
    finalizeWith(a, "on A", ["a1", "a2"], "in_progress");
    bringIn(b, exportOf(a));
    finalizeWith(b, "on B", ["b1"], "passed", `record:${id}`);
    const { conflictGroups } = bringIn(a, exportOf(b), "merge");
    expect(conflictGroups.map(({ table, category }) => [table, category])).toEqual([["sessions", "newer_content"]]);
    expect(held(a, id)).toEqual({ summary: "Summary on A.", diagrams: ["a1", "a2"] });
  });

  it("leave a diagram attached by itself alone, on either side", () => {
    const [a, b, id] = started(["s"]);
    finalizeWith(a, "on A", ["a1"], "in_progress");
    bringIn(b, exportOf(a));
    finalizeWith(b, "on B", [], "passed", `record:${id}`);
    a.f.store.attachDiagram({ sessionId: id, idempotencyKey: "later", ...diagram("attached on A") });
    b.f.store.attachDiagram({ sessionId: id, idempotencyKey: "later", ...diagram("attached on B") });
    const files = [exportOf(a), exportOf(b)] as const;
    bringIn(a, files[1]);
    bringIn(b, files[0]);
    for (const on of [a, b]) expect(held(on, id).diagrams).toEqual(["attached on A", "attached on B"]);
    expect(held(a, id).summary).toBe(held(b, id).summary);
  });

  it("carry the void state of the same diagram", () => {
    const [a, b, id] = started(["s"]);
    finalizeWith(a, "done", ["one"]);
    bringIn(b, exportOf(a));
    const { id: diagramId } = a.f.db.prepare("SELECT id FROM session_diagrams WHERE session_id = ?").get(id) as {
      id: string;
    };
    a.f.store.setDiagramVoid({ diagramId, voided: true, reason: "Fictional reason." });
    bringIn(b, exportOf(a));
    expect(held(b, id).diagrams).toEqual(["one (void)"]);
  });
});
