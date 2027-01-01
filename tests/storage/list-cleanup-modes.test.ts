// The explicit cleanup and the general re-read over a stored list and its rows: a listed row holds its field's item,
// every other row is read by itself and beside the others, and each mode is pinned by what it keeps. Synthetic data.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { redactDatabase, type PrivateBlockCleanupScope } from "../../packages/storage/src/database-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Any = Record<string, any>;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

// Made at run time, so no file holds a credential's shape.
const token = (filler: string) => ["ghp", filler.repeat(9)].join("_");
const BEGIN = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
const END = ["-----END", "PRIVATE KEY-----"].join(" ");
const BODY = "QUJD".repeat(16);

const CREDENTIAL = `use ${token("A1b2")} here`;
const FULL = "keep <private>delta</private> note";
const OPEN = "open <private>alpha";
const MIDDLE = "bravo middle";
const CLOSE = "charlie</private> close";
const ITEMS = [CREDENTIAL, FULL, BEGIN, BODY, END, OPEN, MIDDLE, CLOSE, "plain item"];
const RETIRED = [CREDENTIAL, BODY, "old <private>echo</private>", `own ${token("C3d4")}`, MIDDLE];

interface Fixture {
  items?: string[];
  retired?: string[];
}

/** One Session whose list and rows hold the words as a database of an older version does: in plain. */
function legacy({ items = ITEMS, retired = RETIRED }: Fixture = {}) {
  const directory = makeTemporaryDirectory("list-cleanup-");
  directories.push(directory);
  const databasePath = join(directory, "test.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  const project = store.addProject("P", join(directory, "p"));
  store.updateProject(project.id, { status: "tracked" });
  const sessionId = (
    store.finalizeSession({
      projectRoot: join(directory, "p"),
      idempotencyKey: "k",
      title: "T",
      summary: "S.",
      completedAt: "2030-01-01T00:00:00.000Z",
      workSummary: {
        outcomes: ["Outcome"],
        scope: ["src"],
        decisions: [],
        verification: [],
        nextSteps: items.map((_item, index) => `item ${index}`),
      },
      verification: { status: "passed" },
    } as never) as Any
  ).session.id as string;
  store.close();
  const seed = new DatabaseSync(databasePath);
  seed
    .prepare("UPDATE sessions SET work_summary_json = json_set(work_summary_json, '$.nextSteps', json(?))")
    .run(JSON.stringify(items));
  items.forEach((text, position) => {
    seed.prepare("UPDATE outstanding_items SET text = ? WHERE position = ?").run(text, position);
  });
  const columns = (seed.prepare("PRAGMA table_info(outstanding_items)").all() as Any[])
    .map((column) => column.name)
    .filter((name: string) => name !== "walk_seq" && name !== "vv");
  const taken: Record<string, string> = { id: "?", position: "?", text: "?", retired_at: "?" };
  const insert = seed.prepare(
    `INSERT INTO outstanding_items (${columns.join(", ")})
     SELECT ${columns.map((name) => taken[name] ?? name).join(", ")} FROM outstanding_items WHERE position = 0`,
  );
  retired.forEach((text, index) => {
    const values: Record<string, string | number> = {
      id: `retired-${index}`,
      position: items.length + index,
      text,
      retired_at: "2030-02-01T00:00:00.000Z",
    };
    insert.run(...columns.filter((name) => name in values).map((name) => values[name]!));
  });
  seed.close();
  const read = () => {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const stored = db.prepare("SELECT work_summary_json AS stored FROM sessions").get() as Any;
      const rows = db.prepare("SELECT text, retired_at FROM outstanding_items ORDER BY position").all() as Any[];
      return {
        field: (JSON.parse(stored.stored) as Any).nextSteps as string[],
        listed: rows.filter((row) => row.retired_at === null).map((row) => row.text as string),
        retired: rows.filter((row) => row.retired_at !== null).map((row) => row.text as string),
      };
    } finally {
      db.close();
    }
  };
  const run = (scope?: PrivateBlockCleanupScope, apply = true) =>
    redactDatabase({
      databasePath,
      apply,
      backup: { directory: join(directory, "backups") },
      ...(scope ? { privateBlocks: scope } : {}),
    });
  return { databasePath, sessionId, read, run };
}

const GH = "[REDACTED:github_token]";
const KEY = "[REDACTED:private_key]";
const PB = "[REDACTED:private_block]";
const BOTH = ["sessions.work_summary_json", "outstanding_items.text"];

