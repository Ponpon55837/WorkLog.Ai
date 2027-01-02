// Write bounds (#735) where one write rewrites another row: a marker is longer than a short private block, so hiding many
// copies makes the row that holds them larger. Synthetic data only.
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { finalizeSessionInputSchema } from "../../packages/schema/src/index.js";
import {
  DatabaseRedactionError,
  redactDatabase,
  StoredValueTooLargeError,
  WorkIntelligenceStore,
  type PrivateBlockCleanupScope,
} from "../../packages/storage/src/index.js";
import { copyRows, type Fixture, fixture } from "../helpers/repro-fixture.js";
import { contentOf, finalizeInput, oracle, textOf, V } from "../helpers/write-bounds.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const BLOCK = "<private>a</private>";
const MARK = "[REDACTED:private_block]";
const COPIES = 95_000;
const GROWN = JSON.stringify({ log: MARK.repeat(COPIES) }).length;

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function finalize(f: Fixture, root: string, more: object = {}) {
  const result = f.store.finalizeSession(finalizeSessionInputSchema.parse(finalizeInput(root, "k", more)) as never);
  return (result as unknown as { session: { id: string; writeRevision: string } }).session;
}

/** A Session with an event of many copies, as an import stores one. */
function world(more: object = {}, details: object = { log: BLOCK.repeat(COPIES) }) {
  const f = fixture({ onDisk: true });
  const { root, id: projectId } = f.project("copies");
  const event = { type: "note", summary: "E", details: { log: "x" } };
  const { id } = finalize(f, root, { events: [event], ...more });
  f.db.prepare("UPDATE work_events SET details_json = ? WHERE type = 'note'").run(JSON.stringify(details));
  const revision = () => (f.store.getSessionById(id) as { writeRevision: string }).writeRevision;
  return { f, root, projectId, id, revision };
}

function refusalOf(write: () => unknown): unknown {
  try {
    write();
  } catch (error) {
    return error;
  }
  throw new Error("The write was stored.");
}

const exports = (f: Fixture) => {
  const directory = makeTemporaryDirectory("bounds-copies-");
  directories.push(directory);
  f.store.writeProjectDataExport(everyProject(f.store), join(directory, "export.json"));
};
const selection = (baseVersion: string, field: string) => ({
  baseVersion,
  blocks: [{ field, start: 0, end: BLOCK.length }],
});

type World = ReturnType<typeof world>;

const addEvidence = (w: World, columns: Record<string, string>) =>
  copyRows(w.f.db, "evidence", {
    id: "e",
    session_id: w.id,
    project_id: w.projectId,
    captured_at: "2026-03-01T00:00:00.000Z",
    kind: "test",
    reference: "r",
    ...columns,
  })({});

const sections = { scope: [], decisions: [], verification: [], nextSteps: [] };
/** Each write that hides copies, saving `text` with its block hidden, or as it is when `hide` is false. */
const WRITES: Record<string, (w: World, text: string, hide: boolean) => unknown> = {
  "the summary": ({ f, id, revision }, summary, hide) =>
    f.store.updateSessionSummary({
      sessionId: id,
      idempotencyKey: "w",
      mode: "replace",
      summary,
      ...(hide ? { privateSelection: selection(revision(), "summary") } : {}),
    } as never),
  "the work summary": ({ f, id, revision }, text, hide) =>
    f.store.updateSessionWorkSummary(
      {
        sessionId: id,
        idempotencyKey: "w",
        workSummary: { ...sections, outcomes: [text] },
        ...(hide ? { privateSelection: selection(revision(), "workSummary.outcomes") } : {}),
      } as never,
      "web",
    ),
  "a Web save": ({ f, id, revision }, summary, hide) =>
    f.store.saveSessionEdits(
      {
        sessionId: id,
        idempotencyKey: "w",
        baseVersion: revision(),
        summary,
        ...(hide ? { privateBlocks: selection("", "summary").blocks } : {}),
      } as never,
      "web",
    ),
  "a finalize that completes a start record": ({ f, root, revision }, summary, hide) =>
    finalize(f, root, { summary, ...(hide ? { privateSelection: selection(revision(), "summary") } : {}) }),
};

