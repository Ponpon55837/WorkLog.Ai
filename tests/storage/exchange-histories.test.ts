// Random histories of three computers that work, ask for requests, delete, take back, replace Knowledge, export some of
// their projects and import files of each other in any order, checked against what every history must keep.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROJECT_DATA_CARRIED_TABLES,
  type ProjectDataExport,
  type ProjectDataImportStrategy,
} from "../../packages/core/src/index.js";
import { openStatusSql } from "../../packages/storage/src/request-statuses.js";
import { ProjectDataTransferError } from "../../packages/storage/src/project-data-transfer.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { randomFrom } from "../helpers/random-text.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const HISTORIES = Number(process.env.EXCHANGE_HISTORIES ?? 12);
const FIRST_SEED = Number(process.env.EXCHANGE_FIRST_SEED ?? 1);
const STEPS = 28;
/** The first steps are Sessions saved on one computer, so that the others have something to import. */
const SAVED_FIRST = 4;
const COMPUTERS = 3;
const TICK = 60_000;
const START = Date.UTC(2030, 0, 1, 9);
const STRATEGIES: readonly ProjectDataImportStrategy[] = ["merge", "newer-wins"];
const REQUEST_TABLES = [
  "agent_review_requests",
  "outstanding_cleanup_requests",
  "knowledge_candidate_requests",
] as const;

interface Computer {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  path: string;
  /** What was permanently deleted here: the project it went with, or null when it was deleted by itself. */
  gone: Map<string, string | null>;
}

let folder: string;
let projects: Array<{ id: string; root: string }>;
const opened: WorkIntelligenceStore[] = [];

function open(from: string, path: string): Computer {
  copyFileSync(from, path);
  const store = new WorkIntelligenceStore(path);
  opened.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db, path, gone: new Map() };
}

/**
 * Makes what was deleted here so far a deletion of an earlier release: the database is that of schema 90, which kept
 * audits of its deletions and no record, and is opened again, so migration 91 reads them.
 */
function deletedBeforeTheUpgrade(at: Computer) {
  const parts = at.db
    .prepare(
      `SELECT type, name FROM sqlite_master
       WHERE (type = 'trigger' AND (name LIKE 'trg_deleted_%' OR name LIKE 'trg_ref_%'))
         OR (type = 'table' AND name IN ('deletion_scope', 'deletion_record', 'cleared_refs'))
       ORDER BY type DESC`,
    )
    .all();
  for (const { type, name } of parts) at.db.exec(`DROP ${String(type)} ${String(name)}`);
  at.db.exec("DELETE FROM schema_migrations WHERE version = 91");
  at.store.close();
  opened.splice(opened.indexOf(at.store), 1);
  at.store = new WorkIntelligenceStore(at.path);
  opened.push(at.store);
  at.db = (at.store as unknown as { db: DatabaseSync }).db;
}

function closeStores() {
  for (const store of opened.splice(0)) store.close();
}

/** Every history starts from one computer with two projects and two empty ones. */
beforeAll(() => {
  folder = makeTemporaryDirectory("wi-exchange-");
  opened.push(new WorkIntelligenceStore(join(folder, "empty.sqlite")));
  const store = new WorkIntelligenceStore(join(folder, "home.sqlite"));
  opened.push(store);
  projects = ["orchard", "harbour"].map((name) => {
    const root = join(folder, name);
    mkdirSync(root);
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return { id, root };
  });
  closeStores();
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  closeStores();
  vi.useRealTimers();
});

const idsOf = (db: DatabaseSync, sql: string, ...values: string[]): string[] =>
  db
    .prepare(sql)
    .all(...values)
    .map(({ id }) => String(id));

/** The rows of a project whose ids an import must not bring back once it is deleted. */
const heldBy = (db: DatabaseSync, projectId: string) =>
  ["sessions", "knowledge", ...REQUEST_TABLES].flatMap((table) =>
    idsOf(db, `SELECT id FROM ${table} WHERE project_id = ?`, projectId),
  );

