// The first count of a row that changed before changes were counted (`vv`, #659): two computers with one content give it
// one code, so a later change on either is known to follow it; two contents share no code, so their order is unknown.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_EXPORT_COLUMNS,
  VERSIONED_TABLES,
  type ProjectDataExport,
  type ProjectDataRow,
  type VersionedTable,
} from "../../packages/core/src/index.js";
import { hideSessionCopies, redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { drawnByPlace } from "../../packages/storage/src/finalize-drawings.js";
import { listedOrigins, sessionParts, storedSessionParts } from "../../packages/storage/src/session-content.js";
import { firstVersion } from "../../packages/storage/src/first-versions.js";
import { verdictOf } from "../../packages/storage/src/project-data-row-verdict.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { exportOf17 } from "../helpers/export-of-17.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { copySample } from "../helpers/sample-copy.js";

const sampleOf = (schema: number) => join(import.meta.dirname, `../fixtures/upgrade/schema-${schema}.sqlite`);

const stores: WorkIntelligenceStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

interface Computer {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  roots: ReadonlyMap<string, string>;
}

/** The released database, changed as an older version would (`edit`), then opened by this one. */
function upgraded(edit?: (db: DatabaseSync) => void, schema = 46): Computer {
  const { databasePath, roots } = copySample(sampleOf(schema));
  if (edit) {
    const db = new DatabaseSync(databasePath);
    edit(db);
    db.close();
  }
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  for (const { id } of store.listProjects()) store.updateProject(id, { status: "tracked" });
  return { store, db: store.databaseHandle, roots };
}

const fileOf = ({ store }: Computer) => store.exportProjectData(everyProject(store));

function bring(to: Computer, from: Computer, path: ImportPath, bundle: ProjectDataExport = fileOf(from)) {
  const remap = [...from.roots].map(([recorded, root]) => ({ from: root, to: to.roots.get(recorded)! }));
  const result = importThrough(path, to.store, bundle, { remap, strategy: "newer-wins" });
  for (const { id } of to.store.listProjects()) to.store.updateProject(id, { status: "tracked" });
  return result;
}

const versionsOf = (db: DatabaseSync) =>
  Object.fromEntries(
    VERSIONED_TABLES.map((table) => [table, db.prepare(`SELECT id, vv FROM ${table} ORDER BY id`).all()]),
  );
const codeOf = (db: DatabaseSync, table: string, id: string) =>
  String(db.prepare(`SELECT vv FROM ${table} WHERE id = ?`).get(id)!.vv);
const firstId = (db: DatabaseSync, table: string) =>
  String(db.prepare(`SELECT id FROM ${table} ORDER BY id LIMIT 1`).get()!.id);
const titleOf = ({ db }: Computer, id: string) => db.prepare("SELECT title FROM sessions WHERE id = ?").get(id)!.title;

describe("two computers that upgrade with the same rows", () => {
  it("give each row the same count, and none under their own code", () => {
    const [a, b] = [upgraded(), upgraded()];
    const versions = versionsOf(a.db);
    expect(versionsOf(b.db)).toEqual(versions);
    const author = String(a.db.prepare("SELECT author FROM change_revisions").get()!.author);
    const counted = Object.values(versions).flat() as Array<{ vv: string }>;
    expect(counted.length).toBeGreaterThan(20);
    for (const { vv } of counted) {
      expect(vv).toMatch(/^\{"~[\w-]{11}":1\}$/);
      expect(vv).not.toContain(author);
    }
    expect(new Set(counted.map(({ vv }) => vv)).size).toBe(counted.length);
  });

  it.each(IMPORT_PATHS)("take every later change of the other where only one side ever imports (%s)", (path) => {
    const [a, b] = [upgraded(), upgraded()];
    const sessionId = firstId(a.db, "sessions");
    const evidenceId = firstId(a.db, "evidence");
    expect(bring(b, a, path).conflictDetails).toEqual([]);
    for (const round of [1, 2, 3]) {
      a.store.updateSessionTitle({ sessionId, title: `Round ${round}` });
      a.store.setEvidenceVoid({ evidenceId, voided: round % 2 === 1, reason: "Synthetic." });
      expect(bring(b, a, path).conflictDetails).toEqual([]);
      expect(titleOf(b, sessionId)).toBe(`Round ${round}`);
      expect(b.db.prepare("SELECT voided_at IS NOT NULL AS voided FROM evidence WHERE id = ?").get(evidenceId)).toEqual(
        {
          voided: round % 2,
        },
      );
    }
  });
});

describe("rows that differed before the upgrade", () => {
  it.each(IMPORT_PATHS)("are listed with their order unknown, and each side keeps its own (%s)", (path) => {
    const title = (text: string, at: string) => (db: DatabaseSync) =>
      db
        .prepare("UPDATE sessions SET title = ?, updated_at = ?, content_updated_at = ? WHERE id = ?")
        .run(text, at, at, firstId(db, "sessions"));
    const a = upgraded(title("Said on A", "2026-12-20T00:00:00.000Z"));
    const b = upgraded(title("Said on B", "2026-12-21T00:00:00.000Z"));
    const id = firstId(a.db, "sessions");
    for (const [to, from] of [
      [b, a],
      [a, b],
      [b, a],
    ] as const) {
      expect(bring(to, from, path).conflictDetails).toMatchObject([
        {
          table: "sessions",
          id,
          category: "order_unknown",
          reason: expect.stringContaining("升級到 1.8.0 之前就不同"),
        },
      ]);
    }
    expect([titleOf(a, id), titleOf(b, id)]).toEqual(["Said on A", "Said on B"]);
  });

  it("are not one version where one says again what it said before, dated later", () => {
    const evidence = (at: string) => (db: DatabaseSync) =>
      db.prepare("UPDATE evidence SET state_changed_at = ? WHERE id = ?").run(at, firstId(db, "evidence"));
    const [once, again] = [upgraded(), upgraded(evidence("2026-12-20T00:00:00.000Z"))];
    const id = firstId(once.db, "evidence");
    expect(codeOf(again.db, "evidence", id)).not.toBe(codeOf(once.db, "evidence", id));
  });

  it("are two of a Session that says again what it said before: only its time tells that 1.7 changed it back", () => {
    const touched = upgraded((db) => db.exec("UPDATE sessions SET updated_at = '2026-12-20T00:00:00.000Z'"));
    const id = firstId(touched.db, "sessions");
    expect(codeOf(touched.db, "sessions", id)).not.toBe(codeOf(upgraded().db, "sessions", id));
  });
});

// As every version stores it: read by the schema, with the lists a caller left out.
const DRAWING = { version: 1, nodes: [{ id: "n", label: "Valve" }], edges: [], groups: [], paths: [] };
/** Gives the first Session a diagram in the place 1.7 stores the first one of a finalize in. */
const finalizedWith = (title: string) => (db: DatabaseSync) =>
  db
    .prepare(
      `INSERT INTO session_diagrams (id, project_id, session_id, idempotency_key, title, kind, format_version, source, created_at)
       SELECT ?, project_id, id, idempotency_key || ':diagram:0', ?, 'architecture', 1, ?, '2026-12-01T00:00:00.000Z'
       FROM sessions WHERE id = ?`,
    )
    .run("00000000-0000-4000-8000-00000000d1a6", title, JSON.stringify(DRAWING), firstId(db, "sessions"));

describe("a Session finalized with another diagram in 1.7, its text the same", () => {
  it.each(IMPORT_PATHS.flatMap((path) => [[path, "upgraded"] as const, [path, "a 1.7 file"] as const]))(
    "is listed on both computers, and neither diagram is taken (%s, %s)",
    (path, from) => {
      const files: ProjectDataExport[] = [];
      const [a, b] = ["Drawn on A", "Drawn on B"].map((title) =>
        upgraded((db) => {
          finalizedWith(title)(db);
          files.push(exportOf17(db));
        }),
      ) as [Computer, Computer];
      const id = firstId(a.db, "sessions");
      expect(codeOf(a.db, "sessions", id)).not.toBe(codeOf(b.db, "sessions", id));
      for (const [to, sender, file] of [
        [b, a, files[0]],
        [a, b, files[1]],
        [b, a, files[0]],
      ] as const) {
        const { conflictDetails } = bring(to, sender, path, from === "upgraded" ? undefined : file);
        expect(conflictDetails).toMatchObject([{ table: "sessions", id, category: "order_unknown" }]);
      }
      const drawn = ({ db }: Computer) => db.prepare("SELECT title FROM session_diagrams").all();
      expect([drawn(a), drawn(b)]).toEqual([[{ title: "Drawn on A" }], [{ title: "Drawn on B" }]]);
    },
  );

  it("is listed where one computer had voided the diagram", () => {
    const [a, b] = [false, true].map((voided) =>
      upgraded((db) => {
        finalizedWith("Valve")(db);
        if (voided) db.exec("UPDATE session_diagrams SET voided_at = created_at, void_reason = 'R'");
      }),
    ) as [Computer, Computer];
    expect(bring(b, a, "bundle").conflictDetails).toMatchObject([
      { table: "sessions", id: firstId(a.db, "sessions"), category: "order_unknown" },
    ]);
  });

  it("has one count on both computers where the diagram is the same", () => {
    const [a, b] = [upgraded(finalizedWith("Valve")), upgraded(finalizedWith("Valve"))];
    expect(versionsOf(a.db)).toEqual(versionsOf(b.db));
    expect(codeOf(a.db, "sessions", firstId(a.db, "sessions"))).not.toBe(
      codeOf(upgraded().db, "sessions", firstId(a.db, "sessions")),
    );
  });
});

describe("a backup from before the upgrade", () => {
  it.each(IMPORT_PATHS)("restored, upgraded and changed is listed against what was changed since (%s)", (path) => {
    const [a, b] = [upgraded(), upgraded()];
    const sessionId = firstId(a.db, "sessions");
    a.store.updateSessionTitle({ sessionId, title: "Before the restore" });
    expect(bring(b, a, path).conflictDetails).toEqual([]);
    const restored = upgraded();
    // Unchanged, the restored copy is an earlier version: the other computer's is taken, and nothing of it goes back.
    expect(bring(b, restored, path).conflictDetails).toEqual([]);
    expect(titleOf(b, sessionId)).toBe("Before the restore");
    restored.store.updateSessionTitle({ sessionId, title: "After the restore" });
    for (const [to, from] of [
      [b, restored],
      [restored, b],
    ] as const) {
      expect(bring(to, from, path).conflictDetails).toMatchObject([
        { table: "sessions", id: sessionId, category: "both_changed" },
      ]);
    }
    expect([titleOf(b, sessionId), titleOf(restored, sessionId)]).toEqual(["Before the restore", "After the restore"]);
  });
});

describe("two first counts of one content", () => {
  it.each(IMPORT_PATHS)("both stay, and a later change is then known to follow it (%s)", (path) => {
    // The same state with another time: 1.7 may have voided and restored it, and nothing is left to choose.
    const [a, b] = ["2026-12-20T00:00:00.000Z", "2026-12-21T00:00:00.000Z"].map((at) =>
      upgraded((db) => db.prepare("UPDATE evidence SET state_changed_at = ?").run(at)),
    ) as [Computer, Computer];
    const evidenceId = firstId(a.db, "evidence");
    const [ours, theirs] = [a, b].map(({ db }) => codeOf(db, "evidence", evidenceId));
    expect(ours).not.toBe(theirs);
    a.store.setEvidenceVoid({ evidenceId, voided: true, reason: "Synthetic." });
    a.store.setEvidenceVoid({ evidenceId, voided: false, reason: "Synthetic." });
    expect(bring(a, b, path).conflictDetails).toEqual([]);
    const author = String(a.db.prepare("SELECT author FROM change_revisions").get()!.author);
    expect(JSON.parse(codeOf(a.db, "evidence", evidenceId))).toEqual({
      ...(JSON.parse(ours!) as object),
      ...(JSON.parse(theirs!) as object),
      [author]: 2,
    });
    a.store.setEvidenceVoid({ evidenceId, voided: true, reason: "Synthetic." });
    expect(bring(b, a, path).conflictDetails).toEqual([]);
    expect(b.db.prepare("SELECT voided_at IS NOT NULL AS voided FROM evidence").all()).toEqual([{ voided: 1 }]);
    const before = versionsOf(b.db);
    expect(bring(b, a, path).conflictDetails).toEqual([]);
    expect(versionsOf(b.db)).toEqual(before);
  });

  it.each(IMPORT_PATHS)(
    "stay both and count one more where the contents differ, though the rule of links kept one (%s)",
    (path) => {
      // In 1.7 a person set the link on A; on B it is the one a finalize made.
      const [a, b] = [upgraded((db) => db.exec("UPDATE session_links SET source = 'web'")), upgraded()];
      const linkId = firstId(a.db, "session_links");
      const [set, made] = [a, b].map(({ db }) => codeOf(db, "session_links", linkId));
      expect(bring(a, b, path).conflictDetails).toEqual([]);
      const author = String(a.db.prepare("SELECT author FROM change_revisions").get()!.author);
      expect(JSON.parse(codeOf(a.db, "session_links", linkId))).toEqual({
        ...(JSON.parse(set!) as object),
        ...(JSON.parse(made!) as object),
        [author]: 1,
      });
      const { session_id: sessionId, related_session_id: relatedSessionId } = b.db
        .prepare("SELECT session_id, related_session_id FROM session_links")
        .get() as { session_id: string; related_session_id: string };
      b.store.linkSessions({ sessionId, relatedSessionId, relation: "continues", linked: true }, "web");
      // B never saw what was set on A.
      expect(bring(a, b, path).conflictDetails).toMatchObject([{ table: "session_links", category: "both_changed" }]);
    },
  );
});

describe("what the first count is made from", () => {
  it.each(IMPORT_PATHS)("is the same on two computers once one took the other's rows (%s)", (path) => {
    const a = upgraded(finalizedWith("Valve"));
    const store = new WorkIntelligenceStore(join(copySample(sampleOf(46)).directory, "new.sqlite"));
    stores.push(store);
    expect(importThrough(path, store, fileOf(a)).conflictDetails).toEqual([]);
    const made = (db: DatabaseSync) =>
      Object.fromEntries(
        VERSIONED_TABLES.map((table) => [
          table,
          (db.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as ProjectDataRow[]).map((row) =>
            firstVersion(table, row, table === "sessions" ? storedSessionParts(db, String(row.id), row) : undefined),
          ),
        ]),
      );
    const [there, here] = [made(store.databaseHandle), made(a.db)];
    expect(there).toEqual(here);
    expect(Object.values(here).every((codes) => codes.length > 0)).toBe(true);
    // The addresses of the Sessions differ: none of this is made from them.
    const keys = (db: DatabaseSync) => db.prepare("SELECT idempotency_key FROM sessions ORDER BY id").all();
    expect(keys(store.databaseHandle)).not.toEqual(keys(a.db));
  });
});

describe("a masked row", () => {
  // Built at run time, so that no complete token sits in the source.
  const token = `ghp_${"D".repeat(36)}`;

  it("keeps no count made from what it said before, nor does the Session of a masked diagram", () => {
    const { databasePath } = copySample(sampleOf(46));
    const raw = new DatabaseSync(databasePath);
    finalizedWith("Valve")(raw);
    raw.close();
    new WorkIntelligenceStore(databasePath).close();
    const db = new DatabaseSync(databasePath);
    db.prepare("UPDATE session_diagrams SET title = ?").run(`Valve ${token}`);
    db.prepare("UPDATE knowledge SET body = ? WHERE id = ?").run(`Body ${token}`, firstId(db, "knowledge"));
    const before = versionsOf(db);
    db.close();
    redactDatabase({ databasePath, apply: true, backup: { directory: `${databasePath}-kept` } });
    const after = new DatabaseSync(databasePath);
    const author = String(after.prepare("SELECT author FROM change_revisions").get()!.author);
    const own = new RegExp(`^\\{"${author}":\\d+\\}$`);
    expect(codeOf(after, "session_diagrams", firstId(after, "session_diagrams"))).toMatch(own);
    expect(codeOf(after, "knowledge", firstId(after, "knowledge"))).toMatch(own);
    expect(codeOf(after, "sessions", firstId(after, "sessions"))).toBe(`{"${author}":1}`);
    // Every other row keeps the count it had.
    const changed = Object.entries(versionsOf(after)).flatMap(([table, rows]) =>
      rows.filter((row, index) => row.vv !== before[table]![index]!.vv).map(() => table),
    );
    expect(changed.sort()).toEqual(["knowledge", "session_diagrams", "sessions"]);
    after.close();
  });

  it("keeps none either where a write hid a block of its Session in it", () => {
    const literal = "<private>Valve</private>";
    const { db } = upgraded(finalizedWith(`Plan of ${literal}`));
    const id = firstId(db, "sessions");
    const author = String(db.prepare("SELECT author FROM change_revisions").get()!.author);
    expect(hideSessionCopies(db, id, [{ field: "title", literal }]).rows).toBe(1);
    expect(codeOf(db, "session_diagrams", firstId(db, "session_diagrams"))).toMatch(
      new RegExp(`^\\{"${author}":\\d+\\}$`),
    );
    expect(codeOf(db, "sessions", id)).toBe(`{"${author}":1}`);
  });
});

describe("two copies with a first code in common", () => {
  const [ONE, OTHER, THIRD, OWN] = ["~AAAAAAAAAAA", "~BBBBBBBBBBB", "~DDDDDDDDDDD", "CCCCCCCCCCC"];
  const row = (codes: readonly string[], title: string): ProjectDataRow => ({
    id: "1",
    title,
    vv: JSON.stringify(Object.fromEntries(codes.map((code) => [code, 1]))),
  });

  it.each([
    ["another first code tells nothing of the order", [ONE], [ONE, OTHER], "both_changed"],
    ["a change counted here is the later one", [ONE, OTHER], [ONE, OWN], undefined],
    ["a change counted there is the later one", [ONE, OWN], [ONE, OTHER], "take"],
    ["where each has one more, both were changed", [ONE, OTHER], [ONE, THIRD], "both_changed"],
    ["also where one was changed again after it", [ONE, OTHER, OWN], [ONE, THIRD], "both_changed"],
    ["with none in common the order is not known", [ONE, OWN], [OTHER], "order_unknown"],
  ] as const)("%s", (_what, file, here, expected) => {
    const verdict = verdictOf(row(file, "There"), row(here, "Here"), { masked: false, strategy: "newer-wins" });
    expect(verdict.take ? "take" : verdict.category).toBe(expected);
  });
});

describe("a file of a version that did not count", () => {
  it.each(IMPORT_PATHS.flatMap((path) => [31, 36, 43, 46].map((schema) => [path, schema] as const)))(
    "gives its rows the counts its computer gives them when it upgrades (%s, schema %i)",
    (path, schema) => {
      let bundle: ProjectDataExport | undefined;
      const a = upgraded((db) => {
        bundle = { ...exportOf17(db), schemaVersion: schema };
      }, schema);
      const store = new WorkIntelligenceStore(join(copySample(sampleOf(schema)).directory, "new.sqlite"));
      stores.push(store);
      expect(importThrough(path, store, bundle!).conflictDetails).toEqual([]);
      expect(versionsOf(store.databaseHandle)).toEqual(versionsOf(a.db));
    },
  );

  it.each(IMPORT_PATHS)(
    "also for an item it left active behind a newer one, which the upgrade archives (%s)",
    (path) => {
      let bundle: ProjectDataExport | undefined;
      const a = upgraded((db) => {
        const [old, newer] = db.prepare("SELECT id FROM knowledge ORDER BY id LIMIT 2").all();
        db.prepare("UPDATE knowledge SET status = 'active', project_id = (SELECT min(id) FROM projects)").run();
        db.prepare("UPDATE knowledge SET supersedes_id = ? WHERE id = ?").run(old!.id!, newer!.id!);
        bundle = exportOf17(db);
      });
      const store = new WorkIntelligenceStore(join(copySample(sampleOf(46)).directory, "new.sqlite"));
      stores.push(store);
      importThrough(path, store, bundle!);
      const items = (db: DatabaseSync) =>
        db.prepare("SELECT id, status, status_overridden, updated_at, vv FROM knowledge ORDER BY id").all();
      expect(items(a.db)[0]).toMatchObject({ status: "archived", status_overridden: 0 });
      expect(items(store.databaseHandle)).toEqual(items(a.db));
    },
  );

  it.each(IMPORT_PATHS)(
    "changes nothing where the rows are the ones here, and later changes are known (%s)",
    (path) => {
      let bundle: ProjectDataExport | undefined;
      const a = upgraded((db) => {
        finalizedWith("Valve")(db);
        bundle = exportOf17(db);
      });
      const b = upgraded(finalizedWith("Valve"));
      const before = versionsOf(b.db);
      expect(bring(b, a, path, bundle)).toMatchObject({ conflictDetails: [] });
      expect(versionsOf(b.db)).toEqual(before);
      const sessionId = firstId(b.db, "sessions");
      b.store.updateSessionTitle({ sessionId, title: "Changed here since" });
      expect(bring(b, a, path, bundle).conflictDetails).toEqual([]);
      expect(titleOf(b, sessionId)).toBe("Changed here since");
    },
  );
});

describe("the first count of a row", () => {
  const SESSION = {
    id: "00000000-0000-4000-8000-000000000001",
    project_id: "here",
    idempotency_key: "key",
    title: "Synthetic",
    summary: "A valve.",
    work_summary_json: '{"outcomes":["Dry."],"scope":["src"]}',
    changed_files_json: '["src/a.ts"]',
    changed_files_provenance_json: '[{"path":"a","sources":["agent"]},{"path":"b","sources":["agent"]}]',
    voided_at: null,
    updated_at: "2026-01-01T00:00:00.000Z",
  };
  const code = (change: ProjectDataRow = {}) => firstVersion("sessions", { ...SESSION, ...change });

  it.each([
    [
      "the project and the address, which are each computer's own",
      { project_id: "there", idempotency_key: "record:1" },
    ],
    ["the order of JSON keys", { work_summary_json: '{ "scope": ["src"], "outcomes": ["Dry."] }' }],
    [
      "the order of the files' sources",
      { changed_files_provenance_json: '[{"sources":["agent"],"path":"b"},{"path":"a","sources":["agent"]}]' },
    ],
    ["a column it lacks", { git_branch: null }],
    ["a column of a later version", { added_later: "text" }],
  ] satisfies Array<[string, ProjectDataRow]>)("is the same whatever %s", (_what, change) => {
    expect(code(change)).toBe(code());
  });

  it.each([
    ["another row", { id: "00000000-0000-4000-8000-000000000002" }],
    ["another line ending", { summary: "A\r\nvalve." }],
    ["another path", { changed_files_json: '["src\\\\a.ts"]' }],
    ["another list", { work_summary_json: '{"outcomes":["Dry."],"scope":["src","b"]}' }],
    ["a state", { voided_at: "2026-01-01T00:00:00.000Z" }],
  ] satisfies Array<[string, ProjectDataRow]>)("is another with %s", (_what, change) => {
    expect(code(change)).not.toBe(code());
  });

  it("is another with another drawing, and with a drawing in another place", () => {
    const drawn = (place: number, title: string) =>
      firstVersion(
        "sessions",
        SESSION,
        sessionParts(
          drawnByPlace("key", [
            { idempotency_key: `key:diagram:${place}`, title, kind: "timeline", format_version: 1, source: "{}" },
            { idempotency_key: "attached by itself", title: "Not of the finalize" },
          ]),
          [],
        ),
      );
    expect(new Set([code(), drawn(0, "One"), drawn(0, "Two"), drawn(1, "One")]).size).toBe(4);
    expect(
      firstVersion("sessions", SESSION, sessionParts(drawnByPlace("key", [{ idempotency_key: "attached" }]), [])),
    ).toBe(code());
  });

  it("is another where another made a decision it lists, and not for a row its summary does not list", () => {
    const made = (origin: string, { position = 0, retiredAt = null as string | null } = {}) => {
      const lists = { ...SESSION, work_summary_json: JSON.stringify({ decisions: ["Keep it dry."] }) };
      const origins = listedOrigins(lists, [{ position, origin, retired_at: retiredAt }]);
      return firstVersion("sessions", SESSION, sessionParts(drawnByPlace("key", []), origins));
    };
    expect(new Set([code(), made("agent"), made("user")]).size).toBe(3);
    expect(made("user", { retiredAt: "2026-01-01T00:00:00.000Z" })).toBe(code());
    expect(made("user", { position: 1 })).toBe(code());
  });

  it("is that of the pair, whatever ID each computer gave the link", () => {
    const link = { id: "one", session_id: "a", related_session_id: "b", relation: "related", source: "agent" };
    const made = (change: ProjectDataRow) =>
      firstVersion("session_links", { ...link, created_at: "2026-01-01T00:00:00.000Z", ...change });
    expect(made({ id: "two" })).toBe(made({}));
    expect(made({ session_id: "b", related_session_id: "a" })).not.toBe(made({}));
    expect(made({ related_session_id: "c" })).not.toBe(made({}));
  });

  it("is that of the row as a file's reading has it: a Git value no longer taken makes no other one", () => {
    const made = (commit_sha: string | null, git_branch: string | null) =>
      firstVersion("sessions", { id: "s", title: "T", commit_sha, git_branch, created_at: "2026-01-01T00:00:00.000Z" });
    expect(made("", "bad..branch")).toBe(made(null, null));
    expect(made("ABCDEF0", "main")).toBe(made("abcdef0", "main"));
    expect(made("abcdef0", "main")).not.toBe(made(null, null));
  });

  it("stays the one already given: these are stored on computers and in files", () => {
    const row = (table: VersionedTable): ProjectDataRow => ({
      ...Object.fromEntries(
        PROJECT_DATA_EXPORT_COLUMNS[table].map((column) => [
          column,
          column.endsWith("_at") ? "2026-01-01T00:00:00.000Z" : column.endsWith("_json") ? '["a"]' : column,
        ]),
      ),
      ...(table === "sessions" ? { commit_sha: "abcdef0", git_branch: "main" } : {}),
    });
    expect(VERSIONED_TABLES.map((table) => firstVersion(table, row(table)))).toMatchInlineSnapshot(`
      [
        "{"~2iQx6bQbZ-k":1}",
        "{"~EmXt99fIEOA":1}",
        "{"~9n_DrQjEPBI":1}",
        "{"~jRVYe2t8NtY":1}",
        "{"~du3R5-DjFTw":1}",
        "{"~NuiqGGw8IwM":1}",
        "{"~R-1bJlnUrlI":1}",
        "{"~TGzaaCIG5h4":1}",
        "{"~wh_xZtJX75Y":1}",
      ]
    `);
  });
});
