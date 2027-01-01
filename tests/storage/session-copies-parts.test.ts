// #718 C1: the list tables keep one item to a row, with history among the rows in no order. A block hidden across items
// is cut to them by interval intersection, and each row of the block's own section is judged alone:
//   F_a  the row ends with it        F_j  the row equals it        F_b  the row starts with it
// Synthetic data only.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { listTextOf, privateBlocksOf } from "../../packages/core/src/index.js";
import { redactUpdatedValue } from "../../packages/storage/src/secret-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox, freePort } from "../helpers/old-writer-barrier.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Any = Record<string, any>;
type Table = "outstanding_items" | "session_decisions" | "outstanding_cleanup_request_items";
const MARK = "[REDACTED:private_block]";
const AT = "2030-01-01T00:00:00.000Z";
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function world() {
  const dir = makeTemporaryDirectory("copies718-parts-");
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
    const saved = store.saveSessionEdits(
      {
        sessionId: session.id,
        idempotencyKey: "hide",
        baseVersion: session.writeRevision,
        workSummary: {
          [key]: key === "decisions" ? items.map((text) => ({ text, origin: "agent_autonomous" })) : items,
        },
        privateBlocks: [{ field: `workSummary.${key}`, ...block }],
      } as never,
      "web",
    ) as Any;
    expect(saved.outcome).toBe("session_edits_saved");
  };
  return { root, dbPath, store, complete, history, hide };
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

  it("a snapshot row is a copy though the field holds its words now, in one item or across items", () => {
    const w = world();
    const items = ["abc <private>AA", "MIDDLE", "BB</private> end"];
    const s = w.complete({ nextSteps: items, scope: ["MIDDLE"] });
    const read = w.history("outstanding_cleanup_request_items", s.id, ["MIDDLE", "head <private>AA"]);
    w.hide(s, "nextSteps");
    expect(read()).toEqual([MARK, `head ${MARK}`]);
    w.store.close();
  });

  it.each([
    // Two nested blocks, a row ending with the longer first part, which ends with the shorter one.
    [["<private>b", "c</private>", "<private>a <private>b", "d</private></private>"], "<private>a <private>b", MARK],
    // A row that ends with the first part of the second block only.
    [["<private>a", "b</private>", "<private>c", "d</private>"], "x <private>c", `x ${MARK}`],
  ])("every block across items reaches a row: %j", (items, row, expected) => {
    const w = world();
    const s = w.complete({ nextSteps: items });
    const read = w.history("outstanding_items", s.id, [row]);
    const done = w.store.updateSessionWorkSummary(
      {
        sessionId: s.id,
        idempotencyKey: "hide",
        mode: "patch",
        workSummary: { nextSteps: items },
        privateSelection: {
          baseVersion: s.writeRevision,
          blocks: privateBlocksOf(listTextOf(items)).map((block) => ({ field: "workSummary.nextSteps", ...block })),
        },
      } as never,
      "web",
    ) as Any;
    expect(done.outcome).toBe("work_summary_updated");
    expect(read()).toEqual([expected]);
    w.store.close();
  });

  it("a start record completed in place finds its history rows by the parts of each item", () => {
    const w = world();
    const items = ["<private>a", "MID", "b</private>"];
    const start = w.store.finalizeSession({
      projectRoot: w.root,
      idempotencyKey: "in-place",
      title: "Start",
      summary: "Start.",
      workSummary: { outcomes: ["o"], scope: ["s"], decisions: [], verification: [], nextSteps: [] },
      verification: { status: "in_progress" },
    } as never) as Any;
    // A row that is none of the new items by its words, so it stays history.
    const read = w.history("outstanding_items", start.session.id, ["b</private> old"]);
    const [block] = privateBlocksOf(listTextOf(items));
    const done = w.store.finalizeSession({
      projectRoot: w.root,
      idempotencyKey: "in-place",
      title: "T",
      summary: "Sum.",
      workSummary: { outcomes: ["o"], scope: ["s"], decisions: [], verification: [], nextSteps: items },
      verification: { status: "passed" },
      privateSelection: {
        baseVersion: start.session.writeRevision,
        blocks: [{ field: "workSummary.nextSteps", ...block }],
      },
    } as never) as Any;
    expect(done.outcome).toBe("finalized");
    expect(read()).toEqual([`${MARK} old`]);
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
      const done = w.store.updateSessionWorkSummary(
        {
          sessionId: s.id,
          idempotencyKey: "hide",
          mode: "patch",
          workSummary: { nextSteps: items },
          privateSelection: { baseVersion: s.writeRevision, blocks: [{ field: "workSummary.nextSteps", ...block }] },
        } as never,
        "web",
      ) as Any;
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

describe("copies are found whatever the content rules took with the block", () => {
  it("finds every copy of a block whatever the content rules took", async () => {
    const w = world();
    const secret = ["Zq7", "vN2", "kLp9", "Rt4w"].join("").repeat(2);
    const nextSteps = [`<private>vault tango Authorization: Bearer ${secret}</private> x`];
    const s = w.complete({ nextSteps: [] });
    const sandbox = new BarrierSandbox();
    const port = await freePort();
    const api = sandbox.spawnEntry("tests/helpers/start-api-injected.ts", [], {
      START_API_TEST_DB: w.dbPath,
      WORK_INTELLIGENCE_PORT: String(port),
    });
    await api.waitForLine(new RegExp(`listening on http://127\\.0\\.0\\.1:${port}$`));
    const call = async (method: string, path: string, body: unknown) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return (await response.json()) as Any;
    };
    const patch = async (key: string, blocks: Any[]) => {
      const session = w.store.getSessionById(s.id) as Any;
      const done = await call("PATCH", `/api/sessions/${s.id}/work-summary`, {
        idempotencyKey: key,
        mode: "patch",
        workSummary: { nextSteps },
        privateSelection: { baseVersion: session.writeRevision, blocks },
      });
      expect(done.outcome).toBe("work_summary_updated");
    };
    await patch("keep", []);
    const projectId = (w.store.getSessionById(s.id) as Any).projectId;
    await call("POST", "/api/outstanding-cleanup/requests", { projectId, idempotencyKey: "cleanup" });
    await patch(
      "hide",
      privateBlocksOf(nextSteps[0]!).map((block) => ({ field: "workSummary.nextSteps", ...block })),
    );
    await sandbox.stopAll();
    expect((w.store.getSessionById(s.id) as Any).workSummary.nextSteps).toEqual([`${MARK} x`]);
    const db = new DatabaseSync(w.dbPath, { readOnly: true });
    const copies = db.prepare("SELECT text FROM outstanding_cleanup_request_items").all() as Any[];
    db.close();
    expect(copies.map((row) => row.text)).toEqual([`${MARK} x`]);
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

describe("every cell that can hold a copy, when the content rules took a tag of the block", () => {
  // A rule that runs to the next space takes a tag with the credential it follows or precedes.
  const secret = () => ["Zq7", "vN2", "kLp9", "Rt4w"].join("").repeat(2);
  const SHAPES = {
    "the closing tag": () => [`<private>vault "tango" Authorization: Bearer ${secret()}</private> x`],
    "the opening tag": () => [`Authorization: Bearer ${secret()}<private> say "vault" tango</private> x`],
    "both tags": () => [
      `Authorization: Bearer ${secret()}<private> "vault" tango Authorization: Bearer ${secret()}</private> x`,
    ],
    "the closing tag, across items": () => [
      "<private>vault tango",
      "MIDWORD",
      `kilo-2218 Authorization: Bearer ${secret()}</private> x`,
    ],
    "the opening tag, across items": () => [
      `Authorization: Bearer ${secret()}<private> say "vault"`,
      "MIDWORD",
      "kilo-2218</private> x",
    ],
  };

  it.each(Object.keys(SHAPES) as Array<keyof typeof SHAPES>)("%s", (shape) => {
    const w = world();
    const items = SHAPES[shape]();
    const s = w.complete({ nextSteps: items });
    const db = new DatabaseSync(w.dbPath);
    db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
    const stored = s.workSummary.nextSteps as string[];
    const text = stored.join("\n");
    const project = (db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(s.id) as Any).project_id;
    /** Inserts one row, filling every other required column with a placeholder. */
    const put = (table: string, values: Any) => {
      const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Any[]).filter(
        (column) => column.name in values || (column.notnull && column.dflt_value === null),
      );
      const filled = columns.map((column) => {
        if (column.name in values) return values[column.name];
        if (column.name === "project_id") return project;
        if (column.name === "session_id") return s.id;
        if (column.name.endsWith("_at")) return AT;
        return column.type === "INTEGER" ? 0 : `${table}-${column.name}-${values.id}`;
      });
      db.prepare(
        `INSERT INTO ${table} (${columns.map((column) => column.name)}) VALUES (${columns.map(() => "?")})`,
      ).run(...filled);
    };
    const json = JSON.stringify;
    put("outstanding_cleanup_request_items", { id: "item", source_session_id: s.id, text: "plain" });
    put("session_work_summary_updates", {
      id: "u",
      resulting_work_summary_json: json({ nextSteps: stored }),
    });
    put("session_verification_updates", { id: "v", previous_json: json({ status: "passed", gaps: stored }) });
    put("work_events", { id: "e", details_json: json({ field: "x", previous: text }) });
    put("session_diagrams", { id: "m", kind: "mermaid", source: `flowchart LR\n A["${text}"]` });
    put("session_diagrams", {
      id: "a",
      kind: "architecture",
      source: json({ nodes: [{ id: "n", label: text }] }),
    });
    put("agent_review_request_items", {
      request_id: "r",
      source_session_id: s.id,
      item_kind: "decision",
      reason: text,
    });
    put("outstanding_cleanup_proposals", { id: "p", request_item_id: "item", reason: text });
    db.close();
    w.hide(s, "nextSteps", items);

    const reader = new DatabaseSync(w.dbPath, { readOnly: true });
    const cells = [
      ["session_work_summary_updates", "resulting_work_summary_json", "id = 'u'"],
      ["session_verification_updates", "previous_json", "id = 'v'"],
      ["work_events", "details_json", "id = 'e'"],
      ["session_diagrams", "source", "id = 'm'"],
      ["session_diagrams", "source", "id = 'a'"],
      ["agent_review_request_items", "reason", "request_id = 'r'"],
      ["outstanding_cleanup_proposals", "reason", "id = 'p'"],
    ] as const;
    for (const [table, column, where] of cells) {
      const value = (reader.prepare(`SELECT ${column} AS value FROM ${table} WHERE ${where}`).get() as Any)
        .value as string;
      expect([table, value.match(/vault|tango|MIDWORD|kilo/g)]).toEqual([table, null]);
      expect([table, value.includes(MARK)]).toEqual([table, true]);
    }
    reader.close();
    w.store.close();
  });

  it.each([
    ["the whole block", [`Authorization: Bearer ${secret()}<private></private>`]],
    ["a part of a block across items", [`Authorization: Bearer ${secret()}<private>`, "tango words</private>"]],
  ])("leaves an unrelated credential marker alone when %s is nothing but that marker", (_name, items) => {
    const w = world();
    const s = w.complete({ nextSteps: items });
    const row = "unrelated Authorization: Bearer [REDACTED:environment_secret]";
    const read = w.history("outstanding_cleanup_request_items", s.id, [row]);
    w.hide(s, "nextSteps", items);
    expect(read()).toEqual([row]);
    w.store.close();
  });

  it("two copies that cross where they share a marker are hidden under one, with no word left", () => {
    const w = world();
    const items = [
      `Authorization: Bearer ${secret()}<private> tango words</private>`,
      `<private>Authorization: Bearer ${secret()}</private>`,
    ];
    const s = w.complete({ nextSteps: items });
    const row = `<private>Authorization: Bearer [REDACTED:environment_secret] tango words</private>`;
    const read = w.history("outstanding_cleanup_request_items", s.id, [row]);
    const blocks = privateBlocksOf(listTextOf(items));
    const done = w.store.updateSessionWorkSummary(
      {
        sessionId: s.id,
        idempotencyKey: "hide",
        mode: "patch",
        workSummary: { nextSteps: items },
        privateSelection: {
          baseVersion: s.writeRevision,
          blocks: blocks.map((block) => ({ field: "workSummary.nextSteps", ...block })),
        },
      } as never,
      "web",
    ) as Any;
    expect(done.outcome).toBe("work_summary_updated");
    expect(read()).toEqual([MARK]);
    w.store.close();
  });
});
