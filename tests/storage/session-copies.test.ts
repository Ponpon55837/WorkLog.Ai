// #675 B round 2 (advice-675-copies): hiding a block later hides every copy of it the Session's cells hold, and an
// item or a decision the block was in stays the row it was.
//   I1  ∀ hidden block b of Session s, ∀ (r, f) ∈ C(s) \ live(s): text(b) ∉ r.f       (hideSessionCopies)
//   I2  hiding changes a derived row's text and nothing else of it: same id, same status
// The first two cases are the red team's reproductions (rt-675-impl M-1, M-2) with their prints turned into
// assertions; the scan reads every column of every table, not the masked list, so it cannot agree with a list by
// construction. Synthetic data only.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { listTextOf, privateBlocksOf } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

type Any = Record<string, any>;
const S = (f: string) => `RTSECRET${f}xyz`;
const P = (f: string) => `<private>${S(f)}</private>`;
const MARK = "[REDACTED:private_block]";
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function scan(path: string, needle: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  const hits: string[] = [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>;
  for (const { name } of tables) {
    let rows: Any[];
    try {
      rows = db.prepare(`SELECT * FROM "${name}"`).all() as Any[];
    } catch {
      continue;
    }
    for (const row of rows)
      for (const [col, v] of Object.entries(row)) {
        const s = typeof v === "string" ? v : v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : "";
        if (s.includes(needle)) hits.push(`${name}.${col}`);
      }
  }
  db.close();
  return [...new Set(hits)].sort();
}

function world() {
  const dir = mkdtempSync(join(tmpdir(), "copies675-"));
  directories.push(dir);
  const root = join(dir, "project");
  mkdirSync(root);
  const dbPath = join(dir, "t.sqlite");
  const store = new WorkIntelligenceStore(dbPath);
  const project = store.addProject("P", root);
  store.updateProject(project.id, { status: "tracked" });
  const ws = (o: Any = {}) => ({ outcomes: ["o"], scope: ["s"], decisions: [], verification: [], nextSteps: [], ...o });
  /** A start record completed in place with no selection: its blocks are stored as text (D-F). */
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
    expect(done.outcome).toBe("finalized");
    return store.getSessionById(done.session.id) as Any;
  };
  return { dbPath, store, ws, complete, root };
}

const FIELDS = ["TITLE", "SUMMARY", "OUT", "DEC", "NEXT", "VER", "GAP"];

