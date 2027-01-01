// #675 B round 2 (advice-675-copies): hiding a block later hides every copy of it the Session's cells hold, and an
// item or a decision the block was in stays the row it was.
//   I1  ∀ hidden block b of Session s, ∀ (r, f) ∈ C(s) \ live(s): text(b) ∉ r.f       (hideSessionCopies)
//   I2  hiding changes a derived row's text and nothing else of it: same id, same status
// The first two cases are the red team's reproductions (rt-675-impl M-1, M-2) with their prints turned into
// assertions; the scan reads every column of every table, not the masked list, so it cannot agree with a list by
// construction. Synthetic data only.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { listTextOf, privateBlocksOf } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { everyProject } from "../helpers/every-project.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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
  const dir = makeTemporaryDirectory("copies675-");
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
    const saved = w.store.saveSessionEdits(
      {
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
      } as never,
      "web",
    ) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    // I1, read off every column of every table.
    expect(Object.fromEntries(FIELDS.map((f) => [f, scan(w.dbPath, S(f))]))).toEqual(
      Object.fromEntries(FIELDS.map((f) => [f, []])),
    );
    const read = JSON.stringify([
      w.store.exportProjectData(everyProject(w.store)),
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
    const saved = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "w2",
        baseVersion: now.writeRevision,
        title: now.title,
        privateBlocks: [{ field: "title", ...first }],
      } as never,
      "web",
    ) as Any;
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
    const saved = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "w3",
        baseVersion: s.writeRevision,
        title: s.title,
        privateBlocks: [{ field: "title", ...block }],
      } as never,
      "web",
    ) as Any;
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
    expect(w.store.updateOutstandingItemStatus(item.id, "completed", "web").outcome).toBe("outstanding_item_updated");
    const now = w.store.getSessionById(s.id) as Any;
    const [b] = privateBlocksOf(now.workSummary.nextSteps[0]);
    const saved = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "w",
        baseVersion: now.writeRevision,
        workSummary: { nextSteps: now.workSummary.nextSteps },
        privateBlocks: [{ field: "workSummary.nextSteps", ...b }],
      } as never,
      "web",
    ) as Any;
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
    w.store.updateOutstandingItemStatus(before[1].id, "completed", "web");
    const now = w.store.getSessionById(s.id) as Any;
    const blocks = privateBlocksOf(listTextOf(now.workSummary.nextSteps));
    expect(blocks).toHaveLength(2);
    const saved = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "ww",
        baseVersion: now.writeRevision,
        // The order changes in the same save: an item is told by its text as sent, not by its place.
        workSummary: { nextSteps: [now.workSummary.nextSteps[1], now.workSummary.nextSteps[0], `x ${MARK}`] },
        privateBlocks: privateBlocksOf(listTextOf([now.workSummary.nextSteps[1], now.workSummary.nextSteps[0]])).map(
          (block) => ({ field: "workSummary.nextSteps", ...block }),
        ),
      } as never,
      "web",
    ) as Any;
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
    const saved = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "wd",
        baseVersion: now.writeRevision,
        workSummary: { decisions: [{ text: now.workSummary.decisions[0], origin: "agent_autonomous" }] },
        privateBlocks: [{ field: "workSummary.decisions", ...b }],
      } as never,
      "web",
    ) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    const db = new DatabaseSync(w.dbPath, { readOnly: true });
    const rows = db.prepare("SELECT id, text, review_status, retired_at FROM session_decisions").all() as Any[];
    db.close();
    expect(rows).toEqual([{ id: decision.id, text: `use ${MARK}`, review_status: "confirmed", retired_at: null }]);
    w.store.close();
  });
});