/** The list once the content rules alone have read it, and once the blocks are hidden too. */
const RULED = [`use ${GH} here`, FULL, KEY, KEY, KEY, OPEN, MIDDLE, CLOSE, "plain item"];
const HIDDEN = [`use ${GH} here`, `keep ${PB} note`, KEY, KEY, KEY, `open ${PB}`, PB, `${PB} close`, "plain item"];
const RULED_RETIRED = [`use ${GH} here`, KEY, "old <private>echo</private>", `own ${GH}`, MIDDLE];
const HIDDEN_RETIRED = [`use ${GH} here`, KEY, `old ${PB}`, `own ${GH}`, PB];

/** Earlier rows when only the rows are named: each cell's own whole block is hidden, no part across items is. */
const HIDDEN_RETIRED_FOR_ROWS = [`use ${GH} here`, KEY, `old ${PB}`, `own ${GH}`, MIDDLE];

/** Preview equals apply and writes nothing; applying again finds nothing. */
function settle(f: ReturnType<typeof legacy>, scope: PrivateBlockCleanupScope | undefined) {
  const before = f.read();
  const preview = f.run(scope, false);
  expect(f.read()).toEqual(before);
  const applied = f.run(scope);
  // Only an applied run has a file to rewrite.
  const { fileRewritten, ...reported } = applied;
  expect(fileRewritten).toBe(true);
  expect({ ...reported, mode: "", backupFileName: "" }).toEqual({ ...preview, mode: "", backupFileName: "" });
  const now = f.read();
  const again = f.run(scope);
  expect(again.redactions.total).toBe(0);
  expect(again.affectedSessions).toBe(0);
  expect(f.read()).toEqual(now);
  return { applied, now };
}

describe("a list and its rows, mode by mode", () => {
  it("the general re-read: the content rules, one list per array, and no block", () => {
    const f = legacy();
    const { applied, now } = settle(f, undefined);
    expect(now).toEqual({ field: RULED, listed: RULED, retired: RULED_RETIRED });
    expect(applied.lists).toBeUndefined();
  });

  it("every field with private blocks: blocks across items of the field, its rows and the earlier rows", () => {
    const f = legacy();
    const { applied, now } = settle(f, { all: true });
    expect(now).toEqual({ field: HIDDEN, listed: HIDDEN, retired: HIDDEN_RETIRED });
    expect(applied.lists).toBeUndefined();
  });

  it("the field and the row named together: the same", () => {
    const f = legacy();
    const { now } = settle(f, { fields: BOTH });
    expect(now).toEqual({ field: HIDDEN, listed: HIDDEN, retired: HIDDEN_RETIRED });
  });

  it("the field alone: its listed rows follow, earlier rows stay", () => {
    const f = legacy();
    const { applied, now } = settle(f, { fields: ["sessions.work_summary_json"] });
    expect(now).toEqual({ field: HIDDEN, listed: HIDDEN, retired: RETIRED });
    expect(applied.lists).toEqual({ followedRows: 8 });
  });

  it("the rows alone: the field follows where the content rules change an item, blocks stay as they are", () => {
    const f = legacy();
    const { applied, now } = settle(f, { fields: ["outstanding_items.text"] });
    expect(now).toEqual({ field: RULED, listed: RULED, retired: HIDDEN_RETIRED_FOR_ROWS });
    // The full block and the two tagged ends of the block across items stay with their field.
    expect(applied.lists).toEqual({ followedItems: 4, listedBlocksKept: 3 });
  });
});

describe("words equal to an item and more than the content rules hide in them", () => {
  // The substitution only ever adds: what the cell's own reading hides is hidden whatever it took from the list.
  // The rows alone and everything: in the first the field's words still hold the block the cell hides.
  const scopes: PrivateBlockCleanupScope[] = [{ all: true }, { fields: ["outstanding_items.text"] }];

  it.each(scopes)("one item holding a block: an earlier row of the same words keeps nothing (%o)", (scope) => {
    const words = `rotate <private>echo</private> then ${token("E5f6")}`;
    const f = legacy({ items: [words], retired: [words] });
    const { now } = settle(f, scope);
    expect(now.retired).toEqual([`rotate ${PB} then ${GH}`]);
  });

  it.each(scopes)("an end line and a block: the earlier row of those words loses both (%o)", (scope) => {
    const words = `${END} <private>echo</private>`;
    const f = legacy({ items: [BEGIN, BODY, words], retired: [words] });
    const { now } = settle(f, scope);
    expect(now.retired).toEqual([`${KEY} ${PB}`]);
  });

  it("equal words are not equal places: one row inside a block across items, its twin alone", () => {
    const f = legacy({ items: [OPEN, MIDDLE, CLOSE, MIDDLE], retired: [] });
    const { now } = settle(f, { all: true });
    expect(now.listed).toEqual([`open ${PB}`, PB, `${PB} close`, MIDDLE]);
  });
});