const openIn = (db: DatabaseSync, table: (typeof REQUEST_TABLES)[number]) =>
  idsOf(db, `SELECT id FROM ${table} WHERE status IN ${openStatusSql(table)} ORDER BY id`);
const workable = (db: DatabaseSync) => REQUEST_TABLES.flatMap((table) => openIn(db, table));

/** The tables in which an import notes what it replaced. */
const NOTED_BY_IMPORTS: readonly string[] = ["knowledge_audit", "work_events"];
const notesIn = (db: DatabaseSync) => NOTED_BY_IMPORTS.flatMap((table) => idsOf(db, `SELECT id FROM ${table}`));

/** The rows whose merge does not depend on the strategy: requests and what is done in them. */
const MERGED_ALIKE = /^(agent_review|outstanding_cleanup|knowledge_candidate_requests)/;

/**
 * What a computer holds after its imports by `strategy`: every row of a file of all its projects, and the references it
 * keeps for rows it has not. `merge` changes no row that is here, so of two files with one row the first gives its
 * content: only that it is here is told. So it is with a project under either strategy, and with the `updated_at` of a
 * Session, which is no part of its version. `isKnown` leaves out the notes the imports themselves wrote when they
 * archived a Knowledge that a file's one replaces, or replaced a value of a Session: each import writes its own, and
 * how many values it replaces is a matter of which file came first.
 */
function contents({ store, db }: Computer, strategy: ProjectDataImportStrategy, isKnown: (id: string) => boolean) {
  const { projectIds } = everyProject(store);
  if (projectIds.length === 0) return {};
  const { tables } = store.exportProjectData({ projectIds });
  const told = (table: (typeof PROJECT_DATA_CARRIED_TABLES)[number]) => {
    const whole = table !== "projects" && (strategy === "newer-wins" || MERGED_ALIKE.test(table));
    const local = table === "sessions" ? { updated_at: null } : {};
    const rows = NOTED_BY_IMPORTS.includes(table)
      ? tables[table].filter(({ id }) => isKnown(String(id)))
      : tables[table];
    return rows.map((row) => (whole ? JSON.stringify({ ...row, ...local }) : row.id)).sort();
  };
  return {
    ...Object.fromEntries(PROJECT_DATA_CARRIED_TABLES.map((table) => [table, told(table)])),
    cleared_refs: db.prepare("SELECT tbl, id, col, value FROM cleared_refs ORDER BY 1, 2, 3").all(),
  };
}

/**
 * The rows of a file as an import keeps them: a project arrives paused, a request gets a key of its own, and one that was
 * open belongs to the computer that wrote the file.
 */
function asImported(file: ProjectDataExport) {
  const requests: readonly string[] = REQUEST_TABLES;
  const kept = (table: string, row: Record<string, unknown>) => {
    if (table === "projects") return { ...row, status: null };
    if (!requests.includes(table)) return row;
    const open = row.status === "pending" || row.status === "processing";
    return { ...row, idempotency_key: null, status: open ? "elsewhere" : row.status };
  };
  return Object.fromEntries(
    PROJECT_DATA_CARRIED_TABLES.map((table) => [
      table,
      file.tables[table].map((row) => JSON.stringify(kept(table, row))).sort(),
    ]),
  );
}

/** What a computer exports is what an empty one exports after importing it, by either way in. */
function comesBackWhole({ store }: Computer, step: string) {
  const scope = everyProject(store);
  if (scope.projectIds.length === 0) return;
  const file = store.exportProjectData(scope);
  for (const way of IMPORT_PATHS) {
    const fresh = new WorkIntelligenceStore(":memory:");
    opened.push(fresh);
    importThrough(way, fresh, file);
    expect(asImported(fresh.exportProjectData(everyProject(fresh))), `${step} ${way}`).toEqual(asImported(file));
  }
}