// #675 B round 3 (rt-675-impl-r2 M-1): a row that is the Session's own list is not a copy. P(s, t) is the image of
// `pairSameWords` of the field's items into the rows of t (the same pairing a write uses), C′ = C \ P. A table that
// also keeps history (a closed item, a retired decision) used to lose its exemption as a whole.
describe("the rows that are the Session's own list are not copies (#675 M-1, round 3)", () => {
  const rows = (path: string, sql: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    const found = db.prepare(sql).all() as Any[];
    db.close();
    return found;
  };
  const items = (w: ReturnType<typeof world>) =>
    rows(w.dbPath, "SELECT id, position, text, status FROM outstanding_items ORDER BY position, id");
  const decisions = (w: ReturnType<typeof world>) =>
    rows(w.dbPath, "SELECT id, position, text, review_status, retired_at FROM session_decisions ORDER BY position, id");
  /** What the user does in the Web editor: hides the block of the summary alone. */
  const hideSummaryBlock = (w: ReturnType<typeof world>, sessionId: string) => {
    const s = w.store.getSessionById(sessionId) as Any;
    const [b] = privateBlocksOf(s.summary);
    const saved = w.store.saveSessionEdits(
      {
        sessionId,
        idempotencyKey: `hide-${s.writeRevision}`,
        baseVersion: s.writeRevision,
        summary: s.summary,
        privateBlocks: [{ field: "summary", ...b }],
      } as never,
      "web",
    ) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    return w.store.getSessionById(sessionId) as Any;
  };
  /** What an Agent does: reads the Session and sends the work summary back as it read it (rule b: no block, the version read). */
  const resend = (w: ReturnType<typeof world>, s: Any, key: string, mode: "replace" | "patch", sections: Any) =>
    w.store.updateSessionWorkSummary(
      {
        sessionId: s.id,
        idempotencyKey: key,
        mode,
        workSummary: sections,
        privateSelection: { baseVersion: s.writeRevision, blocks: [] },
      } as never,
      "web",
    ) as Any;

  it("A1: a completed item whose table also holds a closed row stays the one row, completed, after the field is re-sent", () => {
    const w = world();
    let s = w.complete("a1", { summary: `Sum ${P("A1")}.`, workSummary: { nextSteps: [`deploy ${P("A1")}`, "b"] } });
    // Dropping "b" leaves a not_needed row in the table: the table is no longer the field's text.
    const dropped = resend(w, s, "a1-u1", "replace", {
      ...s.workSummary,
      decisions: [],
      nextSteps: [`deploy ${P("A1")}`],
    });
    expect(dropped.outcome).toBe("work_summary_updated");
    const deploy = items(w).find((row) => row.text.startsWith("deploy"))!;
    expect(w.store.updateOutstandingItemStatus(deploy.id, "completed", "web").outcome).toBe("outstanding_item_updated");
    expect(items(w).map((row) => row.status)).toEqual(["completed", "not_needed"]);
    s = hideSummaryBlock(w, s.id);
    // The field's own item was not selected: it and the row that is it keep their text. The closed row is history, "b".
    expect(s.workSummary.nextSteps).toEqual([`deploy ${P("A1")}`]);
    expect(items(w)[0]).toMatchObject({ id: deploy.id, text: `deploy ${P("A1")}`, status: "completed" });
    const again = resend(w, s, "a1-u2", "replace", { ...s.workSummary, decisions: [] });
    expect(again.outcome).toBe("work_summary_updated");
    expect(items(w).map((row) => [row.id, row.status])).toEqual([
      [deploy.id, "completed"],
      [expect.any(String), "not_needed"],
    ]);
    expect(items(w).filter((row) => row.status === "pending")).toEqual([]);
    w.store.close();
  });

  it("A2: a confirmed decision keeps its row and its verdict when a retired row sits in the table", () => {
    const w = world();
    let s = w.complete("a2", {
      summary: `Sum ${P("A2")}.`,
      workSummary: {
        decisions: [
          { text: `use ${P("A2")}`, origin: "agent_autonomous" },
          { text: "other", origin: "agent_autonomous" },
        ],
      },
    });
    for (const d of (w.store.listSessionDecisions({ status: "all" } as never) as Any).items) {
      const reviewed = w.store.reviewSessionDecision({
        decisionId: d.id,
        projectRoot: w.root,
        reviewStatus: "confirmed",
      });
      expect((reviewed as Any).outcome).toBe("session_decision_reviewed");
    }
    s = w.store.getSessionById(s.id) as Any;
    // Dropping "other" retires it (it carries a verdict): a row the field no longer holds stays in the table.
    const dropped = resend(w, s, "a2-u1", "patch", {
      decisions: [{ text: `use ${P("A2")}`, origin: "agent_autonomous" }],
    });
    expect(dropped.outcome).toBe("work_summary_updated");
    const before = decisions(w);
    expect(before.map((row) => row.retired_at === null)).toEqual([true, false]);
    s = hideSummaryBlock(w, s.id);
    expect(decisions(w)[0]).toMatchObject({ id: before[0]!.id, text: `use ${P("A2")}`, review_status: "confirmed" });
    const again = resend(w, s, "a2-u2", "patch", {
      decisions: s.workSummary.decisions.map((text: string) => ({ text, origin: "agent_autonomous" })),
    });
    expect(again.outcome).toBe("work_summary_updated");
    const live = decisions(w).filter((row) => row.retired_at === null);
    expect(live.map((row) => [row.id, row.review_status])).toEqual([[before[0]!.id, "confirmed"]]);
    w.store.close();
  });

  // #675 round 4 (rt-675-impl-r3 M-1): a closed row of the same words stands beside the open one. The one that left the
  // list is behind it (#718), and the sync must keep the listed one for the item (`rankListed`).
  const closedBeforeOpen = (w: ReturnType<typeof world>, key: string, text: string, summary: string) => {
    const s = w.complete(key, { summary, workSummary: { nextSteps: [text, "zeta", text] } });
    // The list drops one of the words and moves the other to index 3: the first row is kept and moves to position 3,
    // the third closes and leaves for a place behind the list.
    const moved = resend(w, s, `${key}-u1`, "replace", {
      ...s.workSummary,
      decisions: [],
      nextSteps: ["y0", "y1", "y2", text],
    });
    expect(moved.outcome).toBe("work_summary_updated");
    const found = items(w).filter((row) => row.text === text);
    expect(found.map((row) => [row.position, row.status])).toEqual([
      [3, "pending"],
      [5, "not_needed"],
    ]);
    return { s, open: found[0]!, closed: found[1]! };
  };

  it("ATK-1b: a list re-sent as it was read leaves the pending item pending, on the same row", () => {
    const w = world();
    const { s, open, closed } = closedBeforeOpen(w, "ob", "X", "Sum.");
    const read = w.store.getSessionById(s.id) as Any;
    expect(read.workSummary.nextSteps).toEqual(["y0", "y1", "y2", "X"]);
    const again = resend(w, read, "ob-u2", "replace", { ...read.workSummary, decisions: [] });
    expect(again.outcome).toBe("work_summary_updated");
    const rows3 = items(w).filter((row) => row.text === "X");
    expect(rows3.map((row) => [row.id, row.status])).toEqual([
      [open.id, "pending"],
      [closed.id, "not_needed"],
    ]);
    w.store.close();
  });

  it("ATK-1: the row of the field's item keeps its text, the closed row of the same words is a copy, and a re-send keeps the item pending", () => {
    const w = world();
    const X = `rotate ${P("OF")}`;
    const { s, open, closed } = closedBeforeOpen(w, "oa", X, `Sum ${P("OF")}.`);
    const hidden = hideSummaryBlock(w, s.id);
    const after = items(w);
    expect(after.find((row) => row.id === open.id)!.text).toBe(X);
    expect(after.find((row) => row.id === closed.id)!.text).toBe(`rotate ${MARK}`);
    const again = resend(w, hidden, "oa-u2", "replace", { ...hidden.workSummary, decisions: [] });
    expect(again.outcome).toBe("work_summary_updated");
    expect(
      items(w)
        .filter((row) => row.text.startsWith("rotate"))
        .map((row) => [row.id, row.status]),
    ).toEqual([
      [open.id, "pending"],
      [closed.id, "not_needed"],
    ]);
    w.store.close();
  });

  it("a retired decision of the same words as a live one is a copy, and the live one keeps the field's text", () => {
    const w = world();
    const X = `use ${P("RD")}`;
    let s = w.complete("rd", {
      summary: `Sum ${P("RD")}.`,
      workSummary: {
        decisions: [
          { text: X, origin: "agent_autonomous" },
          { text: X, origin: "agent_autonomous" },
        ],
      },
    });
    for (const d of (w.store.listSessionDecisions({ status: "all" } as never) as Any).items) {
      const reviewed = w.store.reviewSessionDecision({
        decisionId: d.id,
        projectRoot: w.root,
        reviewStatus: "confirmed",
      });
      expect((reviewed as Any).outcome).toBe("session_decision_reviewed");
    }
    s = w.store.getSessionById(s.id) as Any;
    // One of the two retires (both carry a verdict); the retired row is placed after every live position.
    let step = resend(w, s, "rd-u1", "patch", { decisions: [{ text: X, origin: "agent_autonomous" }] });
    expect(step.outcome).toBe("work_summary_updated");
    s = w.store.getSessionById(s.id) as Any;
    step = resend(w, s, "rd-u2", "patch", {
      decisions: ["z0", "z1", X].map((text) => ({ text, origin: "agent_autonomous" })),
    });
    expect(step.outcome).toBe("work_summary_updated");
    const before = decisions(w).filter((row) => row.text === X);
    expect(before.map((row) => row.retired_at === null)).toEqual([true, false]);
    hideSummaryBlock(w, s.id);
    const after = decisions(w).filter((row) => row.id === before[0]!.id || row.id === before[1]!.id);
    expect(after.map((row) => [row.id, row.text])).toEqual([
      [before[0]!.id, X],
      [before[1]!.id, `use ${MARK}`],
    ]);
    w.store.close();
  });

  it("a decision the field holds keeps its text, and a copy in its review_reason is hidden", () => {
    const w = world();
    let s = w.complete("rr", {
      summary: `Sum ${P("RR")}.`,
      workSummary: { decisions: [{ text: `use ${P("RR")}`, origin: "agent_autonomous" }] },
    });
    // An Agent review writes its reason to the row; it is the reviewer's words, not the field's text.
    const db = new DatabaseSync(w.dbPath);
    db.prepare("UPDATE session_decisions SET review_reason = ?").run(`because ${P("RR")}`);
    db.close();
    s = hideSummaryBlock(w, s.id);
    const found = rows(w.dbPath, "SELECT text, review_reason FROM session_decisions");
    expect(found).toEqual([{ text: `use ${P("RR")}`, review_reason: `because ${MARK}` }]);
    expect(s.workSummary.decisions).toEqual([`use ${P("RR")}`]);
    w.store.close();
  });

  // #718 (after #675 round 5): a row its list holds now is that field's own text, whatever its status; a row behind the
  // list is a copy even when its words are the field's. Rows are rewritten in place, so their identity is unchanged.
  it("A2: of a completed row and a pending row of the same words, the listed one keeps the field's text", () => {
    const w = world();
    const X = `rotate ${P("CP")}`;
    const s = w.complete("cp", { summary: `Sum ${P("CP")}.`, workSummary: { nextSteps: [X, "zeta", X] } });
    const [first, , third] = items(w);
    expect(w.store.updateOutstandingItemStatus(third!.id, "completed", "web").outcome).toBe("outstanding_item_updated");
    const moved = resend(w, s, "cp-u1", "replace", {
      ...s.workSummary,
      decisions: [],
      nextSteps: ["y0", "y1", "y2", X],
    });
    expect(moved.outcome).toBe("work_summary_updated");
    expect(
      items(w)
        .filter((row) => row.text === X)
        .map((row) => [row.id, row.position, row.status]),
    ).toEqual([
      [first!.id, 3, "pending"],
      [third!.id, 5, "completed"],
    ]);
    hideSummaryBlock(w, s.id);
    expect(
      items(w)
        .filter((row) => row.text.startsWith("rotate"))
        .map((row) => [row.id, row.text, row.status]),
    ).toEqual([
      [first!.id, X, "pending"],
      [third!.id, `rotate ${MARK}`, "completed"],
    ]);
    w.store.close();
  });

  it("B1: an item the user marked not needed in the Web, listed by the field, keeps its text; its closed twin does not", () => {
    const w = world();
    const X = `rotate ${P("WN")}`;
    const { s, open, closed } = closedBeforeOpen(w, "wn", X, `Sum ${P("WN")}.`);
    expect(w.store.updateOutstandingItemStatus(open.id, "not_needed", "web").outcome).toBe("outstanding_item_updated");
    hideSummaryBlock(w, s.id);
    expect(
      items(w)
        .filter((row) => row.text.startsWith("rotate"))
        .map((row) => [row.id, row.text, row.status]),
    ).toEqual([
      [open.id, X, "not_needed"],
      [closed.id, `rotate ${MARK}`, "not_needed"],
    ]);
    w.store.close();
  });

  it("X4: after an Agent verdict is overturned on the live one of two same-word decisions, hiding rewrites only the retired row", () => {
    const w = world();
    const X = `use ${P("X4")}`;
    let s = w.complete("x4", {
      summary: `Sum ${P("X4")}.`,
      workSummary: { decisions: [X, X].map((text) => ({ text, origin: "agent_autonomous" })) },
    });
    const [d0, d1] = decisions(w);
    const request = w.store.requestAgentReview({ projectRoot: w.root, idempotencyKey: "rv" }) as Any;
    expect(request.outcome).toBe("agent_review_request");
    const submitted = w.store.submitAgentReviewVerdicts(
      asRead(w.store, {
        requestId: request.request.id,
        idempotencyKey: "rv-s",
        complete: true,
        verdicts: [d0!, d1!].map((d) => ({
          itemKind: "decision",
          itemId: d.id,
          verdict: "confirm",
          reason: "Fictional.",
        })),
      } as never),
    ) as Any;
    expect(submitted.outcome).toBe("agent_review_verdicts_submitted");
    s = w.store.getSessionById(s.id) as Any;
    expect(resend(w, s, "x4-u1", "patch", { decisions: [{ text: X, origin: "agent_autonomous" }] }).outcome).toBe(
      "work_summary_updated",
    );
    const overturned = overturnAsListed(w.store, (w.store as Any).db, {
      projectRoot: w.root,
      itemKind: "decision",
      itemId: d0!.id,
    }) as Any;
    expect(overturned.outcome).toBe("agent_review_overturned");
    const before = decisions(w).map((row) => [row.id, row.review_status, row.retired_at === null]);
    hideSummaryBlock(w, s.id);
    expect(decisions(w).map((row) => [row.id, row.text, row.review_status, row.retired_at === null])).toEqual(
      before.map(([id, status, live]) => [id, live ? X : `use ${MARK}`, status, live]),
    );
    w.store.close();
  });

  it("two items of the same words in the field and one more of them in history: the two listed ones keep their text", () => {
    const w = world();
    const twin = `x ${P("TWIN")}`;
    let s = w.complete("tw", { summary: `Sum ${P("TWIN")}.`, workSummary: { nextSteps: [twin, twin, twin] } });
    // The field drops to two: the third row of the words closes and stays in the table as history.
    expect(resend(w, s, "tw-u1", "replace", { ...s.workSummary, decisions: [], nextSteps: [twin, twin] }).outcome).toBe(
      "work_summary_updated",
    );
    const before = items(w);
    expect(before.map((row) => row.status)).toEqual(["pending", "pending", "not_needed"]);
    s = hideSummaryBlock(w, s.id);
    const after = items(w);
    // The two rows the list holds are the field's own text; the closed one is a copy.
    expect(after.map((row) => [row.id, row.text, row.status])).toEqual([
      [before[0]!.id, twin, "pending"],
      [before[1]!.id, twin, "pending"],
      [before[2]!.id, `x ${MARK}`, "not_needed"],
    ]);
    expect(resend(w, s, "tw-u2", "replace", { ...s.workSummary, decisions: [] }).outcome).toBe("work_summary_updated");
    expect(items(w).map((row) => [row.id, row.status])).toEqual([
      [before[0]!.id, "pending"],
      [before[1]!.id, "pending"],
      [before[2]!.id, "not_needed"],
    ]);
    w.store.close();
  });

  it("a snapshot row with the words of a listed item is a copy: a snapshot is never a list's own row", () => {
    const w = world();
    const X = `rotate ${P("SN")}`;
    const s = w.complete("sn", { summary: `Sum ${P("SN")}.`, workSummary: { nextSteps: [X] } });
    const db = new DatabaseSync(w.dbPath);
    db.exec("PRAGMA foreign_keys = OFF");
    const at = "2030-01-01T00:00:00.000Z";
    db.prepare(
      `INSERT INTO outstanding_cleanup_request_items (id, request_id, project_id, item_id, source_session_id, position,
         text, item_updated_at, source_updated_at, source_fingerprint, source_completed_at)
       SELECT 'snapshot', 'request', project_id, id, source_session_id, position, text, ?, ?, 'f', ?
       FROM outstanding_items`,
    ).run(at, at, at);
    db.close();
    hideSummaryBlock(w, s.id);
    expect(items(w).map((row) => row.text)).toEqual([X]);
    expect(rows(w.dbPath, "SELECT text FROM outstanding_cleanup_request_items")).toEqual([{ text: `rotate ${MARK}` }]);
    w.store.close();
  });

  it("a copied list that holds a listed item beside another is judged as a whole list, not item by item", () => {
    const w = world();
    const X = `rotate ${P("WL")}`;
    const s = w.complete("wl", { summary: `Sum ${P("WL")}.`, workSummary: { nextSteps: [X] } });
    expect(resend(w, s, "wl-u1", "replace", { ...s.workSummary, decisions: [] }).outcome).toBe("work_summary_updated");
    // A copy of an earlier list of two items, as a stored document holds one.
    const db = new DatabaseSync(w.dbPath);
    db.prepare("UPDATE session_work_summary_updates SET work_summary_json = ? WHERE idempotency_key = 'wl-u1'").run(
      JSON.stringify({ nextSteps: [X, "old step"] }),
    );
    db.close();
    hideSummaryBlock(w, s.id);
    const copy = "SELECT work_summary_json AS copy FROM session_work_summary_updates WHERE idempotency_key = 'wl-u1'";
    expect(JSON.parse(String(rows(w.dbPath, copy)[0]!.copy))).toEqual({
      nextSteps: [`rotate ${MARK}`, "old step"],
    });
    expect(items(w).map((row) => row.text)).toEqual([X]);
    w.store.close();
  });
});

