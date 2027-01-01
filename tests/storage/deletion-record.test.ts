import { createHash } from "node:crypto";
import { globSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataCounts, ProjectDataExport } from "../../packages/core/src/index.js";
import { REFERENCES } from "../../packages/storage/src/deletion-record.js";
import { emptiesWithTarget, FIELD_TARGETS } from "../../packages/storage/src/project-data-fields.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { copySample } from "../helpers/sample-copy.js";
import { insertProject } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const AT = "2026-09-26T00:00:00.000Z";
const PROJECT = { id: "p", name: "p", root_path: "/p", status: "paused", created_at: AT, updated_at: AT };
const stores: WorkIntelligenceStore[] = [];
const connections: DatabaseSync[] = [];
const directories: string[] = [];

interface Machine {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  directory: string;
}

function machine(): Machine {
  const directory = makeTemporaryDirectory("work-intelligence-deletion-record-");
  directories.push(directory);
  const path = join(directory, "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  const db = new DatabaseSync(path);
  connections.push(db);
  return { store, db, directory };
}

function project(on: Machine, name: string): { id: string; root: string } {
  const root = join(on.directory, name);
  mkdirSync(root);
  const { id } = on.store.addProject(name, root);
  on.store.updateProject(id, { status: "tracked" });
  return { id, root };
}

function session(on: Machine, root: string, key: string): string {
  const result = on.store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: `Synthetic ${key}`,
    summary: `Synthetic summary of ${key}.`,
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [{ text: `Decision of ${key}.`, origin: "agent_autonomous" }],
      verification: [],
      nextSteps: [],
    },
    handoffContent: `Synthetic handoff of ${key}.`,
    changedFiles: ["src/fixture.ts"],
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error("Expected a finalized Session");
  return result.session.id;
}

function knowledge(on: Machine, root: string, sessionId: string): string {
  const result = on.store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: `knowledge-${sessionId}`,
      kind: "gotcha",
      title: "Smoke the hive first",
      body: "Smoke calms the bees before inspection.",
      sessionId,
    },
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
  return result.knowledge.id;
}

const all = (on: Machine): ProjectDataExport => on.store.exportProjectData(everyProject(on.store));
const take = (into: Machine, bundle: ProjectDataExport, ...takeBack: string[]) =>
  into.store.importProjectData({ bundle: structuredClone(bundle), strategy: "newer-wins", takeBack });
const has = (on: Machine, table: string, id: string) =>
  on.db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id) !== undefined;
const cell = (on: Machine, table: string, column: string, id: string) =>
  on.db.prepare(`SELECT ${column} AS value FROM ${table} WHERE id = ?`).get(id)?.value;
const sum = (counts: ProjectDataCounts) => Object.values(counts).reduce((total, count) => total + count, 0);
const kept = (on: Machine) => on.db.prepare("SELECT tbl, id, col, value FROM cleared_refs ORDER BY 1, 2, 3").all();

