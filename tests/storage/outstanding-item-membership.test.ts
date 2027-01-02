import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { OutstandingItemStatus } from "../../packages/core/src/index.js";
import {
  listItems,
  membership,
  missingItemEventId,
  missingItemId,
  rankListed,
  type MemberRow,
} from "../../packages/storage/src/outstanding-item-membership.js";
import { addMissingListRows, LIST_MEMBERSHIP_SQL } from "../../packages/storage/src/schema-migrations.js";
import { listedWords, summaryList } from "../../packages/storage/src/summary-lists.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { mulberry32 } from "../helpers/graph-world.js";
import { listViolations } from "../helpers/list-invariant.js";
import { applyMigrationsThrough, undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Fictional data only. Fixed seeds: a failure names its seed and step.
const BEFORE = 72;
const STATUSES: readonly OutstandingItemStatus[] = ["pending", "completed", "not_needed"];
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup() {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const parent = makeTemporaryDirectory("wi-membership-");
  tempDirs.push(parent);
  const root = join(parent, "orchard");
  mkdirSync(root);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  let keys = 0;
  const finalize = (nextSteps: string[]) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `finalize-${(keys += 1)}`,
      title: "Prune the orchard",
      summary: "Fictional summary.",
      workSummary: { outcomes: ["Pruned."], scope: [], decisions: [], verification: [], nextSteps },
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const rewrite = (sessionId: string, nextSteps: string[]) => {
    const result = store.updateSessionWorkSummary(
      {
        sessionId,
        idempotencyKey: `rewrite-${(keys += 1)}`,
        mode: "patch",
        workSummary: { nextSteps },
      },
      "web",
    );
    if (result.outcome !== "work_summary_updated") throw new Error(result.outcome);
  };
  return { store, db: store.databaseHandle, root, projectId: project.id, finalize, rewrite };
}

const row = (
  id: string,
  text: string,
  position: number,
  status: OutstandingItemStatus = "pending",
  retiredAt: string | null = null,
): MemberRow => ({ id, text, position, status, retiredAt });

function placed(list: string[], rows: MemberRow[]) {
  const { place, create } = membership(list, rows, rankListed, { retireAt: () => "left" });
  return {
    rows: Object.fromEntries(
      [...place].map(([id, at]) => [id, `${at.position}${at.retiredAt === null ? "" : " retired"}`]),
    ),
    create: create.map((item) => `${item.text}@${item.position}`),
  };
}

describe("membership of a list", () => {
  it.each([
    ["an empty list", [], [row("x", "X", 0), row("y", "Y", 1, "completed")], { x: "0 retired", y: "1 retired" }, []],
    ["a single item with no row", ["X"], [], {}, ["X@0"]],
    [
      "fewer places than rows of the same words: the open row stays",
      ["X"],
      [row("a", "X", 0, "completed"), row("b", "X", 1), row("c", "X", 2)],
      { a: "1 retired", b: "0", c: "2 retired" },
      [],
    ],
    [
      "the rows that stay keep their order",
      ["X", "X"],
      [row("a", "X", 0, "completed"), row("b", "X", 1), row("c", "X", 2)],
      { a: "2 retired", b: "0", c: "1" },
      [],
    ],
    ["an item added in front", ["N", "A", "B"], [row("a", "A", 0), row("b", "B", 1)], { a: "1", b: "2" }, ["N@0"]],
    [
      "retired rows at one place",
      ["a", "b"],
      [row("x", "X", 4, "pending", "t"), row("y", "Y", 4, "pending", "t"), row("z", "Z", 9, "pending", "t")],
      { x: "4 retired", y: "5 retired", z: "9 retired" },
      ["a@0", "b@1"],
    ],
    [
      "a listed row before a retired one of the same words",
      ["X"],
      [row("old", "X", 1, "pending", "t"), row("new", "X", 3)],
      { new: "0", old: "1 retired" },
      [],
    ],
  ])("%s", (_name, list, rows, expected, create) => {
    expect(placed(list, rows)).toEqual({ rows: expected, create });
  });

  it("filters the items the way a list is read", () => {
    expect(listItems(["a", "", "   ", "\u3000\n", 1, null, { text: "b" }, " c ", "\ud83d"])).toEqual([
      "a",
      " c ",
      "\uFFFD",
    ]);
    for (const value of [undefined, null, "a", { nextSteps: [] }]) expect(listItems(value)).toEqual([]);
    for (const json of [null, "", "{}", '{"a":1}', '{"nextSteps":null}'])
      expect(summaryList(json, "nextSteps")).toEqual([]);
    for (const json of [
      "{",
      "null",
      "[1]",
      '{"nextSteps":"a"}',
      '{"nextSteps":["a"],"decisions":7}',
      '{"nextSteps":["a",1]}',
    ])
      expect(summaryList(json, "nextSteps")).toBeUndefined();
  });

  it("gives an added row an ID from its Session and place only", () => {
    const session = "00000000-0000-4000-8000-000000000001";
    const first = missingItemId(session, 0, new Set());
    expect(first).toBe("b6d102cd-4224-9a25-9b3a-8b538e1df549");
    expect(missingItemId(session, 1, new Set())).toBe("f7d8b3b9-9e26-01a9-ffc0-6b556eedfeaf");
    expect(missingItemId(session, 0, new Set([first]))).toBe("94ee8bd5-73df-e3bc-5eec-f28dde3cf090");
    expect(missingItemEventId(first)).toBe("03d6841b-fe51-fc64-8a75-5eb3eaff8cec");
  });
});

interface Stored {
  id: string;
  position: number;
  text: string;
  status: OutstandingItemStatus;
  retiredAt: string | null;
}

function itemsOf(db: DatabaseSync, sessionId: string): Stored[] {
  return db
    .prepare(
      `SELECT id, position, text, status, retired_at AS retiredAt FROM outstanding_items
       WHERE source_session_id = ? ORDER BY id`,
    )
    .all(sessionId) as unknown as Stored[];
}

const everything = (db: DatabaseSync) => [
  db.prepare("SELECT * FROM outstanding_items ORDER BY id").all(),
  db.prepare("SELECT * FROM outstanding_item_events ORDER BY id").all(),
];

describe("rewriting a list", () => {
  const WORDS = ["Prune the pears", "Prune the pear", "Water the figs", "Mend the fence", "Order the nets"];

  it.each([1, 2, 3, 4])("seed %i keeps the rows and the list in step", (seed) => {
    const random = mulberry32(seed);
    const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)]!;
    const { store, db, projectId, finalize, rewrite } = setup();
    let list = [WORDS[0]!, WORDS[0]!, WORDS[2]!];
    const sessionId = finalize(list);
    let requestId: string | undefined;
    /** Rows a rewrite closed by taking them off the list, and whose status nothing has written since. */
    const closedByList = new Set<string>();
    for (let step = 0; step < 60; step += 1) {
      const label = `seed ${seed} step ${step}`;
      const kind = pick(["shorten", "reorder", "prepend", "clear", "grow", "reopen", "request", "resend"]);
      const rows = itemsOf(db, sessionId);
      if (kind === "reopen") {
        if (rows.length > 0) {
          const [{ id, status }, next] = [pick(rows), pick(STATUSES)];
          if (status !== next) closedByList.delete(id);
          store.updateOutstandingItemStatus(id, next, "web");
        }
      } else if (kind === "request") {
        if (requestId) {
          store.cancelOutstandingCleanupRequest(requestId);
          requestId = undefined;
        } else {
          const result = store.createOutstandingCleanupRequest({ projectId, idempotencyKey: `clean-${step}` });
          if (result.outcome === "outstanding_cleanup_request_created") requestId = result.request.id;
        }
      } else {
        if (kind === "shorten") list = list.filter(() => random() < 0.6);
        if (kind === "reorder") list = [...list].sort(() => random() - 0.5);
        if (kind === "prepend") list = [pick(WORDS), ...list].slice(0, 8);
        if (kind === "clear") list = [];
        if (kind === "grow") list = [...list, pick(WORDS), pick(WORDS)].slice(0, 8);
        // A person's write: an open cleanup request holds nothing back from it.
        rewrite(sessionId, list);
        const after = new Map(itemsOf(db, sessionId).map((entry) => [entry.id, entry]));
        const closed = rows.filter((entry) => after.get(entry.id)!.status !== entry.status).map((entry) => entry.id);
        const left = rows.filter(
          (entry) => entry.retiredAt === null && entry.status === "pending" && after.get(entry.id)!.retiredAt !== null,
        );
        const reopened = rows.filter((entry) => closedByList.has(entry.id) && after.get(entry.id)!.retiredAt === null);
        const turned = new Set([...left, ...reopened].map((entry) => entry.id));
        expect(closed, label).toEqual(rows.filter((entry) => turned.has(entry.id)).map((entry) => entry.id));
        for (const { id } of reopened) closedByList.delete(id);
        for (const { id } of left) closedByList.add(id);
      }
      expect(listViolations(db), label).toEqual([]);
      const before = everything(db);
      rewrite(sessionId, list);
      expect(everything(db), `${label}: sent again`).toEqual(before);
    }
  });
});

