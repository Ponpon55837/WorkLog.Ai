// #675 B round 2 (advice-675-copies): the edges of the two rules, each a case a formula could get wrong.
//   copies   a copy is an occurrence of a hidden block's text, tags included: nested, repeated, empty, escaped
//   identity an item is the row it was by its text as sent: repeated items, a block of two hidden, an edit with a hide
// Synthetic data only.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { listTextOf, privateBlocksOf } from "../../packages/core/src/index.js";
import { blockStretches, hideSessionCopies } from "../../packages/storage/src/database-redaction.js";
import { pairSameWords } from "../../packages/core/src/outstanding-item-matching.js";
import { hiddenBlocks } from "../../packages/storage/src/session-text-writes.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Any = Record<string, any>;
const MARK = "[REDACTED:private_block]";
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function world() {
  const dir = makeTemporaryDirectory("copies675-edges-");
  directories.push(dir);
  const root = join(dir, "project");
  mkdirSync(root);
  const dbPath = join(dir, "t.sqlite");
  const store = new WorkIntelligenceStore(dbPath);
  const project = store.addProject("P", root);
  store.updateProject(project.id, { status: "tracked" });
  const ws = (o: Any = {}) => ({ outcomes: ["o"], scope: ["s"], decisions: [], verification: [], nextSteps: [], ...o });
  const complete = (key: string, fields: Any): Any => {
    const start = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: "Start",
      summary: "Start.",
      workSummary: ws(),
      verification: { status: "in_progress" },
    } as never) as Any;
    const done = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: "T",
      summary: "Sum.",
      verification: { status: "passed" },
      // Rule b: a field sent whole that keeps a tag as text names the revision it was written against; no block is hidden.
      privateSelection: { baseVersion: start.session.writeRevision, blocks: [] },
      ...fields,
      workSummary: ws(fields.workSummary),
    } as never) as Any;
    return store.getSessionById(done.session.id) as Any;
  };
  /** One note of the Session holding `text`, as a title edit leaves one; returns how it reads after `literals` are hidden. */
  const copyAfter = (sessionId: string, text: string, literals: string[]): string => {
    const db = new DatabaseSync(dbPath);
    db.prepare(
      "INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at) VALUES (?, ?, 'note', 'n', ?, ?)",
    ).run(
      `e-${Math.random()}`,
      sessionId,
      JSON.stringify({ field: "title", previous: text }),
      "2030-01-01T00:00:00.000Z",
    );
    hideSessionCopies(
      db,
      sessionId,
      literals.map((literal) => ({ field: "title" as const, literal })),
    );
    const row = db
      .prepare("SELECT details_json FROM work_events WHERE session_id = ? ORDER BY rowid DESC LIMIT 1")
      .get(sessionId) as Any;
    db.close();
    return (JSON.parse(row.details_json) as Any).previous;
  };
  return { dbPath, store, complete, copyAfter, root };
}

describe("a copy is an occurrence of the hidden block's text, tags included", () => {
  it("is hidden wherever it lies: inside another block, twice in one text, beside a block that was not selected", () => {
    const w = world();
    const s = w.complete("a", {});
    const inner = "<private>x</private>";
    expect(w.copyAfter(s.id, `a <private>outer ${inner} tail</private> b`, [inner])).toBe(
      `a <private>outer ${MARK} tail</private> b`,
    );
    expect(w.copyAfter(s.id, `${inner} and ${inner}`, [inner])).toBe(`${MARK} and ${MARK}`);
    expect(w.copyAfter(s.id, `${inner} and <private>y</private>`, [inner])).toBe(`${MARK} and <private>y</private>`);
    // The longer block is taken whole where both were hidden.
    const outer = `<private>outer ${inner} tail</private>`;
    expect(w.copyAfter(s.id, `a ${outer} b ${inner}`, [inner, outer])).toBe(`a ${MARK} b ${MARK}`);
    w.store.close();
  });

  it("an empty block hides empty blocks and nothing else; a block is told by its letters as written", () => {
    const w = world();
    const s = w.complete("b", {});
    const empty = "<private></private>";
    expect(w.copyAfter(s.id, `a ${empty} b <private>kept</private>`, [empty])).toBe(
      `a ${MARK} b <private>kept</private>`,
    );
    // Another spelling of the tags, or other content, is another block: it was not the one selected.
    expect(w.copyAfter(s.id, "a <PRIVATE>x</PRIVATE> b <private>x </private>", ["<private>x</private>"])).toBe(
      "a <PRIVATE>x</PRIVATE> b <private>x </private>",
    );
    w.store.close();
  });

  it("is found in a JSON cell whatever the block's text needs escaped there", () => {
    const w = world();
    const s = w.complete("c", {});
    const block = '<private>quote " slash \\ line\nbreak tab\t unicode 密碼 😀</private>';
    expect(w.copyAfter(s.id, `before ${block} after`, [block])).toBe(`before ${MARK} after`);
    w.store.close();
  });
});