// #675 B round 3 (rt-675-impl-r2 M-2): the copies a write hides and the version it asks for are pinned at every entry
// that takes a selection, not only at the Web save.
describe("every entry that takes a selection hides the copies and asks for the version (#675 M-2, round 3)", () => {
  /** A title the block was in, changed since: the earlier title stays in the title note (work_events), a copy. */
  const withTitleCopy = (w: ReturnType<typeof world>, key: string, fields: Any = {}) => {
    const s = w.complete(key, { title: `T ${P("COPY")}`, summary: `S ${P("COPY")}.`, ...fields });
    expect(
      (w.store.updateSessionTitle({ sessionId: s.id, idempotencyKey: `${key}-t`, title: "T2" } as never) as Any)
        .outcome,
    ).toBe("title_updated");
    return w.store.getSessionById(s.id) as Any;
  };

  it("summary replace with a selection hides the copy in the title note", () => {
    const w = world();
    const s = withTitleCopy(w, "sr");
    expect(scan(w.dbPath, S("COPY")).length).toBeGreaterThan(1);
    const [b] = privateBlocksOf(s.summary);
    const done = w.store.updateSessionSummary({
      sessionId: s.id,
      idempotencyKey: "sr-s",
      mode: "replace",
      summary: s.summary,
      privateSelection: { baseVersion: s.writeRevision, blocks: [b] },
    } as never) as Any;
    expect(done.outcome).toBe("summary_updated");
    expect(scan(w.dbPath, S("COPY"))).toEqual([]);
    w.store.close();
  });

  it("workSummary replace with a selection hides the copy", () => {
    const w = world();
    const s = withTitleCopy(w, "wr", { summary: "S.", workSummary: { outcomes: [`o ${P("COPY")}`] } });
    expect(scan(w.dbPath, S("COPY")).length).toBeGreaterThan(1);
    const [b] = privateBlocksOf(listTextOf(s.workSummary.outcomes));
    const done = w.store.updateSessionWorkSummary(
      {
        sessionId: s.id,
        idempotencyKey: "wr-w",
        mode: "replace",
        workSummary: { ...s.workSummary, decisions: [] },
        privateSelection: { baseVersion: s.writeRevision, blocks: [{ field: "workSummary.outcomes", ...b }] },
      } as never,
      "web",
    ) as Any;
    expect(done.outcome).toBe("work_summary_updated");
    expect(scan(w.dbPath, S("COPY"))).toEqual([]);
    w.store.close();
  });

  it("in-place finalize with a selection hides the copies the start record left in the title note and the verification history", () => {
    const w = world();
    const start = w.store.finalizeSession({
      projectRoot: w.root,
      idempotencyKey: "fi",
      title: "Start",
      summary: "Start.",
      workSummary: w.ws(),
      verification: { status: "in_progress" },
    } as never) as Any;
    // A title over MCP takes no selection, so the block stays text; the next title change leaves it in the note.
    const first = { sessionId: start.session.id, idempotencyKey: "fi-t0", title: `Start ${P("COPY")}` };
    expect((w.store.updateSessionTitle(first as never) as Any).outcome).toBe("title_updated");
    const next = { sessionId: start.session.id, idempotencyKey: "fi-t1", title: "Start 2" };
    expect((w.store.updateSessionTitle(next as never) as Any).outcome).toBe("title_updated");
    const checked = w.store.updateSessionVerification(
      start.session.id,
      {
        status: "in_progress",
        summary: `v ${P("COPY")}`,
      } as never,
      "agent",
    ) as Any;
    expect(checked.outcome).toBe("updated");
    const before = scan(w.dbPath, S("COPY"));
    expect(before).toContain("work_events.details_json");
    expect(before).toContain("session_verification_updates.resulting_json");
    const summary = `Done ${P("COPY")}.`;
    const [b] = privateBlocksOf(summary);
    const done = w.store.finalizeSession({
      projectRoot: w.root,
      idempotencyKey: "fi",
      title: "T",
      summary,
      workSummary: w.ws(),
      verification: { status: "passed" },
      privateSelection: {
        baseVersion: (w.store.getSessionById(start.session.id) as Any).writeRevision,
        blocks: [{ field: "summary", ...b }],
      },
    } as never) as Any;
    expect(done.outcome).toBe("finalized");
    expect(scan(w.dbPath, S("COPY"))).toEqual([]);
    w.store.close();
  });

  it("workSummary replace and patch that keep a tag as text without a selection are refused with version_required", () => {
    const w = world();
    const s = w.complete("wv", {});
    const replaced = w.store.updateSessionWorkSummary(
      {
        sessionId: s.id,
        idempotencyKey: "wv-r",
        mode: "replace",
        workSummary: { ...s.workSummary, decisions: [], outcomes: [`o ${P("W")}`] },
      } as never,
      "web",
    ) as Any;
    expect(replaced).toMatchObject({ outcome: "private_selection_rejected", reason: "version_required" });
    expect(replaced).not.toHaveProperty("currentVersion");
    const patched = w.store.updateSessionWorkSummary(
      {
        sessionId: s.id,
        idempotencyKey: "wv-p",
        mode: "patch",
        workSummary: { nextSteps: [`n ${P("W")}`] },
      } as never,
      "web",
    ) as Any;
    expect(patched).toMatchObject({ outcome: "private_selection_rejected", reason: "version_required" });
    expect(patched).not.toHaveProperty("currentVersion");
    expect(scan(w.dbPath, S("W"))).toEqual([]);
    w.store.close();
  });
});