it("a row that pairs with no tag is counted and left", () => {
  const f = legacy({ items: ["plain"], retired: ["half <private>foxtrot"] });
  const { applied, now } = settle(f, { all: true });
  expect(now.retired).toEqual(["half <private>foxtrot"]);
  expect(applied.lists).toEqual({ unpairedTags: 1 });
});

it("a key split over items of a list already read once: the middle row is still written", () => {
  // As 1.7 left it: the outer lines are markers already, the body between them is in plain.
  const items = [KEY, BODY, KEY];
  const f = legacy({ items, retired: [BEGIN, BODY, END] });
  const { now } = settle(f, undefined);
  expect(now.retired).toEqual([KEY, KEY, KEY]);
});

it("decisions and a request's snapshot are read the same way; a snapshot row is not its field's item", () => {
  const f = legacy({ items: [KEY, BODY, KEY], retired: [] });
  const store = new WorkIntelligenceStore(f.databasePath);
  const project = (store.listProjects() as Any[])[0]!.id as string;
  store.createOutstandingCleanupRequest({ projectId: project, idempotencyKey: "snapshot" });
  store.close();
  const seed = new DatabaseSync(f.databasePath);
  // The request was made while the lines were in plain.
  seed.prepare("UPDATE outstanding_cleanup_request_items SET text = ? WHERE position = 0").run(BEGIN);
  seed.prepare("UPDATE outstanding_cleanup_request_items SET text = ? WHERE position = 2").run(END);
  seed
    .prepare("UPDATE sessions SET work_summary_json = json_set(work_summary_json, '$.decisions', json(?))")
    .run(JSON.stringify([OPEN, CLOSE]));
  const insert = seed.prepare(
    `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
     VALUES (?, ?, ?, ?, ?, 'unspecified', 'pending')`,
  );
  [OPEN, CLOSE].forEach((text, position) => insert.run(`d-${position}`, f.sessionId, project, position, text));
  seed.close();
  const column = (table: string) => {
    const db = new DatabaseSync(f.databasePath, { readOnly: true });
    try {
      return (db.prepare(`SELECT text FROM ${table} ORDER BY position`).all() as Any[]).map((row) => row.text);
    } finally {
      db.close();
    }
  };

  f.run({ all: true });
  expect(column("outstanding_cleanup_request_items")).toEqual([KEY, KEY, KEY]);
  expect(column("session_decisions")).toEqual([`open ${PB}`, `${PB} close`]);
  expect(f.run({ all: true }).redactions.total).toBe(0);
});

it("the rows alone rewrite only the items they name, in a document of any spacing", () => {
  const f = legacy({ items: ["plain", CREDENTIAL], retired: [] });
  const spaced = JSON.stringify(
    { decisions: [], nextSteps: ["plain", CREDENTIAL], scope: [CREDENTIAL], n: 1.0 },
    undefined,
    2,
  );
  const seed = new DatabaseSync(f.databasePath);
  seed.prepare("UPDATE sessions SET work_summary_json = ?").run(spaced);
  seed.close();

  f.run({ fields: ["outstanding_items.text"] });
  const db = new DatabaseSync(f.databasePath, { readOnly: true });
  const stored = (db.prepare("SELECT work_summary_json AS stored FROM sessions").get() as Any).stored as string;
  db.close();
  // The listed item changes; the same words under a key that keeps no rows stay, and so does the rest.
  const item = spaced.lastIndexOf(JSON.stringify(CREDENTIAL), spaced.indexOf('"scope"'));
  const expected = `${spaced.slice(0, item)}"use ${GH} here"${spaced.slice(item + JSON.stringify(CREDENTIAL).length)}`;
  expect(stored).toBe(expected);
});

it("a row scope takes a Session's field and rows together, by the Session's time", () => {
  const f = legacy();
  const before = f.read();
  const elsewhere: PrivateBlockCleanupScope[] = [
    { sessionId: "another" },
    { projectId: "another" },
    { completedBefore: "2029-01-01T00:00:00.000Z" },
  ];
  for (const scope of elsewhere) expect(f.run(scope).redactions.total).toBe(0);
  expect(f.read()).toEqual(before);
  // The rows were written after this instant; their Session completed before it.
  f.run({ completedBefore: "2030-01-15T00:00:00.000Z" });
  expect(f.read()).toEqual({ field: HIDDEN, listed: HIDDEN, retired: HIDDEN_RETIRED });
});