describe("an item is the row it was by its text as sent", () => {
  it("repeated items stay as many rows, in their order, each hidden", () => {
    const w = world();
    const s = w.complete("d", {
      workSummary: { nextSteps: ["same <private>A</private>", "same <private>A</private>"] },
    });
    const before = (w.store.listOutstandingItems({} as never) as Any).items;
    expect(before).toHaveLength(2);
    const blocks = privateBlocksOf(listTextOf(s.workSummary.nextSteps));
    const saved = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "w",
        baseVersion: s.writeRevision,
        workSummary: { nextSteps: s.workSummary.nextSteps },
        privateBlocks: blocks.map((block) => ({ field: "workSummary.nextSteps", ...block })),
      } as never,
      "web",
    ) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    const after = (w.store.listOutstandingItems({} as never) as Any).items;
    expect(after.map((i: Any) => [i.id, i.text])).toEqual(before.map((i: Any) => [i.id, `same ${MARK}`]));
    w.store.close();
  });

  it("hiding one of two blocks of an item keeps the row, with the other block still text", () => {
    const w = world();
    const s = w.complete("e", { workSummary: { nextSteps: ["do <private>A</private> then <private>B</private>"] } });
    const [item] = (w.store.listOutstandingItems({} as never) as Any).items;
    const [first] = privateBlocksOf(s.workSummary.nextSteps[0]);
    w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "w",
        baseVersion: s.writeRevision,
        workSummary: { nextSteps: s.workSummary.nextSteps },
        privateBlocks: [{ field: "workSummary.nextSteps", ...first }],
      } as never,
      "web",
    );
    const after = (w.store.listOutstandingItems({} as never) as Any).items;
    expect(after.map((i: Any) => [i.id, i.text])).toEqual([[item.id, `do ${MARK} then <private>B</private>`]]);
    w.store.close();
  });

  it("an item reworded and hidden in one save is a reworded item: its row, the new words, the block hidden", () => {
    const w = world();
    const s = w.complete("f", {
      workSummary: { nextSteps: ["deploy the service to <private>HOST</private> tonight"] },
    });
    const [item] = (w.store.listOutstandingItems({} as never) as Any).items;
    const sent = ["deploy the service to <private>HOST</private> tomorrow"];
    const [block] = privateBlocksOf(sent[0]!);
    w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "w",
        baseVersion: s.writeRevision,
        workSummary: { nextSteps: sent },
        privateBlocks: [{ field: "workSummary.nextSteps", ...block }],
      } as never,
      "web",
    );
    const db = new DatabaseSync(w.dbPath, { readOnly: true });
    const rows = db.prepare("SELECT id, text, status FROM outstanding_items").all() as Any[];
    db.close();
    expect(rows).toEqual([{ id: item.id, text: `deploy the service to ${MARK} tomorrow`, status: "pending" }]);
    w.store.close();
  });
});