describe("an item listed again after leaving", () => {
  const transitions = (db: DatabaseSync, itemId: string) =>
    (
      db
        .prepare(
          `SELECT from_status AS fromStatus, to_status AS toStatus FROM outstanding_item_events
           WHERE item_id = ? AND from_status IS NOT NULL ORDER BY created_at, rowid`,
        )
        .all(itemId) as Array<{ fromStatus: string; toStatus: string }>
    ).map(({ fromStatus, toStatus }) => `${fromStatus}>${toStatus}`);

  it("is open again when leaving is what closed it", () => {
    const { db, finalize, rewrite } = setup();
    const sessionId = finalize(["Prune the pears"]);
    rewrite(sessionId, []);
    rewrite(sessionId, ["Prune the pears"]);

    const [entry] = itemsOf(db, sessionId);
    expect(entry).toMatchObject({ status: "pending", retiredAt: null });
    expect(transitions(db, entry!.id)).toEqual(["pending>not_needed", "not_needed>pending"]);
  });

  it("stays not needed when someone chose that before it left", () => {
    const { store, db, finalize, rewrite } = setup();
    const sessionId = finalize(["Prune the pears"]);
    const [entry] = itemsOf(db, sessionId);
    store.updateOutstandingItemStatus(entry!.id, "not_needed", "web");
    rewrite(sessionId, []);
    rewrite(sessionId, ["Prune the pears"]);

    expect(itemsOf(db, sessionId)[0]).toMatchObject({ status: "not_needed", retiredAt: null });
    expect(transitions(db, entry!.id)).toEqual(["pending>not_needed"]);
  });
});

