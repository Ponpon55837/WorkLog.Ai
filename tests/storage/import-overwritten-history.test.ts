// A value an import replaced is read back from the history the product already keeps of it, and that history follows the
// record: it is masked, deleted, exported and imported with it. Synthetic data only.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  privateBlocksOf,
  PROJECT_DATA_TABLES,
  type ProjectDataExport,
  type ProjectDataImportStrategy,
} from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";

const START = Date.UTC(2031, 0, 1);
/** The clock of both computers, in minutes. */
const at = (minute: number) => vi.setSystemTime(START + minute * 60_000);
const time = (minute: number) => new Date(START + minute * 60_000).toISOString();

const undo: Array<() => void> = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
});
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
  vi.useRealTimers();
});

function computer(name: string) {
  const directory = mkdtempSync(join(tmpdir(), `wi-overwritten-${name}-`));
  undo.push(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "project");
  mkdirSync(root);
  const path = join(directory, "data.sqlite");
  const store = new WorkIntelligenceStore(path);
  let open = true;
  const close = () => {
    if (open) store.close();
    open = false;
  };
  undo.push(close);
  const read = <Row>(sql: string, ...values: string[]): Row[] => {
    const db = new DatabaseSync(path);
    try {
      return db.prepare(sql).all(...values) as Row[];
    } finally {
      db.close();
    }
  };
  return { root, path, store, read, close };
}
type Computer = ReturnType<typeof computer>;

function take(to: Computer, from: Computer, options: Options = {}) {
  return to.store.importProjectData(input(to, from, from.store.exportProjectData({ type: "all" }), options));
}

interface Options {
  path?: ImportPath;
  strategy?: ProjectDataImportStrategy;
  expectedPlanDigest?: string;
}

function input(to: Computer, from: Computer, bundle: ProjectDataExport, options: Options = {}) {
  const { path = "bundle", strategy = "newer-wins", expectedPlanDigest } = options;
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const read = importInputThrough(path, structuredClone(bundle), { remap, strategy });
  if (expectedPlanDigest === undefined) return read;
  return "bundle" in read ? { ...read, expectedPlanDigest } : read.withOptions({ remap, strategy, expectedPlanDigest });
}

/** Every row of every project-data table: what an import that is refused must leave as it was. */
const everything = (computer: Computer) =>
  Object.fromEntries(PROJECT_DATA_TABLES.map((table) => [table, computer.read(`SELECT * FROM ${table} ORDER BY id`)]));

const holds = (computer: Computer, text: string) =>
  PROJECT_DATA_TABLES.filter((table) => JSON.stringify(computer.read(`SELECT * FROM ${table}`)).includes(text));