describe("a block that runs across items of a list is the stretch of the list's text, line breaks and all", () => {
  it("leaves none of it in the history of the list or in the items made from it, and the items stay the rows they were", () => {
    const w = world();
    const s = w.complete("x", {
      workSummary: { nextSteps: ["n1 <private>CROSSN1", "CROSSNMID", "CROSSN2</private> n2"] },
      verification: {
        status: "passed",
        gaps: ["g1 <private>CROSSG1", "CROSSG2</private> g2", "<private>kept</private>"],
      },
    });
    const before = new DatabaseSync(w.dbPath, { readOnly: true });
    const ids = before
      .prepare("SELECT id FROM outstanding_items ORDER BY position")
      .all()
      .map((row: Any) => row.id);
    before.close();
    const blocks = [
      ...privateBlocksOf(listTextOf(s.workSummary.nextSteps)).map((b) => ({ field: "workSummary.nextSteps", ...b })),
      ...privateBlocksOf(listTextOf(s.verification.gaps))
        .slice(0, 1)
        .map((b) => ({ field: "verification.gaps", ...b })),
    ];
    w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "hide",
        baseVersion: s.writeRevision,
        workSummary: { nextSteps: s.workSummary.nextSteps },
        verification: s.verification,
        privateBlocks: blocks,
      } as never,
      "web",
    );
    const after = w.store.getSessionById(s.id) as Any;
    expect(after.workSummary.nextSteps).toEqual([`n1 ${MARK}`, MARK, `${MARK} n2`]);
    expect(after.verification.gaps).toEqual([`g1 ${MARK}`, `${MARK} g2`, "<private>kept</private>"]);
    w.store.close();
    const db = new DatabaseSync(w.dbPath, { readOnly: true });
    const items = db.prepare("SELECT id, text FROM outstanding_items ORDER BY position").all() as Any[];
    expect(items).toEqual([
      { id: ids[0], text: `n1 ${MARK}` },
      { id: ids[1], text: MARK },
      { id: ids[2], text: `${MARK} n2` },
    ]);
    const left: string[] = [];
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Any[]) {
      if (/^sqlite_/.test(name)) continue;
      for (const row of db.prepare(`SELECT * FROM "${name}"`).all() as Any[]) {
        for (const [column, value] of Object.entries(row)) {
          if (typeof value === "string" && /CROSS/.test(value)) left.push(`${name}.${column}`);
        }
      }
    }
    db.close();
    expect(left).toEqual([]);
  });

  it("is read in the list's own text: the parts of a block in a list, the items of other lists, one value alone", () => {
    const w = world();
    const s = w.complete("y", {});
    const block = "<private>A\nMID\nB</private>";
    const db = new DatabaseSync(w.dbPath);
    const insert = (value: unknown) =>
      db
        .prepare(
          "INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at) VALUES (?, ?, 'note', 'n', ?, ?)",
        )
        .run(`e-${Math.random()}`, s.id, JSON.stringify(value), "2030-01-01T00:00:00.000Z");
    insert({
      previous: [
        "g1 <private>A",
        "MID",
        "B</private> g2",
        "MID in the middle",
        "<private>A then more",
        "x <private>A",
        "B</private> and B</private> again",
      ],
    });
    // The whole block in one string, with the line breaks of the list, is the same stretch.
    insert({ previous: "one <private>A\nMID\nB</private> string" });
    // Words of the block alone are no copy of it.
    insert({ previous: "MID" });
    insert({ previous: "MID and more" });
    hideSessionCopies(db, s.id, [{ field: "workSummary.nextSteps", literal: block }]);
    const last = (offset: number): unknown =>
      JSON.parse(
        (
          db
            .prepare("SELECT details_json FROM work_events WHERE session_id = ? ORDER BY rowid DESC LIMIT 1 OFFSET ?")
            .get(s.id, offset) as Any
        ).details_json,
      ).previous;
    expect(last(0)).toBe("MID and more");
    expect(last(1)).toBe("MID");
    expect(last(2)).toBe(`one ${MARK} string`);
    // Items of the list that make the block, in order, are cut back to the items they cover; the rest stay as they are.
    expect(last(3)).toEqual([
      `g1 ${MARK}`,
      MARK,
      `${MARK} g2`,
      "MID in the middle",
      "<private>A then more",
      "x <private>A",
      "B</private> and B</private> again",
    ]);
    db.close();
    w.store.close();
  });
});