describe("write bounds: copies hidden in other rows", () => {
  it.each(Object.keys(WRITES))(
    "%s refuses to take another row over the limit, and works without the passage",
    (name) => {
      const write = WRITES[name]!;
      const start = name.startsWith("a finalize");
      const w = world(start ? { verification: { status: "in_progress" } } : {});
      // Completing a start record replaces its events; its evidence stays.
      if (start) addEvidence(w, { summary: BLOCK.repeat(COPIES) });
      const [field, size] = start ? ["evidence.summary", MARK.length * COPIES] : ["work_events.details_json", GROWN];
      const before = contentOf(w.f);
      const error = refusalOf(() => write(w, `${BLOCK} rest`, true)) as StoredValueTooLargeError;
      expect(error).toBeInstanceOf(StoredValueTooLargeError);
      expect(error).toMatchObject({
        field,
        excess: { limit: "length", size, max: V },
      });
      expect(error.held).toBeLessThan(V);
      expect(error.message).toContain("Take the passage out of the text you save");
      expect(error.describe("zh-TW")).toContain("請從要保存的內容刪掉那一段（不要用隱藏），再送一次。");
      expect(contentOf(w.f)).toBe(before);
      exports(w.f);

      write(w, "rest", false);
      expect(JSON.stringify(w.f.store.getSessionById(w.id))).toContain("rest");
      expect(oracle(w.f.store.exportProjectData(everyProject(w.f.store)))).toEqual([]);
      exports(w.f);
    },
  );

  it("hides copies that fit, and copies in a row already over a limit that the marker makes smaller", () => {
    const long = `<private>${"b".repeat(40)}</private>`;
    const w = world({}, { log: `${long.repeat(3)}${"w".repeat(V)}` });
    w.f.store.updateSessionSummary({
      sessionId: w.id,
      idempotencyKey: "w",
      mode: "replace",
      summary: `${long} rest`,
      privateSelection: { baseVersion: w.revision(), blocks: [{ field: "summary", start: 0, end: long.length }] },
    } as never);
    const { details } = w.f.db.prepare("SELECT details_json AS details FROM work_events WHERE type = 'note'").get() as {
      details: string;
    };
    expect(details).not.toContain("bbbb");
    expect(details).toContain(MARK.repeat(3));
  });

  it("measures the whole row, where every value fits", () => {
    const w = world();
    const long = textOf("\u0001", V);
    addEvidence(w, {
      kind: long,
      reference: long,
      summary: BLOCK.repeat(80_000),
      void_reason: textOf("\u0001", 1_300_000),
    });
    w.f.db.prepare("UPDATE work_events SET details_json = '{}'").run();
    exports(w.f);
    const error = refusalOf(() => WRITES["the summary"]!(w, `${BLOCK} rest`, true)) as StoredValueTooLargeError;
    expect(error).toMatchObject({ field: "evidence", held: undefined, excess: { limit: "bytes" } });
  });
});

describe("write bounds: a cleanup of private blocks", () => {
  /** A closed database: a Session whose event would grow past the limit, and one whose summary holds a block. */
  function closed() {
    const directory = makeTemporaryDirectory("bounds-cleanup-");
    directories.push(directory);
    const databasePath = join(directory, "test.sqlite");
    const open = <T>(use: (store: WorkIntelligenceStore, db: DatabaseSync) => T): T => {
      const store = new WorkIntelligenceStore(databasePath, { backup: { directory: join(directory, "backups") } });
      try {
        return use(store, (store as unknown as { db: DatabaseSync }).db);
      } finally {
        store.close();
      }
    };
    const ids = open((store, db) => {
      store.updateProject(store.addProject("P", directory).id, { status: "tracked" });
      const events = [{ type: "note", summary: "E", details: { log: "x" } }];
      const add = (idempotencyKey: string, more: object) =>
        (
          store.finalizeSession({ ...finalizeInput(directory, idempotencyKey), ...more } as never) as unknown as {
            session: { id: string };
          }
        ).session.id;
      const [large, small] = [add("large", { events }), add("small", {})];
      db.prepare("UPDATE work_events SET details_json = ? WHERE type = 'note'").run(
        JSON.stringify({ log: BLOCK.repeat(COPIES) }),
      );
      db.prepare("UPDATE sessions SET summary = ?").run(`${BLOCK} rest`);
      return { large, small };
    });
    const run = (apply: boolean, privateBlocks: PrivateBlockCleanupScope = { all: true }) =>
      redactDatabase({ databasePath, apply, privateBlocks, backup: { directory: join(directory, "backups") } });
    const summaries = () => open((_, db) => db.prepare("SELECT summary FROM sessions").all());
    return { ...ids, open, run, summaries };
  }

  it("stops before anything is stored, preview and run alike, and names the record", () => {
    const w = closed();
    const before = w.summaries();
    for (const apply of [false, true]) {
      const error = refusalOf(() => w.run(apply)) as DatabaseRedactionError;
      expect(error).toBeInstanceOf(DatabaseRedactionError);
      expect(error.code).toBe("PRIVATE_BLOCK_TOO_LARGE");
      const size = GROWN.toLocaleString("en-US");
      expect(error.message).toContain("有 1 筆記錄換成標記後會超過");
      expect(error.message).toContain(
        `- 工作記錄 ${w.large}，work_events.details_json：${size} 字元（上限 2,000,000）`,
      );
      expect(w.summaries()).toEqual(before);
    }
    // A scope without that record is cleaned meanwhile.
    expect(w.run(true, { sessionId: w.small }).mode).toBe("applied");
    // What the message asks for: the record is deleted, and the same command leaves no block.
    w.open((store) => {
      store.setSessionVoid({ sessionId: w.large, voided: true, reason: "Too large to clean." });
      store.deleteSession(w.large);
    });
    expect(w.run(true).mode).toBe("applied");
    expect(w.summaries()).toEqual([{ summary: `${MARK} rest` }]);
  });

  it("names 20 records and counts the rest", () => {
    const w = closed();
    w.open((_, db) => {
      const row = db
        .prepare("SELECT id, session_id, type, summary, details_json, occurred_at FROM work_events WHERE type = 'note'")
        .get();
      const add = copyRows(db, "work_events", row as Record<string, unknown>);
      for (let index = 0; index < 22; index += 1) add({ id: `copy-${index}` });
    });
    const { message } = refusalOf(() => w.run(false)) as Error;
    expect(message.match(/^- 工作記錄 /gm)).toHaveLength(20);
    expect(message).toContain("- 另有 3 筆");
  }, 60_000);

  it("leaves a plain redaction, which adds nothing an export does not, as it was", () => {
    const w = closed();
    w.open((_, db) =>
      db
        .prepare("UPDATE work_events SET details_json = ? WHERE type = 'note'")
        .run(JSON.stringify({ log: "cookie:a=\n".repeat(130_000) })),
    );
    expect(w.run(true, { sessionId: w.large }).mode).toBe("applied");
  });
});