describe("an item one finalize both supersedes and leaves out", () => {
  it("stays not needed when the list holds it again", () => {
    const { store, db, root, rewrite } = setup();
    const finalize = (status: "in_progress" | "passed", nextSteps: string[], superseded: string[] = []) => {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: "same-session",
        title: "Prune the orchard",
        summary: "Fictional summary.",
        workSummary: { outcomes: ["Pruned."], scope: [], decisions: [], verification: [], nextSteps },
        verification: { status },
        supersededOutstandingItemIds: superseded,
      });
      if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
      return result.session.id;
    };
    const sessionId = finalize("in_progress", ["Prune the pears"]);
    finalize("passed", ["Mend the fence"], [itemsOf(db, sessionId)[0]!.id]);
    rewrite(sessionId, ["Prune the pears"]);

    const pears = itemsOf(db, sessionId).find((entry) => entry.text === "Prune the pears");
    expect(pears).toMatchObject({ status: "not_needed", retiredAt: null });
  });
});

describe("an item that already left its list", () => {
  it("is not taken for a new item of nearly the same words, though it is pending", () => {
    const { store, db, finalize, rewrite } = setup();
    const sessionId = finalize(["Prune the pear trees before the frost"]);
    rewrite(sessionId, []);
    const [left] = itemsOf(db, sessionId);
    store.updateOutstandingItemStatus(left!.id, "pending", "web");

    rewrite(sessionId, ["Prune the pear trees before the first frost"]);

    const after = itemsOf(db, sessionId);
    expect(after.find((entry) => entry.id === left!.id)).toMatchObject({
      text: "Prune the pear trees before the frost",
      status: "pending",
      retiredAt: expect.any(String),
    });
    expect(after).toHaveLength(2);
  });
});