function history(seed: number) {
  const random = randomFrom(seed);
  const pick = <T>(list: readonly T[]): T => list[random(list.length)]!;
  const place = makeTemporaryDirectory("history-", folder);
  const computers = Array.from({ length: COMPUTERS }, (_, index) =>
    open(join(folder, index === 0 ? "home.sqlite" : "empty.sqlite"), join(place, `${index}.sqlite`)),
  );
  const files: ProjectDataExport[] = [];
  /** Every item any computer ever listed, with the pull request it names, and the ones a report closed. */
  const items = new Map<string, number>();
  const closed = new Set<number>();
  const path: string[] = [`seed ${seed}`];
  const seen: Record<string, number> = {};
  const told = () => path.join(" > ");
  let keys = 0;

  const tell = (at: Computer, step: string) => {
    seen[step] = (seen[step] ?? 0) + 1;
    path.push(`${computers.indexOf(at)} ${step}`);
  };
  /** A project this computer holds and can work in; an import adds a project paused. */
  const projectAt = (at: Computer) => {
    const held = projects.filter(({ id }) => at.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(id));
    if (held.length === 0) return undefined;
    const project = pick(held);
    at.store.updateProject(project.id, { status: "tracked" });
    return project;
  };
  const listItems = (at: Computer) => {
    for (const { id, text } of at.db.prepare("SELECT id, text FROM outstanding_items").all()) {
      const named = Number(/#(\d+)/.exec(String(text))![1]);
      expect(items.get(String(id)) ?? named, told()).toBe(named);
      items.set(String(id), named);
    }
  };
  const nextStep = () => `Wait for PR #${100 + random(4)} and check the fictional gate again.`;
  const finish = (at: Computer, root: string, key: string, extra: object = {}) => {
    const saved = at.store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: `Fictional summary of ${key}.`,
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
      workSummary: {
        outcomes: [],
        scope: [],
        verification: [],
        decisions: [{ text: `Fictional choice of ${key}.`, origin: "agent_autonomous" }],
        nextSteps: [nextStep()],
      },
      ...extra,
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    listItems(at);
  };

  const actions: Record<string, (at: Computer) => void> = {
    work(at) {
      const project = projectAt(at);
      if (!project) return;
      const late = [...items.keys()];
      const resolved = late.length > 0 && random(2) === 0 ? [pick(late)] : [];
      const stands = (id: string) =>
        at.db
          .prepare("SELECT 1 FROM outstanding_items WHERE id = ? AND project_id = ? AND status = 'pending'")
          .get(id, project.id);
      for (const id of resolved) if (stands(id)) closed.add(items.get(id)!);
      const parents = idsOf(at.db, "SELECT id FROM sessions WHERE project_id = ?", project.id);
      finish(at, project.root, `work-${seed}-${(keys += 1)}`, {
        resolvedOutstandingItemIds: resolved,
        ...(parents.length > 0 && random(3) === 0 ? { parentSessionId: pick(parents) } : {}),
      });
      tell(at, "work");
    },
    /** The same Session again, so that its item may name another pull request. */
    reword(at) {
      const sessions = at.db.prepare("SELECT id, project_id FROM sessions").all();
      if (sessions.length === 0) return;
      const session = pick(sessions);
      at.store.updateProject(String(session.project_id), { status: "tracked" });
      const update = at.store.updateSessionWorkSummary(
        {
          sessionId: String(session.id),
          idempotencyKey: `reword-${seed}-${(keys += 1)}`,
          mode: "patch",
          workSummary: { nextSteps: [nextStep()] },
        },
        "agent",
      );
      expect(update.outcome).toBe("work_summary_updated");
      listItems(at);
      tell(at, "reword");
    },
    replace(at) {
      const project = projectAt(at);
      if (!project) return;
      const known = idsOf(at.db, "SELECT id FROM knowledge WHERE project_id = ? AND status = 'active'", project.id);
      const sessions = idsOf(at.db, "SELECT id FROM sessions WHERE project_id = ?", project.id);
      const key = `knowledge-${seed}-${(keys += 1)}`;
      const recorded = at.store.recordKnowledge(
        {
          projectRoot: project.root,
          idempotencyKey: key,
          kind: "gotcha",
          title: `Fictional ${key}`,
          body: `Fictional body of ${key}.`,
          ...(sessions.length > 0 ? { sessionId: pick(sessions) } : {}),
          ...(known.length > 0 ? { supersedesId: pick(known) } : {}),
        },
        "agent",
      );
      expect(recorded.outcome).toBe("knowledge_recorded");
      tell(at, "replace");
    },
    ask(at) {
      const project = projectAt(at);
      if (!project) return;
      const projectRoot = project.root;
      const kind = random(3);
      const before = workable(at.db).length;
      if (kind === 0) at.store.requestAgentReview({ projectRoot });
      else if (kind === 1) at.store.requestOutstandingCleanup({ projectRoot });
      else at.store.requestKnowledgeCandidates(projectRoot);
      if (workable(at.db).length > before) tell(at, "ask");
    },
    finishRequest(first) {
      const open = computers.flatMap((at) =>
        REQUEST_TABLES.flatMap((table) => openIn(at.db, table).map((id) => ({ at, table, id }))),
      );
      if (open.length === 0) return actions.ask!(first);
      const { at, table, id: requestId } = pick(open);
      if (random(3) === 0) {
        if (table === "agent_review_requests") at.store.cancelAgentReviewRequest(requestId);
        else if (table === "outstanding_cleanup_requests") at.store.cancelOutstandingCleanupRequest(requestId);
        else at.store.cancelKnowledgeCandidateRequest(requestId);
        return tell(at, "cancel");
      }
      concludeRequest(at, table, requestId, `submit-${seed}-${(keys += 1)}`, random(2) === 0);
      tell(at, "conclude");
    },
    /** Links or unlinks two Sessions, of one project or of both. */
    link(at) {
      const sessions = at.db.prepare("SELECT id FROM sessions").all();
      if (sessions.length === 0) return;
      const pairs = at.db.prepare("SELECT session_id, related_session_id FROM session_links").all();
      // Mostly a pair that has a link, which the files then hold in several versions.
      const [sessionId, relatedSessionId] =
        pairs.length > 0 && random(4) > 0
          ? Object.values(pick(pairs)).map(String)
          : [pick(sessions), pick(sessions)].map(({ id }) => String(id));
      if (sessionId === relatedSessionId) return;
      const pair = { sessionId: sessionId!, relatedSessionId: relatedSessionId! };
      const linked = random(2) === 0;
      at.store.linkSessions(linked ? { ...pair, linked, relation: "related" } : { ...pair, linked }, "web");
      tell(at, linked ? "link" : "unlink");
    },
    deleteSession(at) {
      const sessions = at.db.prepare("SELECT id, project_id FROM sessions").all();
      if (sessions.length === 0) return;
      const { id, project_id } = pick(sessions);
      at.store.updateProject(String(project_id), { status: "tracked" });
      at.store.setSessionVoid({ sessionId: String(id), voided: true, reason: "Fictional." });
      if (at.store.deleteSession(String(id)).outcome !== "session_deleted") return;
      at.gone.set(String(id), null);
      tell(at, "delete a Session");
    },
    deleteProject(at) {
      const project = projectAt(at);
      if (!project) return;
      const held = heldBy(at.db, project.id);
      const { name } = at.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id)!;
      at.store.deleteProject(project.id, String(name));
      for (const id of [project.id, ...held]) at.gone.set(id, project.id);
      const old = random(3) === 0;
      if (old) deletedBeforeTheUpgrade(at);
      tell(at, old ? "delete a project before the upgrade" : "delete a project");
    },
    send(at) {
      const held = projects.filter(({ id }) => at.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(id));
      if (held.length === 0) return;
      const chosen = random(2) === 0 ? held : [pick(held)];
      const file = at.store.exportProjectData({ projectIds: chosen.map(({ id }) => id) });
      tell(at, `export ${chosen.length} of ${held.length} as file ${files.length}`);
      files.push(file);
      const left = projects.filter((project) => !chosen.includes(project));
      expect(
        left.filter(({ id, root }) => JSON.stringify(file).includes(id) || JSON.stringify(file).includes(root)),
        told(),
      ).toEqual([]);
      const empty = open(join(folder, "empty.sqlite"), join(place, `empty-${files.length}.sqlite`));
      expect(empty.store.previewProjectDataImport({ bundle: structuredClone(file) }).conflictDetails, told()).toEqual(
        [],
      );
      importWithoutARow(empty, file);
    },
    bring(at) {
      if (files.length === 0) return actions.send!(at);
      const strategy = pick(STRATEGIES);
      const deletedHere = (file: ProjectDataExport) =>
        file.tables.projects.map(({ id }) => String(id)).filter((id) => at.gone.has(id));
      // Half of the imports where a project was deleted bring a file that holds it, if there is one.
      const holding = files.flatMap((file, index) => (deletedHere(file).length > 0 ? [index] : []));
      const index = holding.length > 0 && random(2) === 0 ? pick(holding) : random(files.length);
      const takeBack = random(2) === 0 ? deletedHere(files[index]!) : [];
      tell(at, `import file ${index} ${strategy}${takeBack.length > 0 ? " taking back" : ""}`);
      importInto(at, files[index]!, strategy, takeBack);
    },
  };

  /** A file that lost one row is imported without what the row held up, and nothing here points to a row that is not. */
  function importWithoutARow({ store, db }: Computer, file: ProjectDataExport) {
    const damaged = structuredClone(file);
    const table = pick(PROJECT_DATA_CARRIED_TABLES.filter((name) => damaged.tables[name].length > 0));
    const [lost] = damaged.tables[table].splice(random(damaged.tables[table].length), 1);
    const step = `${told()} without ${table} ${String(lost!.id)}`;
    // A Session's own list and its rows must agree, so such a file is refused whole.
    try {
      store.importProjectData({ bundle: damaged, strategy: "merge" });
    } catch (error) {
      expect(error, step).toBeInstanceOf(ProjectDataTransferError);
    }
    expect(db.prepare("PRAGMA foreign_key_check").all(), step).toEqual([]);
  }

  function importInto(
    at: Computer,
    file: ProjectDataExport,
    strategy: ProjectDataImportStrategy,
    takeBack: string[] = [],
  ) {
    const before = workable(at.db);
    at.store.importProjectData({ bundle: structuredClone(file), strategy, takeBack });
    for (const [id, projectId] of at.gone) if (projectId && takeBack.includes(projectId)) at.gone.delete(id);
    const back = file.tables.sessions.filter(({ project_id: id }) => takeBack.includes(String(id)));
    const here = new Set(idsOf(at.db, "SELECT id FROM sessions"));
    expect(
      back.filter(({ id }) => !here.has(String(id)) && !at.gone.has(String(id))),
      told(),
    ).toEqual([]);
    expect(
      workable(at.db).filter((id) => !before.includes(id)),
      told(),
    ).toEqual([]);
    const again = at.store.previewProjectDataImport({ bundle: structuredClone(file), strategy });
    expect(again.writesData, told()).toBe(false);
  }

  const holds = () => {
    for (const { db, gone } of computers) {
      const back = ["projects", "sessions", "knowledge", ...REQUEST_TABLES].flatMap((table) =>
        idsOf(db, `SELECT id FROM ${table}`).filter((id) => gone.has(id)),
      );
      expect(back, told()).toEqual([]);
      const replaced = idsOf(
        db,
        `SELECT old.id FROM knowledge old JOIN knowledge new ON new.supersedes_id = old.id
         WHERE old.status = 'active' AND new.status = 'active'`,
      );
      expect(replaced, told()).toEqual([]);
      const done = db.prepare("SELECT text FROM outstanding_items WHERE status = 'completed'").all();
      const wrong = done.filter(({ text }) => !closed.has(Number(/#(\d+)/.exec(String(text))![1])));
      expect(wrong, told()).toEqual([]);
    }
  };

  const names = [
    ...[
      "work",
      "work",
      "work",
      "reword",
      "replace",
      "replace",
      "link",
      "link",
      "ask",
      "finishRequest",
      "finishRequest",
      "finishRequest",
    ],
    ...["deleteSession", "deleteProject", "send", "send", "bring", "bring", "bring", "bring", "bring"],
  ];
  let now = START;
  for (let step = 0; step < STEPS; step += 1) {
    vi.setSystemTime((now += TICK));
    // A step that finds nothing to do on its computer is drawn again; a computer can always import once a file exists.
    const told = path.length;
    if (step < SAVED_FIRST) actions.work!(computers[0]!);
    for (let draw = 0; path.length === told && draw < 50; draw += 1) actions[pick(names)]!(pick(computers));
    holds();
  }

  const known = new Set([
    ...files.flatMap(({ tables }) => [...tables.knowledge_audit, ...tables.work_events].map(({ id }) => String(id))),
    ...computers.flatMap(({ db }) => notesIn(db)),
  ]);
  const target = pick(computers);
  target.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  for (const [name, from] of Object.entries({ used: target.path, new: join(folder, "empty.sqlite") })) {
    for (const strategy of STRATEGIES) {
      vi.setSystemTime((now += TICK));
      const results = [files, [...files].reverse()].map((order, index) => {
        const copy = open(from, join(place, `${name}-${strategy}-${index}.sqlite`));
        for (const file of order) importInto(copy, file, strategy);
        return contents(copy, strategy, (id) => known.has(id));
      });
      path.push(`all files into a ${name} computer by ${strategy}`);
      expect(results[1], told()).toEqual(results[0]);
    }
  }
  for (const at of computers) comesBackWhole(at, told());
  closeStores();
  rmSync(place, { recursive: true, force: true });
  return seen;
}

function concludeRequest(
  { store, db }: Computer,
  table: (typeof REQUEST_TABLES)[number],
  requestId: string,
  idempotencyKey: string,
  all: boolean,
) {
  if (table === "knowledge_candidate_requests") {
    const context = store.getKnowledgeCandidateContext({ requestId });
    if (context.outcome !== "knowledge_candidate_context") return;
    const text = `Fictional ${idempotencyKey}.`;
    const candidate = { kind: "gotcha" as const, title: text, body: text, rationale: text };
    const candidates = context.sessions.slice(0, 1).map(({ id }) => ({ ...candidate, sourceSessionId: id }));
    store.submitKnowledgeCandidates({ requestId, candidates });
  } else if (table === "agent_review_requests") {
    store.getAgentReviewContext({ requestId });
    const items = db
      .prepare(
        "SELECT item_kind, item_id FROM agent_review_request_items WHERE request_id = ? AND outcome IS NULL AND item_kind = 'decision' ORDER BY position",
      )
      .all(requestId);
    const verdicts = items.slice(0, all ? items.length : 1).map(({ item_id }) => ({
      itemKind: "decision" as const,
      itemId: String(item_id),
      verdict: "confirm" as const,
      reason: "Fictional.",
    }));
    store.submitAgentReviewVerdicts(asRead(store, { requestId, idempotencyKey, verdicts }));
  } else {
    const items = idsOf(
      db,
      "SELECT item_id AS id FROM outstanding_cleanup_request_items WHERE request_id = ? AND examined_submission_id IS NULL ORDER BY position",
      requestId,
    );
    const examinedItemIds = items.slice(0, all ? items.length : 1);
    store.submitOutstandingCleanupProposals({ requestId, idempotencyKey, examinedItemIds, proposals: [] });
  }
}

describe("three computers that exchange files", () => {
  it.each(Array.from({ length: HISTORIES }, (_, index) => FIRST_SEED + index))("keep every rule (seed %i)", (seed) => {
    const seen = history(seed);
    if (process.env.EXCHANGE_SEEN) console.log(JSON.stringify(seen));
  });
});
