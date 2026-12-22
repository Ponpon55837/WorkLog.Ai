// #718 C1: the list tables keep one item to a row, with history among the rows in no order. A block hidden across items
// is cut to them by interval intersection, and each row of the block's own section is judged alone:
//   F_a  the row ends with it        F_j  the row equals it        F_b  the row starts with it
// Synthetic data only.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { listTextOf, privateBlocksOf } from "../../packages/core/src/index.js";
import { redactUpdatedValue } from "../../packages/storage/src/secret-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

type Any = Record<string, any>;
type Table = "outstanding_items" | "session_decisions" | "outstanding_cleanup_request_items";
const MARK = "[REDACTED:private_block]";
const AT = "2030-01-01T00:00:00.000Z";
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), "copies718-parts-"));
  directories.push(dir);
  const root = join(dir, "project");
  mkdirSync(root);
  const dbPath = join(dir, "t.sqlite");
  const store = new WorkIntelligenceStore(dbPath);
  const project = store.addProject("P", root);
  store.updateProject(project.id, { status: "tracked" });
  const ws = (o: Any = {}) => ({ outcomes: ["o"], scope: ["s"], decisions: [], verification: [], nextSteps: [], ...o });
  const complete = (workSummary: Any): Any => {
    const start = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "k",
      title: "Start",
      summary: "Start.",
      workSummary: ws(),
      verification: { status: "in_progress" },
    } as never) as Any;
    const done = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "k",
      title: "T",
      summary: "Sum.",
      workSummary: ws(workSummary),
      verification: { status: "passed" },
      privateSelection: { baseVersion: start.session.writeRevision, blocks: [] },
    } as never) as Any;
    return store.getSessionById(done.session.id) as Any;
  };
  let serial = 0;
  /** Rows a list left behind, in the order given; returns the reader of their texts in that order. */
  const history = (table: Table, sessionId: string, texts: readonly string[]) => {
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA foreign_keys = OFF");
    const ids = texts.map((text) => {
      const id = `old-${(serial += 1)}`;
      const position = 100 + serial;
      if (table === "outstanding_items") {
        db.prepare(
          "INSERT INTO outstanding_items (id, source_session_id, project_id, position, text, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'not_needed', ?, ?)",
        ).run(id, sessionId, project.id, position, text, AT, AT);
      } else if (table === "session_decisions") {
        db.prepare(
          // Reviewed, so a rewrite of the list retires it and does not drop it.
          "INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status, reviewed_at, reviewed_by, retired_at) VALUES (?, ?, ?, ?, ?, 'unspecified', 'confirmed', ?, 'user', ?)",
        ).run(id, sessionId, project.id, position, text, AT, AT);
      } else {
        db.prepare(
          "INSERT INTO outstanding_cleanup_request_items (id, request_id, project_id, item_id, source_session_id, position, text, item_updated_at, source_updated_at, source_fingerprint, source_completed_at) VALUES (?, 'request', ?, ?, ?, ?, ?, ?, ?, 'f', ?)",
        ).run(id, project.id, id, sessionId, position, text, AT, AT, AT);
      }
      return id;
    });
    db.close();
    return (): string[] => {
      const reader = new DatabaseSync(dbPath, { readOnly: true });
      const read = reader.prepare(`SELECT text FROM ${table} WHERE id = ?`);
      const found = ids.map((id) => (read.get(id) as Any).text as string);
      reader.close();
      return found;
    };
  };
  /** The Web save that selects the first block of one list of the work summary, sending `items` as that list. */
  const hide = (session: Any, key: "nextSteps" | "decisions", items: readonly string[] = session.workSummary[key]) => {
    const [block] = privateBlocksOf(listTextOf(items));
    const saved = store.saveSessionEdits({
      sessionId: session.id,
      idempotencyKey: "hide",
      baseVersion: session.writeRevision,
      workSummary: { [key]: key === "decisions" ? items.map((text) => ({ text, origin: "agent_autonomous" })) : items },
      privateBlocks: [{ field: `workSummary.${key}`, ...block }],
    } as never) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
  };
  return { root, store, complete, history, hide };
}

const BLOCK = ["abc <private>AA", "MIDDLE", "BB</private> end", "test <private>single</private>"];