describe("an item off its list between two others", () => {
  // The two halves are masked only when they stand in one list, and they never stood in one.
  const FIRST = "Check the -----BEGIN " + "PRIVATE KEY----- header";
  const LAST = "Document the -----END " + "PRIVATE KEY----- footer";
  const KEPT = "Water the figs";
  const BETWEEN = "Mend the fence";

  it.each(["completed", "not_needed"] as const)("is found again by its own words and stays %s", (status) => {
    const { store, db, finalize, rewrite } = setup();
    const sessionId = finalize([KEPT, BETWEEN, LAST]);
    const between = itemsOf(db, sessionId).find((entry) => entry.text === BETWEEN)!;
    store.updateOutstandingItemStatus(between.id, status, "web");
    rewrite(sessionId, [KEPT, FIRST]);
    rewrite(sessionId, [KEPT]);

    rewrite(sessionId, [KEPT, BETWEEN]);

    expect(itemsOf(db, sessionId).filter((entry) => entry.text === BETWEEN)).toEqual([
      expect.objectContaining({ id: between.id, status, retiredAt: null }),
    ]);
  });

  it("keeps the review of a decision in the same place", () => {
    const { store, db, finalize } = setup();
    const sessionId = finalize([]);
    let keys = 0;
    const send = (decisions: string[]) => {
      const result = store.updateSessionWorkSummary(
        {
          sessionId,
          idempotencyKey: `decisions-${(keys += 1)}`,
          mode: "patch",
          workSummary: { decisions },
        },
        "web",
      );
      if (result.outcome !== "work_summary_updated") throw new Error(result.outcome);
    };
    const between = () =>
      db
        .prepare(
          "SELECT id, review_reason, retired_at FROM session_decisions WHERE session_id = ? AND text = ? ORDER BY id",
        )
        .all(sessionId, BETWEEN) as Array<{ id: string }>;
    // A decision nobody reviewed is deleted when it leaves; a reviewed one stays, off the list.
    const reviewAll = () =>
      db
        .prepare("UPDATE session_decisions SET reviewed_at = ?, review_reason = 'kept' WHERE session_id = ?")
        .run("2026-10-01T00:00:00.000Z", sessionId);
    send([KEPT, BETWEEN, LAST]);
    const [{ id }] = between() as [{ id: string }];
    reviewAll();
    send([KEPT, FIRST]);
    reviewAll();
    send([KEPT]);

    send([KEPT, BETWEEN]);

    expect(between()).toEqual([{ id, review_reason: "kept", retired_at: null }]);
  });
});

describe("an item with half a surrogate pair", () => {
  it("is stored as it reads back, and sent again it stays on its row", () => {
    const { db, finalize, rewrite } = setup();
    const sessionId = finalize(["Prune \ud83c"]);
    const before = everything(db);
    rewrite(sessionId, ["Prune \ud83c"]);
    expect(everything(db)).toEqual(before);
    expect(listViolations(db)).toEqual([]);
    expect(itemsOf(db, sessionId).map((entry) => entry.text)).toEqual(["Prune \uFFFD"]);
  });
});