describe("hiding a block later (#675 M-1): no cell of the Session keeps a copy", () => {
  it("a Web save that selects every block leaves the text nowhere in the database, the reads or the export", () => {
    const w = world();
    const s = w.complete("k1", {
      title: `T ${P("TITLE")}`,
      summary: `Sum ${P("SUMMARY")}.`,
      workSummary: { outcomes: [`out ${P("OUT")}`], decisions: [`dec ${P("DEC")}`], nextSteps: [`next ${P("NEXT")}`] },
      verification: { status: "passed", summary: `ver ${P("VER")}`, gaps: [`gap ${P("GAP")}`] },
    });
    const texts: Record<string, string> = {
      title: s.title,
      summary: s.summary,
      "workSummary.outcomes": listTextOf(s.workSummary.outcomes),
      "workSummary.decisions": listTextOf(s.workSummary.decisions),
      "workSummary.nextSteps": listTextOf(s.workSummary.nextSteps),
      "verification.summary": s.verification.summary,
      "verification.gaps": listTextOf(s.verification.gaps),
    };
    const blocks = Object.entries(texts).flatMap(([field, text]) =>
      privateBlocksOf(text).map((b) => ({ field, ...b })),
    );
    expect(blocks).toHaveLength(7);
    // Measured, not assumed: every secret is in the database before the save.
    for (const f of FIELDS) expect(scan(w.dbPath, S(f)), `before ${f}`).not.toEqual([]);
    const itemsBefore = (w.store.listOutstandingItems({} as never) as Any).items;
    const saved = w.store.saveSessionEdits({
      sessionId: s.id,
      idempotencyKey: "w1",
      baseVersion: s.writeRevision,
      title: s.title,
      summary: s.summary,
      workSummary: {
        outcomes: s.workSummary.outcomes,
        decisions: s.workSummary.decisions,
        nextSteps: s.workSummary.nextSteps,
      },
      verification: s.verification,
      privateBlocks: blocks,
    } as never) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    // I1, read off every column of every table.
    expect(Object.fromEntries(FIELDS.map((f) => [f, scan(w.dbPath, S(f))]))).toEqual(
      Object.fromEntries(FIELDS.map((f) => [f, []])),
    );
    const read = JSON.stringify([
      w.store.exportProjectData({ type: "all" }),
      w.store.getSessionDetail(s.id),
      w.store.listOutstandingItems({} as never),
      w.store.listOutstandingItems({ status: "not_needed" } as never),
    ]);
    expect(FIELDS.filter((f) => read.includes(S(f)))).toEqual([]);
    // I2: the item is the one it was, and no other was made.
    const itemsAfter = (w.store.listOutstandingItems({} as never) as Any).items;
    expect(itemsAfter.map((i: Any) => [i.id, i.status, i.text])).toEqual([
      [itemsBefore[0].id, "pending", `next ${MARK}`],
    ]);
    expect((w.store.listOutstandingItems({ status: "not_needed" } as never) as Any).items).toEqual([]);
    w.store.close();
  });

  it("a block left unselected stays as text in the field and in its copies; only the selected one is hidden", () => {
    const w = world();
    const s = w.complete("k2", { title: `T ${P("TITLE")} and ${P("KEEP")}` });
    w.store.updateSessionTitle({ sessionId: s.id, title: `T2 ${P("TITLE")} and ${P("KEEP")}` } as never);
    const now = w.store.getSessionById(s.id) as Any;
    const [first] = privateBlocksOf(now.title);
    const saved = w.store.saveSessionEdits({
      sessionId: s.id,
      idempotencyKey: "w2",
      baseVersion: now.writeRevision,
      title: now.title,
      privateBlocks: [{ field: "title", ...first }],
    } as never) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    expect(scan(w.dbPath, S("TITLE"))).toEqual([]);
    // The title notes keep the earlier titles: the unselected block is still there, as text (A is the selection).
    expect(scan(w.dbPath, S("KEEP"))).toEqual(["sessions.title", "work_events.details_json"].sort());
    w.store.close();
  });

  it("the same block text in a field the save did not select it in is that field's own text and stays", () => {
    const w = world();
    const s = w.complete("k3", { title: `T ${P("SAME")}`, workSummary: { nextSteps: [`step ${P("SAME")}`] } });
    const [block] = privateBlocksOf(s.title);
    const saved = w.store.saveSessionEdits({
      sessionId: s.id,
      idempotencyKey: "w3",
      baseVersion: s.writeRevision,
      title: s.title,
      privateBlocks: [{ field: "title", ...block }],
    } as never) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    const after = w.store.getSessionById(s.id) as Any;
    expect(after.title).toBe(`T ${MARK}`);
    expect(after.workSummary.nextSteps).toEqual([`step ${P("SAME")}`]);
    // The item is the list's entry, so it reads as the list does: a projection never differs from its field.
    const items = (w.store.listOutstandingItems({} as never) as Any).items;
    expect(items.map((i: Any) => i.text)).toEqual(after.workSummary.nextSteps);
    w.store.close();
  });
});