describe("a part of a block is no copy of it (red team, design round 1, M-1)", () => {
  it("a block written with its tags alone on their lines does not strip the tags of an unselected block", () => {
    const w = world();
    const s = w.complete("k", {
      workSummary: { nextSteps: ["<private>", "HIDEME-1", "</private>"] },
      verification: { status: "partial", summary: "v", gaps: ["<private>", "KEEPOLD-3", "</private>"] },
    });
    // The verification changes without a selection: the gaps it held go into the verification history.
    const changed = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "v2",
        baseVersion: s.writeRevision,
        verification: { status: "passed", summary: "v", gaps: [] },
      } as never,
      "web",
    ) as Any;
    expect(changed.outcome).toBe("session_edits_saved");
    const now = w.store.getSessionById(s.id) as Any;
    const blocks = privateBlocksOf(listTextOf(now.workSummary.nextSteps)).map((block) => ({
      field: "workSummary.nextSteps",
      ...block,
    }));
    expect(blocks).toHaveLength(1);
    const saved = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "hide",
        baseVersion: now.writeRevision,
        workSummary: { nextSteps: now.workSummary.nextSteps },
        privateBlocks: blocks,
      } as never,
      "web",
    ) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    const db = new DatabaseSync(w.dbPath, { readOnly: true });
    const history = (
      db.prepare("SELECT previous_json FROM session_verification_updates WHERE session_id = ?").all(s.id) as Any[]
    )
      .map((row) => JSON.parse(row.previous_json ?? "null")?.gaps)
      .filter(Boolean);
    const hidden = (db.prepare("SELECT text FROM outstanding_items").all() as Any[]).map((row) => row.text);
    db.close();
    // Measured, not assumed: the block that was selected is gone, so the save did hide something.
    expect(hidden).toEqual([MARK, MARK, MARK]);
    expect(JSON.stringify(history)).not.toContain("HIDEME-1");
    expect(history).toContainEqual(["<private>", "KEEPOLD-3", "</private>"]);
    w.store.close();
  });

  it("an item of the block equal to a structural value of a JSON cell does not rewrite that value", () => {
    const w = world();
    const s = w.complete("k", {
      workSummary: { nextSteps: ["a <private>secret starts", "title", "secret ends</private> b"] },
    });
    const renamed = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "t2",
        baseVersion: s.writeRevision,
        title: "T2",
      } as never,
      "web",
    ) as Any;
    expect(renamed.outcome).toBe("session_edits_saved");
    const now = w.store.getSessionById(s.id) as Any;
    const blocks = privateBlocksOf(listTextOf(now.workSummary.nextSteps)).map((block) => ({
      field: "workSummary.nextSteps",
      ...block,
    }));
    const saved = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "hide",
        baseVersion: now.writeRevision,
        workSummary: { nextSteps: now.workSummary.nextSteps },
        privateBlocks: blocks,
      } as never,
      "web",
    ) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    const db = new DatabaseSync(w.dbPath, { readOnly: true });
    const notes = (
      db
        .prepare("SELECT details_json FROM work_events WHERE session_id = ? AND details_json LIKE '%previous%'")
        .all(s.id) as Any[]
    ).map((row) => JSON.parse(row.details_json));
    db.close();
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.map((note) => note.field)).toEqual(notes.map(() => "title"));
    w.store.close();
  });
});