describe("a pending item that left its list", () => {
  it("is still an open item to every read, and can still be resolved", () => {
    const { store, projectId, root, finalize, rewrite } = setup();
    const sessionId = finalize(["Prune the pears", "Water the figs"]);
    rewrite(sessionId, ["Water the figs"]);
    const all = () => store.listOutstandingItems({ projectId, status: "pending" });
    const before = all();
    expect(before.outcome === "outstanding_items" && before.items.map((item) => item.text)).toEqual(["Water the figs"]);
    const closed = store.listOutstandingItems({ projectId, status: "not_needed" });
    if (closed.outcome !== "outstanding_items") throw new Error(closed.outcome);
    const itemId = closed.items[0]!.id;
    store.updateOutstandingItemStatus(itemId, "pending", "web");

    const listed = all();
    expect(listed.outcome === "outstanding_items" && listed.items.map((item) => item.id)).toContain(itemId);
    const ids = store.listOutstandingItemIds({ projectId, status: "pending" });
    expect(ids.outcome === "outstanding_item_ids" && ids.itemIds).toContain(itemId);
    expect(store.pendingOutstandingItemsForSessions([sessionId]).map((item) => item.id)).toContain(itemId);
    const walk = store.walkOutstandingItems({ projectId, status: "pending" });
    expect(JSON.stringify(walk)).toContain(itemId);
    expect(store.getContext(root)).toMatchObject({ pendingOutstandingItemsTotal: 2 });
    const cleanup = store.createOutstandingCleanupRequest({ projectId, idempotencyKey: "clean" });
    expect(cleanup).toMatchObject({ outcome: "outstanding_cleanup_request_created", request: { itemCount: 2 } });
    // An open cleanup request holds its items back from an Agent, so it goes first.
    if (cleanup.outcome !== "outstanding_cleanup_request_created") throw new Error(cleanup.outcome);
    store.cancelOutstandingCleanupRequest(cleanup.request.id);
    const resolved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "resolve",
      title: "Prune the pears after all",
      summary: "Fictional summary.",
      workSummary: { outcomes: ["Pruned."], scope: [], decisions: [], verification: [], nextSteps: [] },
      verification: { status: "passed" },
      resolvedOutstandingItemIds: [itemId],
    });
    expect(resolved).toMatchObject({ outcome: "finalized", resolvedOutstandingItemIds: [itemId] });
  });
});

