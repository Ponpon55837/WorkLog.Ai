// adv-675 part 7 (M-2, D-K1): the explicit cleanup of blocks old records still hold as text. Synthetic data only.
// A stored text read back later hides no block (A = ∅). The cleanup is the one exception, and it is a command the
// user runs with a scope: cleanup(x) = E(x) with the whole of x authorised, for the fields the scope names, and
// nothing else changes.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseRedactionError, redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { redactJsonText, redactStoredText, redactText } from "../../packages/storage/src/secret-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { glueFragments, seededRandom } from "../storage/fixtures/redaction-fragments.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Any = Record<string, any>;
const PB = "[REDACTED:private_block]";
const LEGACY = "Legacy <private>vault phrase tango-7741</private> and <private>second kilo-2290</private> tail";
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Two projects; Sessions a1, a2 (project A) and b1 (project B), each holding the legacy text in summary and title. */
function legacyDatabase() {
  const directory = makeTemporaryDirectory("adv675-cleanup-");
  directories.push(directory);
  const databasePath = join(directory, "test.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  const ids: Record<string, string> = {};
  const projects: Record<string, string> = {};
  for (const [name, project, completedAt] of [
    ["a1", "A", "2030-01-01T00:00:00.000Z"],
    ["a2", "A", "2031-06-01T00:00:00.000Z"],
    ["b1", "B", "2030-01-01T00:00:00.000Z"],
  ] as const) {
    const root = join(directory, project);
    if (!projects[project]) {
      const made = store.addProject(project, root);
      store.updateProject(made.id, { status: "tracked" });
      projects[project] = made.id;
    }
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: name,
      title: name,
      summary: `${name} summary.`,
      completedAt,
      workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: ["Next"] },
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
    } as never) as Any;
    ids[name] = result.session.id;
  }
  store.close();
  // As a database of an older version holds it: the block is text in the row.
  const seed = new DatabaseSync(databasePath);
  seed
    .prepare(
      "UPDATE sessions SET summary = ?, title = ?, work_summary_json = json_set(work_summary_json, '$.outcomes[0]', ?)",
    )
    .run(LEGACY, `T ${LEGACY}`, LEGACY);
  seed.prepare("UPDATE outstanding_items SET text = ?").run(LEGACY);
  seed.close();
  const rows = () => {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      return Object.fromEntries(
        Object.entries(ids).map(([name, id]) => [
          name,
          {
            ...(db
              .prepare("SELECT title, summary, work_summary_json, change_seq FROM sessions WHERE id = ?")
              .get(id) as Any),
            items: db.prepare("SELECT text FROM outstanding_items WHERE source_session_id = ? ORDER BY id").all(id),
          },
        ]),
      ) as Record<string, Any>;
    } finally {
      db.close();
    }
  };
  const backup = { directory: join(directory, "backups") };
  return { databasePath, ids, projects, rows, backup, directory };
}