describe("the rows of a list table are one list (the items of a block across them)", () => {
  it("an old row of a list that held a block across items is cut back to its part, and the rows of a live list stay", () => {
    const w = world();
    const s = w.complete("r", { workSummary: { nextSteps: ["live step"] } });
    const db = new DatabaseSync(w.dbPath);
    const at = "2030-01-01T00:00:00.000Z";
    const project = (db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(s.id) as Any).project_id;
    // Rows a list left behind, closed: its items in the order they had, the block across three of them.
    ["x <private>PART-A", "PART-MID", "PART-B</private> y", "PART-MID"].forEach((text, position) =>
      db
        .prepare(
          "INSERT INTO outstanding_items (id, source_session_id, project_id, position, text, status, created_at, updated_at, retired_at) VALUES (?, ?, ?, ?, ?, 'not_needed', ?, ?, ?)",
        )
        .run(`old-${position}`, s.id, project, 10 + position, text, at, at, at),
    );
    const parts = ["<private>PART-A", "PART-MID", "PART-B</private>"];
    hideSessionCopies(db, s.id, [{ field: "workSummary.nextSteps", literal: parts.join("\n"), parts }]);
    const rows = db
      .prepare("SELECT id, text FROM outstanding_items WHERE id LIKE 'old-%' ORDER BY position")
      .all() as Any[];
    // Each row is judged alone: history rows lie among a list in no order, so a row equal to a middle part is one.
    expect(rows.map((row) => row.text)).toEqual([`x ${MARK}`, MARK, `${MARK} y`, MARK]);
    expect((db.prepare("SELECT text FROM outstanding_items WHERE id NOT LIKE 'old-%'").get() as Any).text).toBe(
      "live step",
    );
    db.close();
    w.store.close();
  });
});

describe("two items of the same words keep their rows by position (red team, design round 1, M-2)", () => {
  it("hiding the block of the first of two equal decisions leaves the verdict on the second", () => {
    const w = world();
    const text = "dup <private>KDUP</private>";
    const s = w.complete("k", {
      workSummary: {
        decisions: [
          { text, origin: "agent_autonomous" },
          { text, origin: "agent_autonomous" },
        ],
      },
    });
    const rows = () => {
      const db = new DatabaseSync(w.dbPath, { readOnly: true });
      const found = db
        .prepare("SELECT id, position, text, review_status, retired_at FROM session_decisions ORDER BY position")
        .all() as Any[];
      db.close();
      return found;
    };
    const before = rows();
    expect(before).toHaveLength(2);
    const reviewed = w.store.reviewSessionDecision({
      decisionId: before[1]!.id,
      projectRoot: w.root,
      reviewStatus: "rejected",
      reason: "no",
    } as never) as Any;
    expect(reviewed.outcome).toBe("session_decision_reviewed");
    const now = w.store.getSessionById(s.id) as Any;
    const [first] = privateBlocksOf(listTextOf(now.workSummary.decisions));
    const saved = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "h",
        baseVersion: now.writeRevision,
        workSummary: {
          decisions: now.workSummary.decisions.map((entry: string) => ({ text: entry, origin: "agent_autonomous" })),
        },
        privateBlocks: [{ field: "workSummary.decisions", ...first }],
      } as never,
      "web",
    ) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    expect(rows().map((row) => [row.id, row.position, row.text, row.review_status, row.retired_at])).toEqual([
      [before[0]!.id, 0, `dup ${MARK}`, "pending", null],
      [before[1]!.id, 1, text, "rejected", null],
    ]);
    w.store.close();
  });

  it("hiding the block of the second of two equal items leaves the first one's status", () => {
    const w = world();
    const text = "dup <private>NDUP</private>";
    const s = w.complete("k", { workSummary: { nextSteps: [text, text] } });
    const read = () => {
      const db = new DatabaseSync(w.dbPath, { readOnly: true });
      const found = db
        .prepare("SELECT id, position, text, status FROM outstanding_items ORDER BY position")
        .all() as Any[];
      db.close();
      return found;
    };
    const before = read();
    w.store.updateOutstandingItemStatus(before[0]!.id, "completed", "web");
    const now = w.store.getSessionById(s.id) as Any;
    const blocks = privateBlocksOf(listTextOf(now.workSummary.nextSteps));
    w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "h",
        baseVersion: now.writeRevision,
        workSummary: { nextSteps: now.workSummary.nextSteps },
        privateBlocks: [{ field: "workSummary.nextSteps", ...blocks[1]! }],
      } as never,
      "web",
    );
    expect(read().map((row) => [row.id, row.status, row.text])).toEqual([
      [before[0]!.id, "completed", text],
      [before[1]!.id, "pending", `dup ${MARK}`],
    ]);
    w.store.close();
  });
});