describe("a block across items hides its parts in the rows of its own section, one row at a time", () => {
  it.each(["outstanding_items", "outstanding_cleanup_request_items"] as const)(
    "%s: interleaved, reversed and lone rows, and nothing that only holds a part inside it",
    (table) => {
      const w = world();
      const s = w.complete({ nextSteps: BLOCK });
      const read = w.history(table, s.id, [
        "BB</private> end",
        "unrelated",
        "MIDDLE",
        "MIDDLE 2",
        "abc <private>AA",
        "<private>AA tail",
        "head BB</private>",
        "BB</private> and abc <private>AA",
      ]);
      w.hide(s, "nextSteps");
      expect(read()).toEqual([
        `${MARK} end`,
        "unrelated",
        MARK,
        "MIDDLE 2",
        `abc ${MARK}`,
        "<private>AA tail",
        "head BB</private>",
        `${MARK} and abc ${MARK}`,
      ]);
      w.store.close();
    },
  );

  it.each(["BB</private> end", "MIDDLE", "abc <private>AA"])(
    "a row kept alone, its partners in no row, is judged by itself: %s",
    (row) => {
      const w = world();
      const s = w.complete({ nextSteps: BLOCK });
      // A cleanup request can snapshot some items of a list and not the others.
      const read = w.history("outstanding_cleanup_request_items", s.id, [row]);
      w.hide(s, "nextSteps");
      expect(read()[0]).not.toBe(row);
      expect(read()[0]).toContain(MARK);
      w.store.close();
    },
  );

  it("a snapshot row the field holds now is the field's own text, in one item or across items", () => {
    const w = world();
    const items = ["abc <private>AA", "MIDDLE", "BB</private> end"];
    const s = w.complete({ nextSteps: items, scope: ["MIDDLE"] });
    const read = w.history("outstanding_cleanup_request_items", s.id, ["MIDDLE", "head <private>AA"]);
    w.hide(s, "nextSteps");
    expect(read()).toEqual(["MIDDLE", `head ${MARK}`]);
    w.store.close();
  });

  it("decisions reach the decision rows and no other table, and next steps reach no decision row", () => {
    const w = world();
    const sent = ["d <private>DA", "DMID", "DB</private> d"];
    let s = w.complete({ decisions: sent.map((text) => ({ text, origin: "agent_autonomous" })) });
    // Each live decision is reviewed, so the save keeps it for its words and no planted row takes its place.
    for (const decision of (w.store.listSessionDecisions({ status: "all" } as never) as Any).items) {
      const reviewed = w.store.reviewSessionDecision({
        decisionId: decision.id,
        projectRoot: w.root,
        reviewStatus: "confirmed",
      }) as Any;
      expect(reviewed.outcome).toBe("session_decision_reviewed");
    }
    s = w.store.getSessionById(s.id) as Any;
    const decisions = w.history("session_decisions", s.id, ["DB</private> d", "DMID", "d <private>DA"]);
    const items = w.history("outstanding_items", s.id, ["DB</private> d", "DMID", "d <private>DA"]);
    w.hide(s, "decisions");
    expect(decisions()).toEqual([`${MARK} d`, MARK, `d ${MARK}`]);
    expect(items()).toEqual(["DB</private> d", "DMID", "d <private>DA"]);
    w.store.close();
  });

  it("parts are items, not lines: the same joined text as one item has none, as three items has three", () => {
    const three = ["<private>A", "B\nC", "D</private>"];
    const one = ["<private>A\nB\nC\nD</private>"];
    expect(listTextOf(three)).toBe(listTextOf(one));
    for (const [items, expected] of [
      [one, ["B", "B\nC", "<private>A"]],
      [three, ["B", MARK, MARK]],
    ] as const) {
      const w = world();
      // Stored as sent: a Web save trims lines and keeps an item's own line breaks out, an Agent's write does not.
      const s = w.complete({ nextSteps: items });
      const read = w.history("outstanding_items", s.id, ["B", "B\nC", "<private>A"]);
      const [block] = privateBlocksOf(listTextOf(items));
      const done = w.store.updateSessionWorkSummary({
        sessionId: s.id,
        idempotencyKey: "hide",
        mode: "patch",
        workSummary: { nextSteps: items },
        privateSelection: { baseVersion: s.writeRevision, blocks: [{ field: "workSummary.nextSteps", ...block }] },
      } as never) as Any;
      expect(done.outcome).toBe("work_summary_updated");
      expect(read()).toEqual(expected);
      w.store.close();
    }
  });

  it("finds a row stored with a credential already masked when the write sends the credential again", () => {
    const w = world();
    const secret = ["Zq7", "vN2", "kLp9", "Rt4w"].join("");
    const sent = [`run <private>password=${secret} now`, `then password=${secret} too</private> done`];
    const s = w.complete({ nextSteps: sent });
    const stored = s.workSummary.nextSteps as string[];
    expect(stored.join("\n")).not.toContain(secret);
    expect(stored.join("\n")).toContain("<private>");
    const read = w.history("outstanding_items", s.id, [stored[1]!, stored[0]!]);
    w.hide(s, "nextSteps", sent);
    expect(read()).toEqual([`${MARK} done`, `run ${MARK}`]);
    w.store.close();
  });
});

describe("the text a write masks is not changed by how a selection is cut to items", () => {
  it("keeps every character, through empty items and items holding line breaks", () => {
    const items = ["a <private>x", "", "y\nz", "w</private> b <private>q", "r</private>"];
    const blocks = privateBlocksOf(listTextOf(items)).map((block) => [block.start, block.end] as const);
    const masked = redactUpdatedValue({ list: items }, undefined, new Map([["list", blocks]]));
    expect(masked.value.list).toEqual([`a ${MARK}`, "", MARK, `${MARK} b ${MARK}`, MARK]);
  });
});