describe("M-2: the cleanup is explicit, previewable and scoped", () => {
  it("the general re-read hides no block; without a scope the cleanup does not run", () => {
    const f = legacyDatabase();
    const before = JSON.stringify(f.rows());
    const plain = redactDatabase({ databasePath: f.databasePath, apply: true, backup: f.backup });
    expect(plain.redactions.byKind.private_block ?? 0).toBe(0);
    expect(plain.privateBlocks).toBeUndefined();
    expect(JSON.stringify(f.rows())).toBe(before);
    for (const apply of [false, true]) {
      const made = readdirSync(f.backup.directory).length;
      let caught: unknown;
      try {
        redactDatabase({ databasePath: f.databasePath, apply, backup: f.backup, privateBlocks: {} });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(DatabaseRedactionError);
      expect((caught as DatabaseRedactionError).code).toBe("PRIVATE_BLOCK_SCOPE_INVALID");
      // Refused before the backup.
      expect(readdirSync(f.backup.directory).length).toBe(made);
    }
    expect(() =>
      redactDatabase({ databasePath: f.databasePath, privateBlocks: { fields: ["sessions.nope"] } }),
    ).toThrow(DatabaseRedactionError);
    expect(() =>
      redactDatabase({ databasePath: f.databasePath, privateBlocks: { all: true, sessionId: f.ids.a1! } }),
    ).toThrow(DatabaseRedactionError);
    expect(JSON.stringify(f.rows())).toBe(before);
  });

  it("the preview names Session, field and block count, holds no text, and writes nothing", () => {
    const f = legacyDatabase();
    const before = JSON.stringify(f.rows());
    const preview = redactDatabase({ databasePath: f.databasePath, privateBlocks: { sessionId: f.ids.a1! } });
    expect(preview.mode).toBe("dry_run");
    expect(preview.privateBlocks).toEqual([
      { sessionId: f.ids.a1, field: "outstanding_items.text", rows: 1, blocks: 2 },
      { sessionId: f.ids.a1, field: "sessions.summary", rows: 1, blocks: 2 },
      { sessionId: f.ids.a1, field: "sessions.title", rows: 1, blocks: 2 },
      { sessionId: f.ids.a1, field: "sessions.work_summary_json", rows: 1, blocks: 2 },
    ]);
    expect(JSON.stringify(preview)).not.toMatch(/tango|kilo|vault/);
    expect(JSON.stringify(f.rows())).toBe(before);
  });

  it("apply hides what the preview counted, only in the scope, after a backup; the Session's version moves; again is nothing", () => {
    const f = legacyDatabase();
    const before = f.rows();
    const scope = { sessionId: f.ids.a1!, fields: ["sessions.summary", "sessions.work_summary_json"] };
    const preview = redactDatabase({ databasePath: f.databasePath, privateBlocks: scope });
    const applied = redactDatabase({
      databasePath: f.databasePath,
      apply: true,
      backup: f.backup,
      privateBlocks: scope,
    });
    expect(applied.privateBlocks).toEqual(preview.privateBlocks);
    expect(applied.backupFileName).toBeTruthy();
    const now = f.rows();
    expect(now.a1!.summary).toBe(`Legacy ${PB} and ${PB} tail`);
    expect(JSON.parse(now.a1!.work_summary_json).outcomes[0]).toBe(`Legacy ${PB} and ${PB} tail`);
    // Named neither by field nor by Session: as they were.
    expect(now.a1!.title).toBe(before.a1!.title);
    expect(now.a1!.items).toEqual(before.a1!.items);
    expect(now.a2).toEqual(before.a2);
    expect(now.b1).toEqual(before.b1);
    // A selection made against the Session before the cleanup no longer holds.
    expect(now.a1!.change_seq).toBeGreaterThan(before.a1!.change_seq);
    const again = redactDatabase({ databasePath: f.databasePath, apply: true, backup: f.backup, privateBlocks: scope });
    expect(again.privateBlocks).toEqual([]);
    expect(again.redactions.total).toBe(0);
    expect(f.rows()).toEqual(now);
  });

  it("a project, a date and --all each name their own rows", () => {
    const hiddenIn = (scope: (f: ReturnType<typeof legacyDatabase>) => Any) => {
      const f = legacyDatabase();
      redactDatabase({ databasePath: f.databasePath, apply: true, backup: f.backup, privateBlocks: scope(f) });
      const rows = f.rows();
      return Object.keys(rows)
        .filter((name) => !String(rows[name]!.summary).includes("tango"))
        .join(",");
    };
    expect(hiddenIn((f: Any) => ({ projectId: f.projects.A }))).toBe("a1,a2");
    expect(hiddenIn(() => ({ completedBefore: "2031-01-01T00:00:00.000Z" }))).toBe("a1,b1");
    expect(hiddenIn((f: Any) => ({ projectId: f.projects.A, completedBefore: "2031-01-01T00:00:00.000Z" }))).toBe("a1");
    expect(hiddenIn(() => ({ all: true }))).toBe("a1,a2,b1");
    expect(hiddenIn(() => ({ fields: ["sessions.title"] }))).toBe("");
  });

  it("formula: a cleaned field is the field read whole as a new text; a marker is never turned back", () => {
    const random = seededRandom(675);
    let withBlocks = 0;
    for (let index = 0; index < 600; index += 1) {
      let text = glueFragments(random, 3);
      if (random() < 0.7) {
        const a = Math.floor(random() * (text.length + 1));
        const b = Math.floor(random() * (text.length + 1));
        text = `${text.slice(0, Math.min(a, b))}<private>${text.slice(Math.min(a, b), Math.max(a, b))}</private>${text.slice(Math.max(a, b))}`;
      }
      const cleaned = redactStoredText(text, undefined, true);
      expect(cleaned.value).toBe(redactText(text).value);
      if (cleaned.value !== redactStoredText(text).value) withBlocks += 1;
      // Idempotent, and the general re-read of the result changes nothing.
      expect(redactStoredText(cleaned.value, undefined, true).value).toBe(cleaned.value);
      expect(redactStoredText(cleaned.value).value).toBe(cleaned.value);
      const json = JSON.stringify({ outcomes: [text, "plain"], n: 1 });
      const cleanedJson = redactJsonText(json, undefined, true).value;
      expect(JSON.parse(cleanedJson).outcomes[0]).not.toMatch(/<private>[^]*<\/private>/i);
      expect(redactJsonText(cleanedJson, undefined, true).value).toBe(cleanedJson);
    }
    expect(withBlocks).toBeGreaterThan(100);
  });
});
