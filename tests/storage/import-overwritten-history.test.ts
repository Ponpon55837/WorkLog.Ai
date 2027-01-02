// A value an import replaced is read back from the history the product already keeps of it: the one the write that made it
// left, or a note of the import where that write left none. The note follows its record: it is masked, deleted, exported
// and imported with it. Synthetic data only.
import { mkdirSync, rmSync } from "node:fs";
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
import { everyProject } from "../helpers/every-project.js";
import { countByTime } from "../helpers/row-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const START = Date.UTC(2031, 0, 1);
/** The clock of both computers, in minutes. */
const at = (minute: number) => vi.setSystemTime(START + minute * 60_000);
const time = (minute: number) => new Date(START + minute * 60_000).toISOString();

const COMMIT = { here: "a1".repeat(20), there: "b2".repeat(20) };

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
  const directory = makeTemporaryDirectory(`wi-overwritten-${name}-`);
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

/** Takes the later copy of every record: what is kept of the one it replaces is asked here, not which one that is. */
function take(to: Computer, from: Computer, options: Options = {}) {
  countByTime(to.store, from.store);
  return to.store.importProjectData(input(to, from, from.store.exportProjectData(everyProject(from.store)), options));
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
  const result = on.store.recordKnowledge(
    {
      projectRoot: on.root,
      idempotencyKey: key,
      kind: "gotcha",
      title: `Rule ${key}`,
      body: `Body ${key}.`,
      tags: ["first"],
      appliesTo: ["src/first.ts"],
    },
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error(JSON.stringify(result));
  return result.knowledge.id;
}

const START_RECORD = "Work that both computers finish";

/** How a computer names the start record: by its key where it made it, by its address where a file brought it. */
function keyOfWork(on: Computer): string {
  const started = on.store.listSessions().find(({ title }) => title === START_RECORD);
  return started?.idempotencyKey ?? START_RECORD;
}

/** The record of one piece of work: its start, or its completion on `name`. */
function work(on: Computer, name?: "here" | "there", said?: Record<string, unknown>): string {
  const minute = name === "here" ? 0 : 1;
  const result = on.store.finalizeSession({
    projectRoot: on.root,
    idempotencyKey: keyOfWork(on),
    externalSessionId: START_RECORD,
    title: name ? `Title from ${name}` : START_RECORD,
    summary: `Summary ${name ?? "at the start"}.`,
    workSummary: { outcomes: ["Done"], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["README.md"],
    ...(said ? { events: [{ type: "note", summary: "What the Agent said.", details: said }] } : {}),
    verification: { status: name ? "passed" : "in_progress", summary: `Checked ${name ?? "nothing yet"}.` },
    ...(name
      ? {
          startedAt: time(-30 + minute),
          completedAt: time(-5 + minute),
          git: { commitSha: COMMIT[name], branch: `branch-${name}` },
        }
      : {}),
  });
  if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
  return result.session.id;
}

/** Two computers that hold the same Session, the same start record and the same Knowledge. */
function pair() {
  const [here, there] = [computer("here"), computer("there")];
  const project = there.store.addProject("Fiction", there.root);
  there.store.updateProject(project.id, { status: "tracked" });
  const session = record(there, "one");
  const started = work(there);
  const knowledge = rule(there, "one");
  at(1);
  take(here, there);
  const [local] = here.store.listProjects();
  here.store.updateProject(local!.id, { status: "tracked" });
  return { here, there, session, started, knowledge, projectId: local!.id };
}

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
  on.store.updateKnowledge(
    {
      projectRoot: on.root,
      knowledgeId: knowledge,
      kind: name === "here" ? "pattern" : "procedure",
      title: `Rule from ${name}`,
      body: `Body from ${name}.`,
      tags: [name],
      references: [`ref-${name}`],
      appliesTo: [`src/${name}.ts`],
    },
    "agent",
  );
}

/** What the record's own reads say an import replaced, by field. */
function replaced(on: Computer, session: string) {
  const detail = on.store.getSessionDetail(session)!;
  return Object.fromEntries(
    detail.events
      .filter((event) => event.details?.replacedBy === "import")
      .map((event) => [String(event.details!.field), event.details!.previous]),
  );
}

/** The values the server's notes of a field hold, as the Session's own read gives them. */
const noted = (on: Computer, session: string, field: string) =>
  on.store
    .getSessionDetail(session)!
    .events.filter((event) => event.details?.field === field)
    .flatMap(({ details }) => [details!.previous, details!.next, details!.claimed]);

const knowledgeHistory = (on: Computer, knowledgeId: string) => {
  const read = on.store.getKnowledgeHistory({ knowledgeId });
  if (read.outcome !== "knowledge_history") throw new Error(read.outcome);
  return read.history.items;
};

/** Both computers finished the same start record, the other one later. */
function finishedTwice() {
  const world = pair();
  at(10);
  work(world.here, "here");
  at(20);
  work(world.there, "there");
  at(30);
  return world;
}

/** Both computers corrected the same Session and the same Knowledge, the other one later. */
function correctedTwice() {
  const world = pair();
  at(10);
  correct(world.here, "here", world);
  at(20);
  correct(world.there, "there", world);
  at(30);
  return world;
}

const FROM_HERE = {
  title: "Title from here",
  summary: "Summary here.",
  completedAt: time(-5),
  startedAt: time(-30),
  git: { commitSha: COMMIT.here, branch: "branch-here", checkout: null },
};

const AT_THE_START = { title: START_RECORD, summary: "Summary at the start." };

describe("a value an import replaced", () => {
  it.each(IMPORT_PATHS)("is noted when the record was finished on both computers (%s)", (path) => {
    const { here, there, started } = finishedTwice();
    take(here, there, { path });
    expect(here.store.getSessionById(started)).toMatchObject({ title: "Title from there", commitSha: COMMIT.there });
    expect(replaced(here, started)).toEqual(FROM_HERE);
    // The completion wrote the verification to its own history.
    expect(
      here.store.getSessionDetail(started)!.verificationHistory.map(({ resulting }) => resulting?.summary),
    ).toEqual(expect.arrayContaining(["Checked here.", "Checked there."]));
  });

  it.each(IMPORT_PATHS)("is in the history of the correction that made it, and noted no second time (%s)", (path) => {
    const { here, there, session, knowledge } = correctedTwice();
    take(here, there, { path });
    expect(here.store.getSessionById(session)).toMatchObject({ title: "Title from there", commitSha: COMMIT.there });
    expect(replaced(here, session)).toEqual({});
    expect(noted(here, session, "title")).toContain("Title from here");
    expect(noted(here, session, "completedAt")).toContain(time(-5));
    expect(noted(here, session, "startedAt")).toContain(time(-30));
    expect(noted(here, session, "git")).toContainEqual({ commitSha: COMMIT.here, branch: "branch-here" });
    expect(noted(here, session, "evidence.summary")).toContain("Evidence from here.");
    expect(here.store.getSessionDetail(session)!.verificationHistory.map(({ resulting }) => resulting)).toContainEqual(
      expect.objectContaining({ summary: "Checked here.", gaps: ["Gap here"] }),
    );
    expect(knowledgeHistory(here, knowledge).map(({ after }) => after)).toContainEqual(
      expect.objectContaining({
        kind: "pattern",
        title: "Rule from here",
        body: "Body from here.",
        tags: ["here"],
        references: ["ref-here"],
        appliesTo: ["src/here.ts"],
      }),
    );
  });

  it("is noted when it is the text of the work, and in no history when it is the changed files", () => {
    const { here, there, session } = pair();
    for (const [on, name, minute] of [
      [here, "Orchard", 10],
      [there, "Meadow", 20],
    ] as const) {
      at(minute);
      const key = { sessionId: session, idempotencyKey: `edit-${name}` };
      const said = {
        outcomes: [`${name} outcome`],
        decisions: [`${name} decision`],
        scope: [],
        verification: [],
        nextSteps: [],
      };
      on.store.updateSessionWorkSummary({ ...key, mode: "replace", workSummary: said }, "web");
      on.store.updateSessionSummary({ ...key, mode: "replace", summary: `${name} summary.` });
      on.store.updateSessionMetadata({
        sessionId: session,
        changedFiles: [`src/${name}.ts`],
        changedFilesMode: "replace",
      });
    }
    const texts = ["Orchard outcome", "Orchard decision", "Orchard summary"];
    const values = [...texts, "src/Orchard.ts"];
    for (const value of values) expect(holds(here, value)).toContain("sessions");
    at(30);
    take(here, there);
    expect(here.store.getSessionById(session)).toMatchObject({
      summary: "Meadow summary.",
      changedFiles: ["src/Meadow.ts"],
    });
    expect(replaced(here, session)).toEqual({
      summary: "Orchard summary.",
      "workSummary.outcomes": ["Orchard outcome"],
      "workSummary.decisions": ["Orchard decision"],
    });
    for (const text of texts) expect(holds(here, text)).toEqual(["work_events"]);
    expect(holds(here, "src/Orchard.ts")).toEqual([]);
  });

  it("is in the history of a rule: the convention mark an archived copy takes away", () => {
    const { here, there, knowledge } = pair();
    at(10);
    here.store.setKnowledgeConvention({ projectRoot: here.root, knowledgeId: knowledge, confirmed: true });
    const confirmedAt = knowledgeHistory(here, knowledge)[0]!.after?.conventionConfirmedAt;
    expect(confirmedAt).toBeTruthy();
    at(20);
    there.store.updateKnowledge({ projectRoot: there.root, knowledgeId: knowledge, status: "archived" }, "agent");
    take(here, there);
    const history = knowledgeHistory(here, knowledge);
    expect(history[0]).toMatchObject({ action: "archived" });
    expect(history.map(({ after }) => after?.conventionConfirmedAt)).toContain(confirmedAt);
  });

  it("is not noted when only the other computer changed it: the file's own note holds it", () => {
    const { here, there, session, knowledge } = pair();
    at(20);
    correct(there, "there", { session, knowledge });
    const file = there.store.exportProjectData(everyProject(there.store)).tables;
    at(30);
    take(here, there);
    const ids = (rows: ReadonlyArray<{ id?: unknown }>) => rows.map(({ id }) => String(id)).sort();
    expect(ids(here.read("SELECT id FROM work_events"))).toEqual(ids(file.work_events));
  });

  it.each(IMPORT_PATHS)("adds no history when the same file is imported again (%s)", (path) => {
    const { here, there } = finishedTwice();
    take(here, there, { path });
    const before = everything(here);
    at(40);
    expect(take(here, there, { path }).changed).toBe(false);
    expect(everything(here)).toEqual(before);
  });

  it("travels: the other computer reads it too, and exchanging files settles", () => {
    const { here, there, started } = finishedTwice();
    take(here, there);
    at(40);
    take(there, here);
    expect(replaced(there, started)).toEqual(FROM_HERE);
    expect(take(here, there).changed).toBe(false);
    expect(take(there, here).changed).toBe(false);
  });

  it.each([
    ["the import", "project_data_import_audits", "1"],
    ["a note", "work_events", "json_extract(NEW.details_json, '$.source') = 'import'"],
  ])("is written with the import or not at all: a failure to write %s", (_, table, when) => {
    const { here, there } = finishedTwice();
    countByTime(here.store);
    const before = everything(here);
    const db = new DatabaseSync(here.path);
    db.exec(`CREATE TRIGGER late_failure BEFORE INSERT ON ${table} WHEN ${when}
             BEGIN SELECT RAISE(ABORT, 'late failure'); END`);
    db.close();
    expect(() => take(here, there)).toThrow(/late failure/);
    expect(everything(here)).toEqual(before);
  });

  it("is noted although an event an Agent sent here says the same: history is what the server noted or a file brought", () => {
    const { here, there, started } = pair();
    at(10);
    work(here, "here", { field: "title", next: "Title from here" });
    at(20);
    work(there, "there");
    take(here, there);
    expect(noted(here, started, "title")).toContain("Title from there");
    expect(replaced(here, started).title).toBe("Title from here");
  });

  it.each(IMPORT_PATHS)("is no completion time while the work goes on (%s)", (path) => {
    const { here, there, started } = pair();
    at(20);
    work(there, "there");
    expect(here.store.getSessionById(started)).toMatchObject({ completedAt: time(0) });
    take(here, there, { path });
    expect(here.store.getSessionById(started)).toMatchObject({ completedAt: time(-4) });
    expect(replaced(here, started)).toEqual(AT_THE_START);
  });

  it("is no history when nothing replaced it: a value that stayed, or an empty one", () => {
    const { here, there, session, started } = pair();
    at(20);
    there.store.updateSessionMetadata({ sessionId: session, changedFiles: ["src/later.ts"] });
    work(there, "there");
    take(here, there);
    expect(replaced(here, session)).toEqual({});
    // Neither the commit, empty before, nor the time the start record was written.
    expect(replaced(here, started)).toEqual(AT_THE_START);
  });

  it.each(IMPORT_PATHS)("is looked up by the name SQL reads in a note that holds it twice (%s)", (path) => {
    const { here, there, started } = finishedTwice();
    const db = new DatabaseSync(here.path);
    const add = db.prepare(
      `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at, origin)
       VALUES (?, ?, 'note', 'Synthetic.', ?, ?, 'unverified')`,
    );
    add.run("twice", started, '{"field":"title","previous":"Title from here","field":"other"}', time(10));
    add.run("other", started, '{"field":"other","previous":"x","field":"title"}', time(10));
    add.run("odd", started, '{"field":"git","previous":3,"claimed":[],"observed":"x"}', time(10));
    db.close();
    take(here, there, { path });
    const { title: _title, ...others } = FROM_HERE;
    expect(replaced(here, started)).toEqual(others);
    at(40);
    there.store.updateSessionTitle({ sessionId: started, title: "Later" });
    expect(take(here, there, { path }).changed).toBe(true);
  });

  it("is not noted beside a note that holds it from before a masking rule", () => {
    const { here, there, session, knowledge } = pair();
    const token = `ghp_${"A1b2".repeat(9)}`;
    at(10);
    correct(here, "here", { session, knowledge });
    const db = new DatabaseSync(here.path);
    db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(`Deploy ${token}`, session);
    db.prepare("UPDATE work_events SET details_json = replace(details_json, 'Title from here', ?)").run(
      `Deploy ${token}`,
    );
    db.close();
    at(20);
    correct(there, "there", { session, knowledge });
    at(30);
    take(here, there);
    expect(replaced(here, session)).toEqual({});
  });

  it("is looked up for its own record alone", () => {
    const { here, there, session, started } = finishedTwice();
    here.store.updateSessionTitle({ sessionId: session, title: "Title from here" });
    at(40);
    there.store.updateSessionTitle({ sessionId: session, title: "Title from there" });
    take(here, there);
    expect(noted(here, session, "title")).toContain("Title from here");
    expect(replaced(here, session)).toEqual({});
    expect(replaced(here, started)).toEqual(FROM_HERE);
  });

  it("is told at the time of the import that replaced it", () => {
    const { here, there, started } = finishedTwice();
    at(77);
    take(here, there);
    const notes = here.store
      .getSessionDetail(started)!
      .events.filter((event) => event.details?.replacedBy === "import");
    expect(notes.map(({ occurredAt }) => occurredAt)).toEqual(notes.map(() => time(77)));
    expect(notes).toHaveLength(5);
  });

  /** Both computers finished the record; `note` is what a note here says of its Git, and the row what `row` sets. */
  function gitReplaced(note: Record<string, unknown> | undefined, row: { commit?: string; branch?: string } = {}) {
    const { here, there, started } = finishedTwice();
    const db = new DatabaseSync(here.path);
    db.prepare("UPDATE sessions SET commit_sha = ?, git_branch = ? WHERE id = ?").run(
      row.commit ?? COMMIT.here,
      row.branch ?? "branch-here",
      started,
    );
    if (note)
      db.prepare(
        `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at, origin)
         VALUES ('git', ?, 'note', 'Synthetic.', ?, ?, 'server')`,
      ).run(started, JSON.stringify({ field: "git", previous: { commitSha: null, branch: null }, ...note }), time(10));
    db.close();
    take(here, there);
    return replaced(here, started).git;
  }
  const own = { commitSha: COMMIT.here, branch: "branch-here" };

  it.each<[string, Record<string, unknown>, boolean]>([
    ["what the server observed", { observed: own }, true],
    ["what an Agent claimed", { claimed: own }, true],
    ["what an earlier write replaced", { previous: { ...own, checkout: "elsewhere" } }, true],
    ["the commit on another branch", { observed: { ...own, branch: "other" } }, false],
    ["the branch at another commit", { claimed: { ...own, commitSha: COMMIT.there } }, false],
  ])("is held by a note of the Git information or not: %s", (_name, note, held) => {
    expect(gitReplaced(note)).toEqual(held ? undefined : FROM_HERE.git);
  });

  it("is a branch replaced at the same commit", () => {
    expect(gitReplaced(undefined, { commit: COMMIT.there })).toEqual({ ...FROM_HERE.git, commitSha: COMMIT.there });
  });

  it("is masked by the rules of a secret where its own column is not: a branch name", () => {
    const token = `ghp_${"A1b2".repeat(9)}`;
    expect(gitReplaced(undefined, { branch: `fix/${token}` })).toMatchObject({
      branch: expect.stringMatching(/^fix\/\[REDACTED/),
    });
  });

  it("is no replaced title when only a masking rule tells the two apart", () => {
    const { here, there, started } = finishedTwice();
    const token = `ghp_${"A1b2".repeat(9)}`;
    for (const on of [here, there]) {
      const db = new DatabaseSync(on.path);
      db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(`Deploy ${token}`, started);
      db.close();
    }
    take(here, there);
    expect(here.store.getSessionById(started)!.title).toMatch(/^Deploy \[REDACTED/);
    const { title: _title, ...others } = FROM_HERE;
    expect(replaced(here, started)).toEqual(others);
  });

  it("is masked by the rules of the day it is kept", () => {
    const { here, there, started } = finishedTwice();
    const token = `ghp_${"A1b2".repeat(9)}`;
    const db = new DatabaseSync(here.path);
    db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(`Deploy ${token}`, started);
    db.close();
    take(here, there);
    expect(String(replaced(here, started).title)).toMatch(/^Deploy \[REDACTED/);
    expect(holds(here, token)).toEqual([]);
  });

  it("is masked with the rest of the database when a later rule finds a secret in it", () => {
    const { here, there, started } = finishedTwice();
    take(here, there);
    const token = `ghp_${"A1b2".repeat(9)}`;
    const db = new DatabaseSync(here.path);
    db.prepare("UPDATE work_events SET details_json = replace(details_json, 'Title from here', ?)").run(token);
    db.close();
    here.close();
    expect(holds(here, token)).toEqual(["work_events"]);
    redactDatabase({ databasePath: here.path, apply: true, backup: { directory: join(here.root, "backups") } });
    expect(holds(here, token)).toEqual([]);
    const notes = here.read<{ details_json: string }>(
      "SELECT details_json FROM work_events WHERE session_id = ? AND instr(details_json, '\"import\"') > 0",
      started,
    );
    expect(notes.some((note) => note.details_json.includes("[REDACTED"))).toBe(true);
  });

  it("is hidden with the block a person hides later", () => {
    const { here, there, started } = finishedTwice();
    const secret = "SYNTHETICxSECRET";
    // The same block in both titles, as it was typed at the start of the work.
    for (const [on, name] of [
      [here, "here"],
      [there, "there"],
    ] as const) {
      const db = new DatabaseSync(on.path);
      db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(
        `Title ${name} <private>${secret}</private>`,
        started,
      );
      db.close();
    }
    take(here, there);
    expect(JSON.stringify(replaced(here, started))).toContain(secret);
    const read = here.store.getSessionById(started)!;
    const saved = here.store.saveSessionEdits(
      {
        sessionId: started,
        idempotencyKey: "hide",
        baseVersion: read.writeRevision!,
        title: read.title,
        privateBlocks: privateBlocksOf(read.title).map((block) => ({ field: "title", ...block })),
      },
      "web",
    );
    expect(saved.outcome).toBe("session_edits_saved");
    expect(holds(here, secret)).toEqual([]);
    expect(replaced(here, started).title).toBe("Title here [REDACTED:private_block]");
  });

  it.each(["Session", "project"])("is deleted for good with its %s", (parent) => {
    const { here, there, started, projectId } = finishedTwice();
    take(here, there);
    expect(holds(here, "Title from here")).toEqual(["work_events"]);
    if (parent === "Session") {
      here.store.setSessionVoid({ sessionId: started, voided: true, reason: "Synthetic" });
      expect(here.store.deleteSession(started).outcome).toBe("session_deleted");
    } else {
      here.store.deleteProject(projectId, here.store.listProjects()[0]!.name);
    }
    for (const text of ["Title from here", COMMIT.here, "branch-here"]) expect(holds(here, text), text).toEqual([]);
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
        on.store.updateKnowledge({ projectRoot: on.root, knowledgeId: id, title: `${name} ${id}` }, "agent");
    };
    at(10);
    edit(here, "here");
    at(1000);
    edit(there, "there");
    countByTime(here.store, there.store);
    const bundle = there.store.exportProjectData(everyProject(there.store));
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
      here.store.updateSessionVerification(
        sessions[1]!,
        { status: "failed", summary: "Failed after the preview" },
        "agent",
      ),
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
      here.store.updateKnowledge(
        { projectRoot: here.root, knowledgeId: rules[1]!, body: "Changed after the preview" },
        "agent",
      ),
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
        countByTime(here.store);
        expect(groups(world, path)).toEqual(shown);
        expect(preview().updates).toEqual(old.updates);

        const before = everything(here);
        expect(() => apply(old.planDigest)).toThrow(expect.objectContaining({ code: "import_plan_changed" }));
        expect(everything(here)).toEqual(before);

        expect(apply(preview().planDigest).changed).toBe(true);
        for (const id of sessions) expect(noted(here, id, "title")).toContain(`here ${id}`);
        for (const id of rules) {
          expect(knowledgeHistory(here, id).map(({ after }) => after?.title)).toContain(`here ${id}`);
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