describe("hiding is not rewording (#675 M-2): a derived row keeps its id and its status", () => {
  it("a completed outstanding item stays completed when a block of its nextStep is hidden", () => {
    const w = world();
    const s = w.complete("k", { workSummary: { nextSteps: ["deploy <private>RTX</private>"] } });
    const [item] = (w.store.listOutstandingItems({ status: "pending" } as never) as Any).items;
    expect(w.store.updateOutstandingItemStatus(item.id, "completed").outcome).toBe("outstanding_item_updated");
    const now = w.store.getSessionById(s.id) as Any;
    const [b] = privateBlocksOf(now.workSummary.nextSteps[0]);
    const saved = w.store.saveSessionEdits({
      sessionId: s.id,
      idempotencyKey: "w",
      baseVersion: now.writeRevision,
      workSummary: { nextSteps: now.workSummary.nextSteps },
      privateBlocks: [{ field: "workSummary.nextSteps", ...b }],
    } as never) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    const list = (status: string) =>
      (w.store.listOutstandingItems({ status } as never) as Any).items.map((i: Any) => [i.id, i.text]);
    expect(list("pending")).toEqual([]);
    expect(list("not_needed")).toEqual([]);
    expect(list("completed")).toEqual([[item.id, `deploy ${MARK}`]]);
    w.store.close();
  });

  it("two items that read the same once hidden stay the two rows they were, each with its own status", () => {
    const w = world();
    const s = w.complete("kk", {
      workSummary: { nextSteps: ["x <private>A</private>", "x <private>B</private>", `x ${MARK}`] },
    });
    const before = (w.store.listOutstandingItems({ status: "pending" } as never) as Any).items;
    expect(before.map((i: Any) => i.text)).toEqual(["x <private>A</private>", "x <private>B</private>", `x ${MARK}`]);
    w.store.updateOutstandingItemStatus(before[1].id, "completed");
    const now = w.store.getSessionById(s.id) as Any;
    const blocks = privateBlocksOf(listTextOf(now.workSummary.nextSteps));
    expect(blocks).toHaveLength(2);
    const saved = w.store.saveSessionEdits({
      sessionId: s.id,
      idempotencyKey: "ww",
      baseVersion: now.writeRevision,
      // The order changes in the same save: an item is told by its text as sent, not by its place.
      workSummary: { nextSteps: [now.workSummary.nextSteps[1], now.workSummary.nextSteps[0], `x ${MARK}`] },
      privateBlocks: privateBlocksOf(listTextOf([now.workSummary.nextSteps[1], now.workSummary.nextSteps[0]])).map(
        (block) => ({ field: "workSummary.nextSteps", ...block }),
      ),
    } as never) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    const db = new DatabaseSync(w.dbPath, { readOnly: true });
    const rows = db
      .prepare("SELECT id, position, text, status FROM outstanding_items ORDER BY position")
      .all() as Any[];
    db.close();
    expect(rows.map((r) => [r.id, r.position, r.text, r.status])).toEqual([
      [before[1].id, 0, `x ${MARK}`, "completed"],
      [before[0].id, 1, `x ${MARK}`, "pending"],
      [before[2].id, 2, `x ${MARK}`, "pending"],
    ]);
    w.store.close();
  });

  it("a decision with a verdict keeps its row and its verdict when a block of it is hidden", () => {
    const w = world();
    const s = w.complete("kd", {
      workSummary: { decisions: [{ text: "use <private>RTD</private>", origin: "agent_autonomous" }] },
    });
    const [decision] = (w.store.listSessionDecisions({ status: "all" } as never) as Any).items;
    expect(decision.text).toBe("use <private>RTD</private>");
    const reviewed = w.store.reviewSessionDecision({
      decisionId: decision.id,
      projectRoot: w.root,
      reviewStatus: "confirmed",
    }) as Any;
    expect(reviewed.outcome).toBe("session_decision_reviewed");
    const now = w.store.getSessionById(s.id) as Any;
    const [b] = privateBlocksOf(listTextOf(now.workSummary.decisions));
    const saved = w.store.saveSessionEdits({
      sessionId: s.id,
      idempotencyKey: "wd",
      baseVersion: now.writeRevision,
      workSummary: { decisions: [{ text: now.workSummary.decisions[0], origin: "agent_autonomous" }] },
      privateBlocks: [{ field: "workSummary.decisions", ...b }],
    } as never) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    const db = new DatabaseSync(w.dbPath, { readOnly: true });
    const rows = db.prepare("SELECT id, text, review_status, retired_at FROM session_decisions").all() as Any[];
    db.close();
    expect(rows).toEqual([{ id: decision.id, text: `use ${MARK}`, review_status: "confirmed", retired_at: null }]);
    w.store.close();
  });
});