function deleteSession(on: Machine, sessionId: string): void {
  // An import adds a project paused.
  on.store.updateProject(String(cell(on, "sessions", "project_id", sessionId)), { status: "tracked" });
  on.store.setSessionVoid({ sessionId, voided: true, reason: "Synthetic." });
  on.store.deleteSession(sessionId);
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const db of connections.splice(0)) db.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("deletion record", () => {
  it("covers every reference that can be emptied, and no other column", () => {
    const { db } = machine();
    const emptied = FIELD_TARGETS.filter(({ kind }) => emptiesWithTarget(kind)).map(
      ({ table, column }) => `${table}.${column}`,
    );
    expect(REFERENCES.map(({ table, column }) => `${table}.${column}`)).toEqual(emptied);
    const triggers = db.prepare("SELECT sql FROM sqlite_master WHERE name LIKE 'trg_ref_set_%'").all() as Array<{
      sql: string;
    }>;
    const text = triggers.map(({ sql }) => sql).join("\n");
    for (const { table, column } of REFERENCES) {
      expect(text).toMatch(new RegExp(`UPDATE OF [\\w, ]*\\b${column}\\b[\\w, ]* ON ${table}\\b`));
    }
  });

  it("keeps a deleted project out, and what it held, until it is taken back", () => {
    const a = machine();
    const b = machine();
    const hive = project(a, "hive");
    const sessionId = session(a, hive.root, "one");
    const itemId = knowledge(a, hive.root, sessionId);
    const file = all(a);
    take(b, file);
    b.store.deleteProject(hive.id, "hive");

    const refused = take(b, file);
    expect(refused.changed).toBe(false);
    expect(refused.selectedProjects.map(({ resolution }) => resolution)).toEqual(["conflict"]);
    const [{ deletedHere }] = refused.selectedProjects as [(typeof refused.selectedProjects)[number]];
    expect(deletedHere).toMatchObject({ projects: 1, sessions: 1, knowledge: 1 });
    expect([refused.deletedAlone, refused.conflictGroups]).toEqual([{}, []]);
    expect(has(b, "projects", hive.id)).toBe(false);

    const options = { bundle: file, strategy: "newer-wins", takeBack: [hive.id] } as const;
    const preview = b.store.previewProjectDataImport({ ...options, takeBack: [...options.takeBack] });
    expect(preview.additions).toMatchObject({ projects: 1, sessions: 1, knowledge: 1 });
    // The preview changes nothing: without the choice the project is still kept out.
    expect(take(b, file).changed).toBe(false);
    take(b, file, hive.id);
    expect(has(b, "sessions", sessionId) && has(b, "knowledge", itemId)).toBe(true);
  });

  it("leaves out after a taken back project only what was deleted by itself", () => {
    const a = machine();
    const b = machine();
    const hive = project(a, "hive");
    const gone = session(a, hive.root, "gone");
    const stays = session(a, hive.root, "stays");
    const file = all(a);
    take(b, file);
    deleteSession(b, gone);
    b.store.deleteProject(hive.id, "hive");
    take(b, file, hive.id);
    expect([has(b, "sessions", gone), has(b, "sessions", stays)]).toEqual([false, true]);
  });

  it("tells what went with each project from what was deleted by itself, whichever is put back", () => {
    const a = machine();
    const b = machine();
    const [hive, orchard] = [project(a, "hive"), project(a, "orchard")];
    const gone = session(a, hive.root, "gone");
    for (const [{ root }, key] of [
      [hive, "stays"],
      [orchard, "one"],
      [orchard, "two"],
    ] as const)
      session(a, root, key);
    const file = all(a);
    const rows = sum(take(b, file).additions);
    deleteSession(b, gone);
    b.store.deleteProject(hive.id, "hive");
    b.store.deleteProject(orchard.id, "orchard");

    const choices = [[], [hive.id], [orchard.id], [hive.id, orchard.id]];
    const previews = choices.map((takeBack) =>
      b.store.previewProjectDataImport({ bundle: structuredClone(file), takeBack }),
    );
    const sessions = ({ selectedProjects }: (typeof previews)[number], { id }: { id: string }) =>
      selectedProjects.find((item) => item.id === id)?.deletedHere?.sessions;
    expect(previews.map((preview) => [sessions(preview, hive), sessions(preview, orchard)])).toEqual([
      [1, 2],
      [undefined, 2],
      [1, undefined],
      [undefined, undefined],
    ]);
    for (const { deletedAlone, selectedProjects, additions, conflicts } of previews) {
      expect(deletedAlone).toEqual(previews[0]!.deletedAlone);
      expect(deletedAlone.sessions).toBe(1);
      expect(sum(conflicts)).toBe(0);
      const withProjects = selectedProjects.reduce((total, { deletedHere = {} }) => total + sum(deletedHere), 0);
      expect(sum(additions) + withProjects + sum(deletedAlone)).toBe(rows);
    }

    // The history adds up what the result says of each project, without the one put back.
    for (const takeBack of [[], [hive.id], [orchard.id]]) {
      const result = take(b, file, ...takeBack);
      const [latest] = b.store.listImportHistory().items;
      if (!latest || latest.unreadable) throw new Error("Expected the import just made");
      const { deletedHere, deletedAlone } = latest;
      const withProjects = result.selectedProjects.reduce((total, { deletedHere = {} }) => total + sum(deletedHere), 0);
      expect(sum(deletedHere!)).toBe(withProjects);
      expect(deletedAlone).toEqual(result.deletedAlone);
      expect(deletedAlone!.sessions).toBe(1);
      expect(deletedHere!.sessions).toBe(takeBack.includes(orchard.id) ? undefined : takeBack.length > 0 ? 2 : 3);
    }
  });

  it("offers no project back for a row that another project's deletion took along", () => {
    const a = machine();
    const b = machine();
    const [hive, orchard] = [project(a, "hive"), project(a, "orchard")];
    session(a, hive.root, "one");
    session(a, orchard.root, "two");
    const file = all(a);
    take(b, file);
    b.store.deleteProject(orchard.id, "orchard");
    const { id } = b.db.prepare("SELECT id FROM raw_snapshots WHERE project_id = ?").get(hive.id) as { id: string };
    b.db.exec(`DELETE FROM raw_snapshots WHERE id = '${id}';
      INSERT INTO deletion_record (tbl, id, with_project) VALUES ('raw_snapshots', '${id}', '${orchard.id}');`);

    const { selectedProjects } = take(b, file);
    expect(selectedProjects.find((item) => item.id === hive.id)).not.toHaveProperty("deletedHere");
    expect(selectedProjects.find((item) => item.id === orchard.id)?.deletedHere?.raw_snapshots).toBe(2);
    take(b, file, orchard.id);
    expect(has(b, "raw_snapshots", id)).toBe(true);
  });

  it("keeps out at a second deletion only what was here then", () => {
    const a = machine();
    const b = machine();
    const hive = project(a, "hive");
    const first = session(a, hive.root, "first");
    const old = all(a);
    const later = session(a, hive.root, "later");
    const file = all(a);
    take(b, file);
    b.store.deleteProject(hive.id, "hive");
    take(b, old, hive.id);
    b.store.deleteProject(hive.id, "hive");
    const recorded = b.db.prepare("SELECT id FROM deletion_record WHERE tbl = 'sessions'").all();
    expect(recorded).toEqual([{ id: first }]);
    expect(recorded).not.toContainEqual({ id: later });
  });

  it("records a row deleted with a project again as deleted by itself", () => {
    const { db } = machine();
    db.exec("INSERT INTO deletion_record (tbl, id, with_project) VALUES ('sessions', 's', 'p')");
    insertProject(db, PROJECT);
    db.exec(`INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at, updated_at)
        VALUES ('s', 'p', 'k', 't', 's', 'finalized', '${AT}', '${AT}', '${AT}');
      DELETE FROM sessions WHERE id = 's';`);
    expect(db.prepare("SELECT with_project FROM deletion_record WHERE id = 's'").get()).toEqual({ with_project: null });
  });

  it("writes one record per row a cascade takes, under an outer statement with its own conflict policy", () => {
    const { db } = machine();
    insertProject(db, PROJECT);
    db.exec(`INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at, updated_at)
        VALUES ('s', 'p', 'k', 't', 's', 'finalized', '${AT}', '${AT}', '${AT}');
      INSERT INTO deletion_record (tbl, id, with_project) VALUES ('sessions', 's', 'old');
      UPDATE deletion_scope SET project_id = 'p';
      REPLACE INTO projects (id, name, root_path, status, created_at, updated_at)
        SELECT 'q', 'q', root_path, 'paused', '${AT}', '${AT}' FROM projects WHERE id = 'p';`);
    // REPLACE runs delete triggers only with recursive_triggers; the cascade of its delete always runs.
    expect(db.prepare("SELECT with_project FROM deletion_record WHERE id = 's'").get()).toEqual({ with_project: "p" });
  });

  it("exports an emptied reference with its value and returns it when the target comes back", () => {
    const a = machine();
    const b = machine();
    const c = machine();
    const hive = project(a, "hive");
    const sessionId = session(a, hive.root, "one");
    const itemId = knowledge(a, hive.root, sessionId);
    const file = all(a);
    take(b, file);
    deleteSession(b, sessionId);
    expect(cell(b, "knowledge", "session_id", itemId)).toBeNull();
    expect(kept(b)).toEqual([{ tbl: "knowledge", id: itemId, col: "session_id", value: sessionId }]);

    const fromB = all(b);
    expect(fromB.tables.knowledge.map((row) => row.session_id)).toEqual([sessionId]);
    // A third computer gets the item without its Session, then the Session from the first one.
    expect(take(c, fromB).conflicts.knowledge ?? 0).toBe(0);
    expect([cell(c, "knowledge", "session_id", itemId), kept(c).length]).toEqual([null, 1]);
    take(c, file);
    expect([cell(c, "knowledge", "session_id", itemId), kept(c).length]).toEqual([sessionId, 0]);
    // The first computer reads its own item as unchanged.
    expect(take(a, fromB)).toMatchObject({ changed: false });
    expect(cell(a, "knowledge", "session_id", itemId)).toBe(sessionId);
  });

  it("takes an item whose replaced item is on this computer and not in the file", () => {
    const a = machine();
    const b = machine();
    const c = machine();
    const hive = project(a, "hive");
    const oldId = knowledge(a, hive.root, session(a, hive.root, "one"));
    take(b, all(a));
    const next = a.store.recordKnowledge(
      {
        projectRoot: hive.root,
        idempotencyKey: "next",
        kind: "gotcha",
        title: "Smoke the hive twice",
        body: "Smoke again before closing it.",
        supersedesId: oldId,
      },
      "agent",
    );
    if (next.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
    const nextId = next.knowledge.id;
    const without = all(a);
    without.tables.knowledge = without.tables.knowledge.filter(({ id }) => id !== oldId);
    without.tables.knowledge_audit = without.tables.knowledge_audit.filter((row) => row.knowledge_id !== oldId);
    // A third computer never had the replaced item, so its file names an item it does not hold.
    take(c, without);
    expect([cell(c, "knowledge", "supersedes_id", nextId), kept(c).length]).toEqual([null, 1]);
    expect(take(b, all(c)).conflicts.knowledge ?? 0).toBe(0);
    expect([cell(b, "knowledge", "supersedes_id", nextId), kept(b).length]).toEqual([oldId, 0]);
  });

  it("forgets the value of an emptied citation once a person reviews the row again", () => {
    const a = machine();
    const hive = project(a, "hive");
    const sessionId = session(a, hive.root, "one");
    const { id } = a.db.prepare("SELECT id FROM session_decisions WHERE session_id = ?").get(sessionId) as {
      id: string;
    };
    a.db
      .prepare("INSERT INTO cleared_refs VALUES ('session_decisions', ?, 'review_request_id', 'request-of-another')")
      .run(id);
    // The texts alone are what db:redact rewrites.
    a.db.prepare("UPDATE session_decisions SET position = position, review_reason = 'Masked.' WHERE id = ?").run(id);
    expect(kept(a)).toHaveLength(1);
    a.db.prepare("UPDATE session_decisions SET reviewed_at = '2030-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    expect(kept(a)).toHaveLength(0);
  });

  it("puts back a project that was imported into one with an id of its own", () => {
    const a = machine();
    const b = machine();
    const theirs = project(a, "hive");
    const sessionId = session(a, theirs.root, "one");
    const mine = project(b, "apiary");
    const input = { bundle: all(a), strategy: "newer-wins", remap: [{ from: theirs.root, to: mine.root }] } as const;
    const again = (takeBack: string[]) =>
      b.store.importProjectData({ ...structuredClone(input), remap: [...input.remap], takeBack });
    again([]);
    expect(cell(b, "sessions", "project_id", sessionId)).toBe(mine.id);
    b.store.deleteProject(mine.id, "apiary");

    expect(again([]).selectedProjects).toMatchObject([{ id: theirs.id, deletedHere: { projects: 1, sessions: 1 } }]);
    expect(has(b, "sessions", sessionId)).toBe(false);
    again([theirs.id]);
    expect(has(b, "sessions", sessionId)).toBe(true);
  });

  it("creates no project for one whose rows were deleted here under another id, until it is taken back", () => {
    const a = machine();
    const b = machine();
    const theirs = project(a, "hive");
    session(a, theirs.root, "one");
    const mine = project(b, "apiary");
    const remap = [{ from: theirs.root, to: mine.root }];
    b.store.importProjectData({ bundle: all(a), remap: structuredClone(remap) });
    b.store.deleteProject(mine.id, "apiary");
    const later = session(a, theirs.root, "later");
    const file = all(a);

    const refused = take(b, file);
    expect(refused).toMatchObject({ changed: false, additions: {}, selectedProjects: [{ resolution: "conflict" }] });
    expect(b.store.listProjects()).toEqual([]);

    expect(take(b, file, theirs.id).additions).toMatchObject({ projects: 1, sessions: 2 });
    expect(has(b, "sessions", later)).toBe(true);
  });

  it.each(["the other file project", "the project whose id was here"])(
    "puts back one of two file projects that were one here, and still keeps out %s",
    (stillOut) => {
      const a = machine();
      const b = machine();
      const hive = project(a, "hive");
      const inHive = session(a, hive.root, "hive");
      take(b, all(a));
      const orchard = project(a, "orchard");
      const inOrchard = session(a, orchard.root, "orchard");
      const note = knowledge(a, orchard.root, inOrchard);
      const file = all(a);
      const here = String(cell(b, "projects", "root_path", hive.id));
      b.store.importProjectData({
        bundle: structuredClone(file),
        strategy: "newer-wins",
        remap: [{ from: orchard.root, to: here }],
      });
      expect(cell(b, "sessions", "project_id", inOrchard)).toBe(hive.id);
      b.store.deleteProject(hive.id, "hive");

      const [back, out] = stillOut === "the other file project" ? [hive, orchard] : [orchard, hive];
      const wanted = back === hive ? [inHive] : [inOrchard];
      const unwanted = back === hive ? [inOrchard, note] : [inHive];
      take(b, file, back.id);
      const held = () => [inHive, inOrchard, note].filter((id) => has(b, "sessions", id) || has(b, "knowledge", id));
      expect(held()).toEqual(back === hive ? wanted : [...wanted, note]);

      // The same file again, and the file of the other project by itself: neither brings back what was not chosen.
      const again = take(b, file);
      expect(again.changed).toBe(false);
      expect(again.selectedProjects.find(({ id }) => id === out.id)?.deletedHere?.sessions).toBe(1);
      expect(take(b, a.store.exportProjectData({ projectIds: [out.id] })).changed).toBe(false);
      expect(held().filter((id) => unwanted.includes(id))).toEqual([]);

      take(b, file, out.id);
      expect(held()).toEqual([inHive, inOrchard, note]);
      expect(b.db.prepare("SELECT tbl, id FROM deletion_record").all()).toEqual([]);
    },
  );

  it("applies only the choice that was previewed", () => {
    const a = machine();
    const b = machine();
    const hive = project(a, "hive");
    const sessionId = session(a, hive.root, "one");
    const file = all(a);
    take(b, file);
    b.store.deleteProject(hive.id, "hive");
    const input = { bundle: file, strategy: "newer-wins" } as const;
    const { planDigest } = b.store.previewProjectDataImport({ ...input, takeBack: [hive.id] });
    expect(() => b.store.importProjectData({ ...input, expectedPlanDigest: planDigest })).toThrow(
      expect.objectContaining({ code: "import_plan_changed" }),
    );
    expect(has(b, "projects", hive.id)).toBe(false);
    b.store.importProjectData({ ...input, takeBack: [hive.id], expectedPlanDigest: planDigest });
    expect(has(b, "sessions", sessionId)).toBe(true);
  });

  it("goes by the id alone: another Session a computer made under the same key is imported", () => {
    const a = machine();
    const b = machine();
    const hive = project(a, "hive");
    take(b, all(a));
    b.db.exec("UPDATE projects SET status = 'tracked'");
    const first = session(b, hive.root, "one");
    deleteSession(b, first);
    const second = session(a, hive.root, "one");
    take(b, all(a));
    expect([has(b, "sessions", first), has(b, "sessions", second)]).toEqual([false, true]);
  });

  it("keeps the record in this database: no export, answer or other module has it", () => {
    const a = machine();
    const b = machine();
    const hive = project(a, "hive");
    const sessionId = session(a, hive.root, "one");
    const file = all(a);
    take(b, file);
    deleteSession(b, sessionId);
    const hash = createHash("sha256").update(`${hive.id}\none`).digest("hex");
    expect(b.db.prepare("SELECT with_project, key_hash FROM deletion_record WHERE id = ?").get(sessionId)).toEqual({
      with_project: null,
      key_hash: hash,
    });

    const exported = JSON.stringify(all(b));
    const answers = JSON.stringify([b.store.previewProjectDataImport({ bundle: file }), take(b, file)]);
    expect(exported).not.toContain(sessionId);
    for (const text of [exported, answers]) expect(text).not.toMatch(new RegExp(`${hash}|deletion_record|key_hash`));

    const root = resolve(import.meta.dirname, "../..");
    const naming = globSync("{packages,apps}/*/src/**/*.{ts,vue}", { cwd: root }).filter((path) =>
      readFileSync(join(root, path), "utf8").includes("deletion_record"),
    );
    expect(naming.map((path) => basename(path)).sort()).toEqual([
      "database-schema.ts",
      "deletion-record.ts",
      "schema-migrations.ts",
    ]);
  });

  describe("after the upgrade of a 1.7.36 database", () => {
    const FILE = resolve(import.meta.dirname, "../fixtures/release-export/release-1.7.36.json");

    /** The sample database, upgraded once `audits` has said what was deleted in it before. */
    function upgraded(audits: (db: DatabaseSync) => string): Machine {
      const { databasePath, directory } = copySample(
        resolve(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite"),
      );
      const db = new DatabaseSync(databasePath);
      connections.push(db);
      db.exec(audits(db));
      const store = new WorkIntelligenceStore(databasePath);
      stores.push(store);
      return { store, db, directory };
    }
    const anyId = (db: DatabaseSync, table: string) => String(db.prepare(`SELECT id FROM ${table} LIMIT 1`).get()?.id);

    it("has a record, without a key, of every audited row that is not here now", () => {
      const { db } = upgraded(
        (old) => `INSERT INTO session_deletion_audit VALUES
            ('1', '${AT}', 'gone-session', 'p', '{}'), ('2', '${AT}', '${anyId(old, "sessions")}', 'p', '{}');
          INSERT INTO knowledge_page_deletion_audit VALUES
            ('3', '${AT}', 'gone-page', 'p', '{}'), ('4', '${AT}', '${anyId(old, "knowledge_pages")}', 'p', '{}');
          INSERT INTO project_deletion_audit VALUES
            ('5', '${AT}', 'gone-project', '{}'), ('6', '${AT}', 'gone-project', '{}'),
            ('7', '${AT}', '${anyId(old, "projects")}', '{}');`,
      );
      expect(db.prepare("SELECT tbl, id, with_project, key_hash FROM deletion_record ORDER BY tbl").all()).toEqual([
        { tbl: "knowledge_pages", id: "gone-page", with_project: null, key_hash: null },
        { tbl: "projects", id: "gone-project", with_project: null, key_hash: null },
        { tbl: "sessions", id: "gone-session", with_project: null, key_hash: null },
      ]);
    });

    it("keeps a project deleted before it out, and puts it back when chosen", () => {
      const file = JSON.parse(readFileSync(FILE, "utf8")) as ProjectDataExport;
      const id = String(file.tables.projects[0]!.id);
      const b = upgraded(() => `INSERT INTO project_deletion_audit VALUES ('1', '${AT}', '${id}', '{}');`);

      expect(b.store.previewProjectDataImport({ bundle: structuredClone(file) })).toMatchObject({
        writesData: false,
        selectedProjects: [{ id, deletedHere: { projects: 1 } }],
      });
      take(b, file);
      expect(has(b, "projects", id)).toBe(false);

      take(b, file, id);
      const held = (table: string) =>
        b.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE project_id = ?`).get(id)?.n;
      expect([has(b, "projects", id), held("sessions"), held("knowledge"), held("knowledge_pages")]).toEqual([
        true,
        file.tables.sessions.length,
        file.tables.knowledge.length,
        file.tables.knowledge_pages.length,
      ]);
    });

    it("takes further files of a project that was imported again after its deletion", () => {
      let id = "";
      const b = upgraded((old) => {
        id = anyId(old, "projects");
        return `INSERT INTO project_deletion_audit VALUES ('1', '${AT}', '${id}', '{}');`;
      });
      const file = all(b);
      const gone = file.tables.raw_snapshots.find(({ project_id }) => project_id === id)!;
      b.db.prepare("DELETE FROM raw_snapshots WHERE id = ?").run(String(gone.id));

      const { selectedProjects } = b.store.previewProjectDataImport({ bundle: structuredClone(file) });
      expect(selectedProjects.some(({ deletedHere }) => deletedHere)).toBe(false);
      take(b, file);
      expect(has(b, "raw_snapshots", String(gone.id))).toBe(true);
    });
  });
});