describe("the upgrade that records which rows are listed", () => {
  const WORDS = ["a", "b", "c", "Prune 枝", "  d  "];
  const NOT_ITEMS: unknown[] = ["", "   ", "\u3000", "\u00a0\t\n", "\ufeff", 3, null, { text: "a" }, ["a"]];

  function world(seed: number, sessions: number) {
    const fixture = setup();
    const { db, projectId, finalize } = fixture;
    const template = finalize([]);
    undoMigrationsAfter(db, BEFORE);
    const random = mulberry32(seed);
    const below = (n: number) => Math.floor(random() * n);
    const pick = <T>(values: readonly T[]) => values[below(values.length)]!;
    const columns = (db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>)
      .map((column) => column.name)
      .filter((name) => !["id", "idempotency_key", "work_summary_json", "walk_seq", "change_seq", "vv"].includes(name));
    const clone = db.prepare(
      `INSERT INTO sessions (id, idempotency_key, work_summary_json, ${columns.join(", ")})
       SELECT ?, ?, ?, ${columns.join(", ")} FROM sessions WHERE id = ?`,
    );
    const insert = db.prepare(
      `INSERT INTO outstanding_items (id, source_session_id, project_id, position, text, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '2030-01-01T00:00:00.000Z', ?)`,
    );
    db.exec("BEGIN");
    for (let index = 0; index < sessions; index += 1) {
      const sessionId = `session-${String(index).padStart(5, "0")}`;
      const list = Array.from({ length: pick([0, 0, 1, 2, 3, 5]) }, () =>
        random() < 0.2 ? pick(NOT_ITEMS) : pick(WORDS),
      );
      const summary = pick([
        ...Array<string>(12).fill(JSON.stringify({ nextSteps: list })),
        "{",
        "[1]",
        '{"a":1}',
        "7",
        '{"nextSteps":null}',
        JSON.stringify({ nextSteps: list, scope: null }),
      ]);
      clone.run(sessionId, `clone-${index}`, summary, template);
      for (let item = 0, count = pick([0, 1, 2, 3, 5]); item < count; item += 1) {
        const at = `2030-01-0${1 + below(9)}T00:00:00.000Z`;
        const position = random() < 0.1 ? pick([1_000_000, 1_000_001, Number.MAX_SAFE_INTEGER]) : below(9);
        insert.run(`${sessionId}-${item}`, sessionId, projectId, position, pick(WORDS), pick(STATUSES), at);
      }
    }
    db.exec("COMMIT");
    return fixture;
  }

  const rowsOf = (db: DatabaseSync) =>
    db
      .prepare(
        `SELECT id, source_session_id AS sessionId, position, text, status, retired_at AS retiredAt,
                updated_at AS updatedAt, walk_seq AS walkSeq FROM outstanding_items ORDER BY id`,
      )
      .all() as unknown as Array<Stored & { sessionId: string; updatedAt: string; walkSeq: number }>;

  it.each([11, 12, 13])("seed %i places the rows as `membership` does, and nothing the second time", (seed) => {
    const { db } = world(seed, 500);
    const summaries = db.prepare("SELECT id, work_summary_json AS summary FROM sessions").all() as Array<{
      id: string;
      summary: string | null;
    }>;
    const old = db
      .prepare(
        `SELECT id, source_session_id AS sessionId, position, text, status, updated_at AS updatedAt,
                NULL AS retiredAt, walk_seq AS walkSeq FROM outstanding_items ORDER BY id`,
      )
      .all() as unknown as Array<Stored & { sessionId: string; updatedAt: string; walkSeq: number }>;
    const used = new Set(old.map((entry) => entry.id));
    const expected = new Map<string, unknown>();
    const added: string[] = [];
    for (const { id, summary } of summaries) {
      const own = old.filter((entry) => entry.sessionId === id);
      const { place, create } = membership(summaryList(summary, "nextSteps") ?? listedWords(own), own, rankListed, {
        retireAt: (entry) => entry.updatedAt,
      });
      for (const entry of own) expected.set(entry.id, { ...entry, ...place.get(entry.id)! });
      for (const item of create) added.push(missingItemId(id, item.position, used));
    }

    applyMigrationsThrough(db, BEFORE + 1);

    const now = rowsOf(db);
    expect(new Map(now.filter((entry) => !added.includes(entry.id)).map((entry) => [entry.id, entry]))).toEqual(
      expected,
    );
    expect(now.length).toBe(old.length + added.length);
    expect(added.length).toBeGreaterThan(100);
    expect(listViolations(db)).toEqual([]);
    const events = db
      .prepare("SELECT id, item_id AS itemId FROM outstanding_item_events WHERE source = 'migration'")
      .all() as Array<{ id: string; itemId: string }>;
    expect(events.map((event) => event.itemId).sort()).toEqual([...added].sort());
    expect(events.every((event) => event.id === missingItemEventId(event.itemId))).toBe(true);

    const settled = everything(db);
    expect(Number(db.prepare(LIST_MEMBERSHIP_SQL).run().changes)).toBe(0);
    addMissingListRows(db);
    expect(everything(db)).toEqual(settled);
  });

  it.each(["{", "null", '{"nextSteps":7}', '{"nextSteps":[],"scope":"x"}'])(
    "keeps the rows of a summary nobody can read, each in a place of its own: %s",
    (summary) => {
      const { db, projectId, finalize } = setup();
      const sessionId = finalize([]);
      undoMigrationsAfter(db, BEFORE);
      db.prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?").run(summary, sessionId);
      const insert = db.prepare(
        `INSERT INTO outstanding_items (id, source_session_id, project_id, position, text, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z')`,
      );
      for (const [id, position] of [
        ["x", 1],
        ["z", 0],
        ["y", 1],
        ["w", 4],
      ] as const)
        insert.run(id, sessionId, projectId, position, `Item ${id}`);

      applyMigrationsThrough(db, BEFORE + 1);

      expect(db.prepare("SELECT id, position, retired_at FROM outstanding_items ORDER BY position").all()).toEqual(
        ["z", "x", "y", "w"].map((id, position) => ({ id, position, retired_at: null })),
      );
    },
  );
});