function record(on: Computer, key: string): string {
  const result = on.store.finalizeSession({
    projectRoot: on.root,
    idempotencyKey: key,
    title: `Title ${key}`,
    summary: `Summary ${key}.`,
    workSummary: { outcomes: ["Done"], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["README.md"],
    verification: { status: "passed", summary: `Checked ${key}.` },
    startedAt: time(-20),
    completedAt: time(-10),
  });
  if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
  on.store.attachEvidence({
    sessionId: result.session.id,
    kind: "test",
    reference: "suite",
    summary: `Evidence ${key}.`,
  });
  return result.session.id;
}

function rule(on: Computer, key: string): string {
  const result = on.store.recordKnowledge({
    projectRoot: on.root,
    idempotencyKey: key,
    kind: "gotcha",
    title: `Rule ${key}`,
    body: `Body ${key}.`,
    tags: ["first"],
    appliesTo: ["src/first.ts"],
  });
  if (result.outcome !== "knowledge_recorded") throw new Error(JSON.stringify(result));
  return result.knowledge.id;
}

/** Two computers that hold the same Session and the same Knowledge. */
function pair() {
  const [here, there] = [computer("here"), computer("there")];
  const project = there.store.addProject("Fiction", there.root);
  there.store.updateProject(project.id, { status: "tracked" });
  const session = record(there, "one");
  const knowledge = rule(there, "one");
  at(1);
  take(here, there);
  const [local] = here.store.listProjects();
  here.store.updateProject(local!.id, { status: "tracked" });
  return { here, there, session, knowledge, projectId: local!.id };
}

const COMMIT = { here: "a1".repeat(20), there: "b2".repeat(20) };

function correct(on: Computer, name: "here" | "there", ids: { session: string; knowledge: string }): void {
  const minute = name === "here" ? 0 : 1;
  const { session, knowledge } = ids;
  on.store.updateSessionTitle({ sessionId: session, title: `Title from ${name}` });
  on.store.updateSessionMetadata({
    sessionId: session,
    startedAt: time(-30 + minute),
    completedAt: time(-5 + minute),
    git: { commitSha: COMMIT[name], branch: `branch-${name}` },
    verification: { status: "failed", summary: `Checked ${name}.`, gaps: [`Gap ${name}`] },
  });
  const evidence = on.store.getSessionDetail(session)!.evidence[0]!;
  on.store.setEvidenceVoid({ evidenceId: evidence.id, voided: true, reason: `Wrong ${name}` });
  const voided = on.store.getSessionDetail(session)!.evidence[0]!;
  on.store.attachEvidence({
    sessionId: session,
    kind: evidence.kind,
    reference: evidence.reference,
    summary: `Evidence from ${name}.`,
    correctsVoidedAt: voided.voided!.at,
  });
  on.store.updateKnowledge({
    projectRoot: on.root,
    knowledgeId: knowledge,
    kind: name === "here" ? "pattern" : "procedure",
    title: `Rule from ${name}`,
    body: `Body from ${name}.`,
    tags: [name],
    references: [`ref-${name}`],
    appliesTo: [`src/${name}.ts`],
  });
}

/** What the record's own reads say an import replaced, by field. */
function replaced(on: Computer, session: string) {
  const detail = on.store.getSessionDetail(session)!;
  return Object.fromEntries(
    detail.events
      .filter((event) => event.details?.source === "import")
      .map((event) => [String(event.details!.field), event.details!.previous]),
  );
}

const knowledgeHistory = (on: Computer, knowledgeId: string) => {
  const read = on.store.getKnowledgeHistory({ knowledgeId });
  if (read.outcome !== "knowledge_history") throw new Error(read.outcome);
  return read.history.items;
};

function diverged() {
  const world = pair();
  at(10);
  correct(world.here, "here", world);
  at(20);
  correct(world.there, "there", world);
  at(30);
  return world;
}

describe("a value an import replaced", () => {
  it.each(IMPORT_PATHS)("is read from the record's own history (%s)", (path) => {
    const { here, there, session, knowledge } = diverged();
    take(here, there, { path });

    expect(here.store.getSessionById(session)).toMatchObject({ title: "Title from there", commitSha: COMMIT.there });
    expect(replaced(here, session)).toEqual({
      title: "Title from here",
      completedAt: time(-5),
      startedAt: time(-30),
      git: { commitSha: COMMIT.here, branch: "branch-here", checkout: null },
      "evidence.summary": "Evidence from here.",
    });
    expect(here.store.getSessionDetail(session)!.verificationHistory[0]).toMatchObject({
      source: "web",
      createdAt: time(30),
      previous: { status: "failed", summary: "Checked here.", gaps: ["Gap here"] },
      resulting: { summary: "Checked there." },
    });
    expect(knowledgeHistory(here, knowledge)[0]).toMatchObject({
      action: "updated",
      occurredAt: time(30),
      changedFields: ["kind", "title", "body", "tags", "references", "appliesTo"],
      before: {
        kind: "pattern",
        title: "Rule from here",
        body: "Body from here.",
        tags: ["here"],
        references: ["ref-here"],
        appliesTo: ["src/here.ts"],
      },
      after: { title: "Rule from there" },
    });
  });

  it("names an archive or a restore, and a convention the import withdrew", () => {
    const { here, there, knowledge } = pair();
    at(10);
    here.store.setKnowledgeConvention({ projectRoot: here.root, knowledgeId: knowledge, confirmed: true });
    const confirmedAt = knowledgeHistory(here, knowledge)[0]!.after.conventionConfirmedAt;
    expect(confirmedAt).toBeTruthy();
    at(20);
    there.store.updateKnowledge({ projectRoot: there.root, knowledgeId: knowledge, status: "archived" });
    take(here, there);
    expect(knowledgeHistory(here, knowledge)[0]).toMatchObject({
      action: "archived",
      changedFields: ["status", "convention"],
      before: { status: "active", conventionConfirmedAt: confirmedAt },
    });
  });

  it("is not kept twice: the file's own history of the same value is enough", () => {
    const { here, there, session, knowledge } = pair();
    at(20);
    correct(there, "there", { session, knowledge });
    const file = there.store.exportProjectData({ type: "all" }).tables;
    at(30);
    take(here, there);
    expect(replaced(here, session)).toEqual({});
    for (const table of ["work_events", "session_verification_updates", "knowledge_audit"] as const) {
      expect(here.read(`SELECT id FROM ${table} ORDER BY id`), table).toEqual(
        file[table].map(({ id }) => ({ id })).sort((left, right) => (String(left.id) < String(right.id) ? -1 : 1)),
      );
    }
  });

  it.each(IMPORT_PATHS)("adds no history when the same file is imported again (%s)", (path) => {
    const { here, there } = diverged();
    take(here, there, { path });
    const before = everything(here);
    at(40);
    expect(take(here, there, { path }).changed).toBe(false);
    expect(everything(here)).toEqual(before);
  });

  it("travels: the other computer reads it too, and exchanging files settles", () => {
    const { here, there, session, knowledge } = diverged();
    take(here, there);
    at(40);
    take(there, here);
    expect(replaced(there, session)).toEqual(replaced(here, session));
    expect(
      knowledgeHistory(there, knowledge)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(
      knowledgeHistory(here, knowledge)
        .map(({ id }) => id)
        .sort(),
    );
    expect(take(here, there).changed).toBe(false);
    expect(take(there, here).changed).toBe(false);
  });

  it.each([
    ["the import", "project_data_import_audits", "1"],
    ["a note", "work_events", "json_extract(NEW.details_json, '$.source') = 'import'"],
    ["a verification update", "session_verification_updates", "NEW.source = 'web'"],
    ["a Knowledge audit", "knowledge_audit", "json_extract(NEW.before_json, '$.title') = 'Rule from here'"],
  ])("is written with the import or not at all: a failure to write %s", (_, table, when) => {
    const { here, there } = diverged();
    const before = everything(here);
    const db = new DatabaseSync(here.path);
    db.exec(`CREATE TRIGGER late_failure BEFORE INSERT ON ${table} WHEN ${when}
             BEGIN SELECT RAISE(ABORT, 'late failure'); END`);
    db.close();
    expect(() => take(here, there)).toThrow(/late failure/);
    expect(everything(here)).toEqual(before);
  });

  it("is no history when nothing replaced it: an empty value, or a time alone", () => {
    const { here, there, session } = pair();
    at(20);
    there.store.updateSessionMetadata({ sessionId: session, git: { commitSha: COMMIT.there, branch: "main" } });
    take(here, there);
    expect(replaced(here, session)).toEqual({});
  });

  it("is masked by the rules of the day it is kept", () => {
    const { here, there, session } = diverged();
    const token = `ghp_${"A1b2".repeat(9)}`;
    const db = new DatabaseSync(here.path);
    db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(`Deploy ${token}`, session);
    db.close();
    take(here, there);
    expect(String(replaced(here, session).title)).toMatch(/^Deploy \[REDACTED/);
    expect(holds(here, token)).toEqual([]);
  });

  it("is masked with the rest of the database when a later rule finds a secret in it", () => {
    const { here, there, session } = diverged();
    take(here, there);
    const token = `ghp_${"A1b2".repeat(9)}`;
    const db = new DatabaseSync(here.path);
    for (const [table, column] of [
      ["work_events", "details_json"],
      ["session_verification_updates", "previous_json"],
      ["knowledge_audit", "before_json"],
    ]) {
      db.prepare(`UPDATE ${table} SET ${column} = replace(${column}, ' here', ?)`).run(` ${token}`);
    }
    db.close();
    here.close();
    expect(holds(here, token).sort()).toEqual(["knowledge_audit", "session_verification_updates", "work_events"]);
    redactDatabase({ databasePath: here.path, apply: true, backup: { directory: join(here.root, "backups") } });
    expect(holds(here, token)).toEqual([]);
    const [note] = here.read<{ details_json: string }>(
      `SELECT details_json FROM work_events WHERE session_id = ? AND json_extract(details_json, '$.field') = 'title'
         AND json_extract(details_json, '$.source') = 'import'`,
      session,
    );
    expect(note!.details_json).toContain("[REDACTED");
  });

  it("is hidden with the block a person hides later", () => {
    const { here, there, session } = pair();
    const secret = "SYNTHETICxSECRET";
    const title = (name: string) => `Title ${name} <private>${secret}</private>`;
    at(10);
    here.store.updateSessionTitle({ sessionId: session, title: title("here") });
    at(20);
    there.store.updateSessionTitle({ sessionId: session, title: title("there") });
    at(30);
    take(here, there);
    expect(JSON.stringify(replaced(here, session))).toContain(secret);
    const read = here.store.getSessionById(session)!;
    const saved = here.store.saveSessionEdits({
      sessionId: session,
      idempotencyKey: "hide",
      baseVersion: read.writeRevision!,
      title: read.title,
      privateBlocks: privateBlocksOf(read.title).map((block) => ({ field: "title", ...block })),
    });
    expect(saved.outcome).toBe("session_edits_saved");
    expect(holds(here, secret)).toEqual([]);
    expect(replaced(here, session).title).toBe("Title here [REDACTED:private_block]");
  });

  it("is deleted for good with its Session, and with its project", () => {
    const { here, there, session, projectId } = diverged();
    take(here, there);
    expect(holds(here, "Title from here")).toEqual(["work_events"]);
    here.store.setSessionVoid({ sessionId: session, voided: true, reason: "Synthetic" });
    expect(here.store.deleteSession(session).outcome).toBe("session_deleted");
    for (const text of ["Title from here", "Checked here", "Evidence from here", COMMIT.here]) {
      expect(holds(here, text), text).toEqual([]);
    }
    expect(holds(here, "Rule from here")).toEqual(["knowledge_audit"]);
    here.store.deleteProject(projectId, here.store.listProjects()[0]!.name);
    expect(holds(here, "from here")).toEqual([]);
  });
});

describe("a choice made on a preview that is out of date", () => {
  /** Six records both computers changed, the file's copies the later ones: two groups of three. */
  function sixDiverged() {
    const { here, there } = pair();
    const sessions = ["a", "b", "c"].map((key) => record(there, key));
    const rules = ["a", "b", "c"].map((key) => rule(there, key));
    at(2);
    take(here, there);
    const edit = (on: Computer, name: string) => {
      for (const id of sessions) on.store.updateSessionTitle({ sessionId: id, title: `${name} ${id}` });
      for (const id of rules)
        on.store.updateKnowledge({ projectRoot: on.root, knowledgeId: id, title: `${name} ${id}` });
    };
    at(10);
    edit(here, "here");
    at(1000);
    edit(there, "there");
    const bundle = there.store.exportProjectData({ type: "all" });
    at(20);
    return { here, there, sessions, rules, bundle };
  }

  type World = ReturnType<typeof sixDiverged>;
  const groups = (world: World, path: ImportPath) =>
    world.here.store
      .previewProjectDataImport(input(world.here, world.there, world.bundle, { path, strategy: "merge" }))
      .conflictGroups!.map(({ table, category, count }) => ({ table, category, count }));

  const CHANGES: Record<string, (world: World) => unknown> = {
    "a title": ({ here, sessions }) =>
      here.store.updateSessionTitle({ sessionId: sessions[1]!, title: "Changed after the preview" }),
    "a verification": ({ here, sessions }) =>
      here.store.updateSessionVerification(sessions[1]!, { status: "failed", summary: "Failed after the preview" }),
    "changed files": ({ here, sessions }) =>
      here.store.updateSessionMetadata({ sessionId: sessions[1]!, changedFiles: ["src/late.ts"] }),
    "a commit": ({ here, sessions }) =>
      here.store.updateSessionMetadata({ sessionId: sessions[1]!, git: { commitSha: COMMIT.here } }),
    "the times": ({ here, sessions }) =>
      here.store.updateSessionMetadata({ sessionId: sessions[1]!, startedAt: time(-40), completedAt: time(-2) }),
    "a summary": ({ here, sessions }) =>
      here.store.updateSessionSummary({ sessionId: sessions[1]!, idempotencyKey: "late", summary: "Late." }),
    "a convention": ({ here, rules }) =>
      here.store.setKnowledgeConvention({ projectRoot: here.root, knowledgeId: rules[1]!, confirmed: true }),
    "a rule": ({ here, rules }) =>
      here.store.updateKnowledge({ projectRoot: here.root, knowledgeId: rules[1]!, body: "Changed after the preview" }),
  };

  describe.each(IMPORT_PATHS)("%s", (path) => {
    it.each(Object.keys(CHANGES))(
      "writes nothing after this computer changed %s, until it is previewed again",
      (name) => {
        const world = sixDiverged();
        const { here, there, bundle, sessions, rules } = world;
        const shown = groups(world, path);
        expect(shown).toEqual([
          { table: "knowledge", category: "newer_content", count: 3 },
          { table: "sessions", category: "newer_content", count: 3 },
        ]);
        const preview = () => here.store.previewProjectDataImport(input(here, there, bundle, { path }));
        const apply = (expectedPlanDigest: string) =>
          here.store.importProjectData(input(here, there, bundle, { path, expectedPlanDigest }));
        const old = preview();
        at(21);
        CHANGES[name]!(world);
        expect(groups(world, path)).toEqual(shown);
        expect(preview().updates).toEqual(old.updates);

        const before = everything(here);
        expect(() => apply(old.planDigest)).toThrow(expect.objectContaining({ code: "import_plan_changed" }));
        expect(everything(here)).toEqual(before);

        expect(apply(preview().planDigest).changed).toBe(true);
        for (const id of sessions) expect(replaced(here, id).title).toMatch(/^(here|Changed)/);
        for (const id of rules) {
          expect(knowledgeHistory(here, id).map(({ before }) => before?.title)).toContain(`here ${id}`);
        }
      },
    );

    it("writes nothing either when the change comes between the import's plan and its write lock", () => {
      const world = sixDiverged();
      const { here, there, bundle } = world;
      const old = here.store.previewProjectDataImport(input(here, there, bundle, { path }));
      const other = new WorkIntelligenceStore(here.path);
      let before: ReturnType<typeof everything> | undefined;
      const exec = DatabaseSync.prototype.exec;
      const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
        if (sql === "BEGIN IMMEDIATE" && before === undefined) {
          before = {};
          CHANGES["a title"]!({ ...world, here: { ...here, store: other } });
          before = everything(here);
        }
        return exec.call(this, sql);
      });
      try {
        expect(() =>
          here.store.importProjectData(input(here, there, bundle, { path, expectedPlanDigest: old.planDigest })),
        ).toThrow(expect.objectContaining({ code: "import_plan_changed" }));
      } finally {
        spy.mockRestore();
        other.close();
      }
      expect(JSON.stringify(before)).toContain("Changed after the preview");
      expect(everything(here)).toEqual(before);
    });
  });
});