describe("the two formulas, alone", () => {
  it("blockStretches is the union of all occurrences, whichever order the literals come in", () => {
    const inner = "<private>x</private>";
    const outer = `<private>o ${inner} o</private>`;
    const text = `a ${outer} b ${inner} c ${inner}${inner}`;
    const expected = [
      [2, 2 + outer.length],
      [2 + outer.length + 3, 2 + outer.length + 3 + inner.length],
      [text.indexOf(`${inner}${inner}`), text.indexOf(`${inner}${inner}`) + inner.length],
      [text.indexOf(`${inner}${inner}`) + inner.length, text.indexOf(`${inner}${inner}`) + 2 * inner.length],
    ];
    expect(blockStretches(text, [inner, outer])).toEqual(expected);
    expect(blockStretches(text, [outer, inner])).toEqual(expected);
    expect(blockStretches(text, ["<private>absent</private>"])).toEqual([]);
    // Two that cross are one stretch; two that only touch stay two.
    expect(blockStretches("abcdef", ["abcd", "cdef"])).toEqual([[0, 6]]);
    expect(blockStretches("abcdef", ["def", "abc"])).toEqual([
      [0, 3],
      [3, 6],
    ]);
  });

  it("pairSameWords pairs the k-th text with the k-th row by position, and a verdict only chooses which rows stay", () => {
    const row = (id: string, position: number, text: string, verdict = 0) => ({ id, position, text, verdict });
    const rows = [row("a", 0, "x"), row("b", 1, "x", 1), row("c", 2, "y")];
    expect(pairSameWords(["x", "x", "y", "z"], rows).map((r) => r?.id)).toEqual(["a", "b", "c", undefined]);
    // The list is shorter than the rows: the one with a verdict stays, whichever place it had.
    const byVerdict = (left: { verdict: number }, right: { verdict: number }) => right.verdict - left.verdict;
    expect(pairSameWords(["x"], rows, byVerdict).map((r) => r?.id)).toEqual(["b"]);
    // Two kept: they take the two places in the order of their positions.
    expect(
      pairSameWords(["x", "x"], [row("p", 5, "x"), row("q", 2, "x"), row("r", 9, "x", 1)], byVerdict).map((r) => r?.id),
    ).toEqual(["q", "r"]);
    // Equal texts, no rank: the first rows by position.
    expect(pairSameWords(["x"], [row("p", 5, "x"), row("q", 2, "x")]).map((r) => r?.id)).toEqual(["q"]);
  });
});

describe("a hidden block is read as the field it came from is stored", () => {
  const CREDENTIAL = ["Qz8", "kTm2", "Lp9xWv4"].join("");
  const literalOf = (field: "title" | "workSummary.nextSteps", text: string) =>
    hiddenBlocks(
      field,
      [text],
      privateBlocksOf(text).map((block) => [block.start, block.end] as const),
    ).map((hidden) => hidden.literal);
  const BLOCK = "<private>tango words</private>";

  it("moves the edges by what every marker before them saved", () => {
    const lead = `?access_token=${CREDENTIAL} then ?access_token=${CREDENTIAL} and `;
    expect(literalOf("title", `${lead}${BLOCK}`)).toEqual([BLOCK]);
  });

  it("leaves a marker that ends where the block starts outside the block", () => {
    expect(literalOf("title", `https://h.example/p?access_token=${CREDENTIAL}${BLOCK}`)).toEqual([BLOCK]);
  });

  it("reads a title as one text of its own", () => {
    expect(literalOf("title", `password: "${CREDENTIAL}${BLOCK}`)).toEqual([BLOCK]);
  });

  it("reads a list as the document it is stored in", () => {
    const text = `password: "${CREDENTIAL}\n<private>"q" tango</private>`;
    expect(literalOf("workSummary.nextSteps", text)).toEqual([`[REDACTED:environment_secret]"q" tango</private>`]);
  });
});