describe("a list stored before the current masking rules", () => {
  // Fictional credentials, put together while the tests run.
  const token = (seed: string) => "gh" + "p_" + seed.repeat(5);
  const KEY_LINES = ["-----BEGIN " + "PRIVATE KEY-----", "QUJD".repeat(16), "-----END " + "PRIVATE KEY-----"];

  /** Puts `items` into the stored field and the rows, place by place, as sent: what an older release stored. */
  function storedAsSent(db: DatabaseSync, sessionId: string, section: "nextSteps" | "decisions", items: string[]) {
    db.prepare(
      `UPDATE sessions SET work_summary_json = json_set(work_summary_json, '$.${section}', json(?))
                WHERE id = ?`,
    ).run(JSON.stringify(items), sessionId);
    const [table, column] =
      section === "nextSteps" ? ["outstanding_items", "source_session_id"] : ["session_decisions", "session_id"];
    items.forEach((text, position) =>
      db.prepare(`UPDATE ${table} SET text = ? WHERE ${column} = ? AND position = ?`).run(text, sessionId, position),
    );
  }

  const state = (db: DatabaseSync, sessionId: string) =>
    itemsOf(db, sessionId).map(({ id, position, status, retiredAt }) => ({ id, position, status, retiredAt }));

  function outcomesOnly(store: WorkIntelligenceStore, sessionId: string) {
    const result = store.updateSessionWorkSummary(
      {
        sessionId,
        idempotencyKey: "outcomes-only",
        mode: "patch",
        workSummary: { outcomes: ["Measured the fence."] },
      },
      "web",
    );
    if (result.outcome !== "work_summary_updated") throw new Error(result.outcome);
  }

  it.each([
    ["one item", [`Rotate ${token("A1b2C3d4")}`, "Mend the fence", "Water the figs"]],
    ["words split across items", [...KEY_LINES, "Mend the fence"]],
    [
      "two items that mask to the same words",
      [`Rotate ${token("A1b2C3d4")}`, `Rotate ${token("Z9y8X7w6")}`, "Mend the fence"],
    ],
  ])("keeps every row and status when another section is written: %s", (_name, items) => {
    const { store, db, finalize } = setup();
    const sessionId = finalize(items.map((_item, index) => `Item ${index}`));
    const rows = itemsOf(db, sessionId);
    store.updateOutstandingItemStatus(rows[0]!.id, "completed", "web");
    store.updateOutstandingItemStatus(rows.at(-1)!.id, "not_needed", "web");
    storedAsSent(db, sessionId, "nextSteps", items);
    const before = state(db, sessionId);

    outcomesOnly(store, sessionId);

    expect(state(db, sessionId)).toEqual(before);
    expect(listViolations(db)).toEqual([]);
    expect(itemsOf(db, sessionId).map((entry) => entry.text)).not.toContain(items[0]);
    const settled = everything(db);
    outcomesOnly(store, sessionId);
    expect(everything(db)).toEqual(settled);
  });

  it("keeps each decision's row and review when the decisions are sent again", () => {
    const { store, db, finalize } = setup();
    const sessionId = finalize([]);
    const items = [`Rotate ${token("A1b2C3d4")}`, `Keep ${token("Z9y8X7w6")}`];
    const send = (key: string, decisions: string[]) =>
      store.updateSessionWorkSummary(
        {
          sessionId,
          idempotencyKey: key,
          mode: "patch",
          workSummary: { decisions },
        },
        "web",
      );
    send("first", ["First choice", "Second choice"]);
    db.prepare("UPDATE session_decisions SET reviewed_at = ?, review_reason = 'kept' WHERE position = 0").run(
      "2026-10-01T00:00:00.000Z",
    );
    storedAsSent(db, sessionId, "decisions", items);
    const rows = () =>
      db
        .prepare(
          `SELECT id, position, review_status, reviewed_at, review_reason, retired_at FROM session_decisions
           WHERE session_id = ? ORDER BY position, id`,
        )
        .all(sessionId);
    const before = rows();

    send("again", items);

    expect(rows()).toEqual(before);
  });
});