describe("a hidden block leaves no copy whatever rule covers its edges", () => {
  const CREDENTIAL = ["Qz8", "kTm2", "Lp9xWv4"].join("");

  it.each([
    ["a URL query parameter", `https://h.example/p?access_token=${CREDENTIAL}`],
    ["a key and value", `password: ${CREDENTIAL}`],
    ["plain text", "note "],
  ])("after %s", (_name, lead) => {
    const w = world();
    const text = `${lead}<private>tango words</private>`;
    const s = w.complete("edge", { title: `T ${text}`, workSummary: { nextSteps: [text] } });
    const projectId = w.store.listProjects()[0]!.id;
    w.store.createOutstandingCleanupRequest({ projectId, idempotencyKey: "cleanup" } as never);
    w.store.updateSessionTitle({ sessionId: s.id, idempotencyKey: "rename", title: "T2" } as never);
    w.store.updateSessionTitle({ sessionId: s.id, idempotencyKey: "back", title: s.title } as never);
    const db = new DatabaseSync(w.dbPath);
    db.prepare(
      "INSERT INTO session_diagrams (id, session_id, project_id, idempotency_key, title, kind, source, created_at) VALUES ('d', ?, ?, 'd', 'd', 'mermaid', ?, '2030-01-01T00:00:00.000Z')",
    ).run(s.id, projectId, `flowchart LR\n A["${text}"]`);
    db.close();
    const before = scan(w.dbPath, "tango");
    expect(before).toEqual(
      expect.arrayContaining(["outstanding_cleanup_request_items.text", "session_diagrams.source"]),
    );
    expect(before).toContain("work_events.details_json");
    const now = w.store.getSessionById(s.id) as Any;
    const blocks = [
      ["title", now.title],
      ["workSummary.nextSteps", listTextOf(now.workSummary.nextSteps)],
    ].flatMap(([field, value]) => privateBlocksOf(value!).map((block) => ({ field, ...block })));
    expect(blocks).toHaveLength(2);
    const saved = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "hide",
        baseVersion: now.writeRevision,
        title: now.title,
        workSummary: { nextSteps: now.workSummary.nextSteps },
        privateBlocks: blocks,
      } as never,
      "web",
    ) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    expect(scan(w.dbPath, "tango")).toEqual([]);
    w.store.close();
  });
});

describe("a copy inside a JSON document is found however the tags are spelled", () => {
  it("hides an upper-case block holding quotes from the earlier title", () => {
    const w = world();
    const s = w.complete("case", { title: 'T <PRIVATE>say "tango"</PRIVATE>' });
    w.store.updateSessionTitle({ sessionId: s.id, idempotencyKey: "rename", title: "T2" } as never);
    w.store.updateSessionTitle({ sessionId: s.id, idempotencyKey: "back", title: s.title } as never);
    expect(scan(w.dbPath, "tango")).toContain("work_events.details_json");
    const now = w.store.getSessionById(s.id) as Any;
    const saved = w.store.saveSessionEdits(
      {
        sessionId: s.id,
        idempotencyKey: "hide",
        baseVersion: now.writeRevision,
        title: now.title,
        privateBlocks: privateBlocksOf(now.title).map((block) => ({ field: "title", ...block })),
      } as never,
      "web",
    ) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
    expect(scan(w.dbPath, "tango")).toEqual([]);
    w.store.close();
  });
});
