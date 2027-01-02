// One file of any choice of projects: 1, 2, all but one, all. The preview, the file and an import of it say the same.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MAX_PROJECT_DATA_VALUE_LENGTH,
  PROJECT_DATA_CARRIED_TABLES,
  type ProjectDataExport,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { observeReads } from "../helpers/observe-reads.js";
import { fixtureId, seedProjectDataWorld, type SeededProjectDataWorld } from "./project-data-world.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directory = makeTemporaryDirectory("wi-export-projects-");
const stores: WorkIntelligenceStore[] = [];
let world: SeededProjectDataWorld;
let store: WorkIntelligenceStore;
/** Alpha and Beta, then two more: Gamma is paused. */
let projectIds: string[];
/** A Session of each project. */
let sessions: string[];
let choices: Array<[string, string[]]>;

function addProject(target: WorkIntelligenceStore, folder: string, name: string): { id: string; session: string } {
  const projectRoot = join(folder, `planted-folder-${name}`);
  mkdirSync(projectRoot);
  const { id } = target.addProject(`Planted name ${name}`, projectRoot);
  target.updateProject(id, { status: "tracked" });
  const work = target.finalizeSession({
    projectRoot,
    idempotencyKey: `planted-key-${name}`,
    title: `Planted title ${name}`,
    summary: `Planted summary ${name}`,
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [`Planted step ${name}`] },
    changedFiles: [`planted/${name}.ts`],
    events: [{ type: "execution", summary: `Planted event ${name}` }],
  });
  if (work.outcome !== "finalized") throw new Error("Expected a Session.");
  const known = target.recordKnowledge(
    {
      projectRoot,
      sessionId: work.session.id,
      idempotencyKey: `planted-knowledge-${name}`,
      kind: "pattern",
      title: `Planted knowledge ${name}`,
      body: `Planted body ${name}`,
    },
    "agent",
  );
  expect(known.outcome).toBe("knowledge_recorded");
  return { id, session: work.session.id };
}

function empty(): WorkIntelligenceStore {
  const target = new WorkIntelligenceStore(":memory:");
  stores.push(target);
  return target;
}

const sizes = (tables: ProjectDataExport["tables"]) =>
  Object.fromEntries(PROJECT_DATA_CARRIED_TABLES.map((table) => [table, tables[table].length]));

function link(sessionId: string, relatedSessionId: string, linked = true): void {
  const { outcome } = store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked }, "agent");
  expect(outcome).toBe("session_link_updated");
}

function rewrite(summaryId: string, revision: number, overrides: unknown[]): void {
  store.databaseHandle
    .prepare(
      "INSERT INTO report_presentations (id, summary_id, revision, state_json, actor, created_at) VALUES (?, ?, ?, ?, 'web', ?)",
    )
    .run(
      `${summaryId}-${revision}`,
      summaryId,
      revision,
      JSON.stringify({ hidden: ["themes"], pinned: [], overrides }),
      "2026-09-27T12:06:00.000Z",
    );
}

const override = [{ section: "themes", ordinal: 0, title: "Rewritten by hand", detail: "" }];

beforeAll(() => {
  world = seedProjectDataWorld(directory);
  store = world.store;
  const more = ["gamma", "delta"].map((name) => addProject(store, directory, name));
  projectIds = [...world.projectIds, ...more.map(({ id }) => id)];
  sessions = [world.sessionIds[0][0], world.sessionIds[1][0], ...more.map(({ session }) => session)];
  link(sessions[2]!, sessions[3]!);
  link(sessions[3]!, world.sessionIds[0][1]);
  // Removed again: no link in use.
  link(sessions[2]!, sessions[1]!);
  link(sessions[2]!, sessions[1]!, false);
  store.updateProject(projectIds[2]!, { status: "paused" });
  choices = [
    ["one", [projectIds[0]!]],
    ["the paused one", [projectIds[2]!]],
    ["two", [projectIds[3]!, projectIds[1]!]],
    ["all but one", [projectIds[0]!, projectIds[1]!, projectIds[3]!]],
    ["all", projectIds],
  ];
});
afterAll(() => {
  store.close();
  for (const target of stores) target.close();
  rmSync(directory, { recursive: true, force: true });
});

describe("a file of the chosen projects", () => {
  it.each([0, 1, 2, 3, 4])("has what the preview says, and an empty computer takes all of it (choice %i)", (index) => {
    const [, chosen] = choices[index]!;
    const preview = store.previewProjectDataExport({ projectIds: chosen });
    const file = store.exportProjectData({ projectIds: chosen });
    expect({ projectIds: preview.projectIds }).toEqual(file.scope);
    expect(preview.counts).toEqual({
      sessions: file.tables.sessions.length,
      knowledge: file.tables.knowledge.length,
      knowledgePages: file.tables.knowledge_pages.length,
    });
    const target = empty();
    const result = target.importProjectData({ bundle: file });
    expect(result.conflictDetails).toEqual([]);
    expect(result.additions).toMatchObject(sizes(file.tables));
    expect(sizes(target.exportProjectData(everyProject(target)).tables)).toEqual(sizes(file.tables));
  });

  it.each([0, 1, 2, 3, 4])(
    "has the rows of each project's own file, and the links between them (choice %i)",
    (index) => {
      const [, chosen] = choices[index]!;
      const file = store.exportProjectData({ projectIds: chosen });
      const alone = chosen.map((projectId) => store.exportProjectData({ projectIds: [projectId] }));
      const session = new Map(file.tables.sessions.map((row) => [row.id, row.project_id]));
      for (const table of PROJECT_DATA_CARRIED_TABLES) {
        const rows =
          table === "session_links"
            ? file.tables[table].filter((row) => session.get(row.session_id!) === session.get(row.related_session_id!))
            : file.tables[table];
        const byId = (list: typeof rows) => list.map((row) => JSON.stringify(row)).sort();
        expect(byId(rows), table).toEqual(byId(alone.flatMap(({ tables }) => tables[table])));
      }
    },
  );

  it("does not name another project, its folder, its ids or its words", () => {
    const written = (chosen: string[]) => {
      const target = join(directory, `written-${chosen.length}.json`);
      store.writeProjectDataExport({ projectIds: chosen }, target);
      return readFileSync(target, "utf8").toLowerCase();
    };
    const text = written(projectIds.slice(0, 2));
    expect(text).not.toMatch(/planted/);
    for (const id of [...projectIds.slice(2), ...sessions.slice(2)]) expect(text).not.toContain(id);
    expect(written(projectIds)).toMatch(/planted name gamma/);
  });

  it("writes the same header for the same choice, whatever its order", () => {
    const [first, second] = projectIds as [string, string];
    const scope = { projectIds: [first, second].sort() };
    expect(store.exportProjectData({ projectIds: [second, first, second] }).scope).toEqual(scope);
    expect(store.previewProjectDataExport({ projectIds: [second, first, second] }).projectIds).toEqual(
      scope.projectIds,
    );
  });
});

describe("the preview of a choice", () => {
  it("counts the links in use to each project that is not chosen", () => {
    const [alpha, beta, gamma, delta] = projectIds as [string, string, string, string];
    const left = (chosen: string[]) =>
      Object.fromEntries(
        store.previewProjectDataExport({ projectIds: chosen }).linksLeftOut.map((item) => [item.projectId, item.links]),
      );
    expect(left([alpha])).toEqual({ [beta]: 3, [delta]: 1 });
    expect(left([beta])).toEqual({ [alpha]: 3 });
    expect(left([gamma])).toEqual({ [delta]: 1 });
    expect(left([alpha, beta])).toEqual({ [delta]: 1 });
    expect(left([gamma, delta])).toEqual({ [alpha]: 1 });
    expect(left(projectIds)).toEqual({});
  });

  it("counts the reports a person rewrote a part of, by their newest layout", () => {
    const [alpha, beta, gamma] = projectIds as [string, string, string];
    const edited = (chosen: string[]) => store.previewProjectDataExport({ projectIds: chosen }).editedReports;
    const own = fixtureId("report-summary-alpha");
    const ofAll = fixtureId("report-summary-all");
    // Hidden sections alone are a layout, not words.
    rewrite(own, 1, []);
    expect(edited(projectIds)).toBe(0);
    rewrite(own, 2, override);
    expect([edited([alpha]), edited([beta]), edited([gamma])]).toEqual([1, 0, 0]);
    // A report of all projects counts wherever a Session it cites is.
    store.databaseHandle
      .prepare("UPDATE report_summaries SET source_session_ids_json = ? WHERE id = ?")
      .run(JSON.stringify([sessions[0], sessions[1], "gone"]), ofAll);
    rewrite(ofAll, 2, override);
    expect([edited([alpha]), edited([beta]), edited([gamma]), edited(projectIds)]).toEqual([2, 1, 0, 2]);
    rewrite(ofAll, 3, []);
    expect([edited([alpha]), edited([beta])]).toEqual([1, 0]);
  });

  it("says of how many reports nobody can tell, apart from those changed by hand", () => {
    const [alpha, beta, gamma] = projectIds as [string, string, string];
    const counted = (chosen: string[]) => {
      const { editedReports, unreadableReports } = store.previewProjectDataExport({ projectIds: chosen });
      return [editedReports, unreadableReports];
    };
    const own = fixtureId("report-summary-alpha");
    const ofAll = fixtureId("report-summary-all");
    const db = store.databaseHandle;
    rewrite(own, 5, override);
    db.prepare("UPDATE report_presentations SET state_json = '{' WHERE summary_id = ? AND revision = 5").run(own);
    expect([counted([alpha]), counted([beta]), counted(projectIds)]).toEqual([
      [0, 1],
      [0, undefined],
      [0, 1],
    ]);
    // Which Sessions a report of all projects cites decides nothing while it has no words of a person.
    db.prepare("UPDATE report_summaries SET source_session_ids_json = '[' WHERE id = ?").run(ofAll);
    rewrite(ofAll, 5, []);
    expect(counted([gamma])).toEqual([0, undefined]);
    rewrite(ofAll, 6, override);
    expect([counted([gamma]), counted([alpha])]).toEqual([
      [0, 1],
      [0, 2],
    ]);
  });

  it("follows a project that is renamed, paused or deleted", () => {
    const folder = makeTemporaryDirectory("changes-", directory);
    const target = new WorkIntelligenceStore(join(folder, "here.db"), { backup: { directory: join(folder, "b") } });
    stores.push(target);
    const one = addProject(target, folder, "one");
    const two = addProject(target, folder, "two");
    const asked = { projectIds: [one.id, two.id] };
    const before = target.previewProjectDataExport(asked);
    target.updateProject(one.id, { name: "Renamed", status: "paused" });
    expect(target.previewProjectDataExport(asked)).toEqual(before);
    expect(target.exportProjectData(asked).tables.projects.map(({ name }) => name)).toContain("Renamed");
    target.deleteProject(one.id, "Renamed");
    for (const read of [() => target.previewProjectDataExport(asked), () => target.exportProjectData(asked)])
      expect(read).toThrow(expect.objectContaining({ code: "project_not_found" }));
    expect(() => target.exportProjectData(asked)).toThrow(one.id);
  });
});

describe("a choice that cannot be exported", () => {
  it("is refused when it is empty, and never means every project", () => {
    for (const read of ["previewProjectDataExport", "exportProjectData"] as const)
      expect(() => store[read]({ projectIds: [] })).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  it("names every project that is not here", () => {
    const asked = { projectIds: ["gone-one", projectIds[0]!, "gone-two"] };
    for (const read of ["previewProjectDataExport", "exportProjectData"] as const) {
      expect(() => store[read](asked)).toThrow(/gone-one.*gone-two/);
      expect(() => store[read](asked)).not.toThrow(projectIds[0]);
    }
  });

  it("stops at a value an import would refuse", () => {
    const target = empty();
    const folder = makeTemporaryDirectory("long-", directory);
    const { id } = addProject(target, folder, "long");
    const write = (length: number) =>
      target.databaseHandle.prepare("UPDATE sessions SET summary = ?").run("x".repeat(length));
    write(MAX_PROJECT_DATA_VALUE_LENGTH);
    expect(target.exportProjectData({ projectIds: [id] }).tables.sessions).toHaveLength(1);
    write(MAX_PROJECT_DATA_VALUE_LENGTH + 1);
    expect(() => target.exportProjectData({ projectIds: [id] })).toThrow(
      expect.objectContaining({ code: "export_too_large", limit: "values" }),
    );
  });
});

describe("the counts of every project", () => {
  it("are those of each project's own file", () => {
    const counts = store.listProjectDataCounts();
    expect(counts.map(({ projectId }) => projectId)).toEqual([...projectIds].sort());
    for (const { projectId, voidedSessions: _, ...rest } of counts)
      expect(rest).toEqual(store.previewProjectDataExport({ projectIds: [projectId] }).counts);
  });

  it("say how many of the works in each file are voided", () => {
    const [chosen] = projectIds;
    const { sessions } = store.exportProjectData({ projectIds: [chosen!] }).tables;
    const sessionId = String(sessions[0]!.id);
    const voided = () =>
      new Map(store.listProjectDataCounts().map(({ projectId, voidedSessions }) => [projectId, voidedSessions]));
    const inFile = (projectId: string) =>
      store
        .exportProjectData({ projectIds: [projectId] })
        .tables.sessions.filter((session) => session.voided_at !== null).length;
    store.setSessionVoid({ sessionId, voided: true, reason: "Synthetic." });
    expect(voided()).toEqual(new Map(projectIds.map((projectId) => [projectId, projectId === chosen ? 1 : 0])));
    for (const projectId of projectIds) expect(voided().get(projectId)).toBe(inFile(projectId));
    store.setSessionVoid({ sessionId, voided: false });
    expect(voided().get(chosen!)).toBe(0);
  });

  it("and the preview read only indexes, and no step more when projects that are not chosen grow", () => {
    const folder = makeTemporaryDirectory("steps-", directory);
    const target = empty();
    const { id, session } = addProject(target, folder, "chosen");
    const { session: other } = addProject(target, folder, "linked");
    target.linkSessions({ sessionId: session, relatedSessionId: other, relation: "related", linked: true }, "agent");
    const grow = (from: number, to: number) => {
      for (let index = from; index < to; index += 1) addProject(target, folder, `other-${index}`);
    };
    grow(0, 4);
    const read = () => observeReads(target.databaseHandle, () => target.previewProjectDataExport({ projectIds: [id] }));
    const before = read();
    for (const { sql, plan } of [
      ...before.reads,
      ...observeReads(target.databaseHandle, () => target.listProjectDataCounts()).reads,
    ])
      expect(plan, sql).not.toMatch(/SCAN (?!projects|json_each|cited|entry|value|layout|\()/);
    grow(4, 44);
    const after = read();
    expect(after.result).toEqual(before.result);
    // Ids are random, and a walk ends a step early at the last key of its index: a constant, where a row each is 40.
    expect(after.reads).toHaveLength(before.reads.length);
    for (const [index, { sql, vmSteps }] of after.reads.entries())
      expect(Math.abs((vmSteps ?? 0) - (before.reads[index]!.vmSteps ?? 0)), sql).toBeLessThanOrEqual(4);
  });

  // Both ends of a link are conditions an index could answer, and by both of them it is asked for every pair of Sessions.
  it("finds the links by one lookup for each Session, and none for each pair", () => {
    const { reads } = observeReads(store.databaseHandle, () => store.exportProjectData({ projectIds }));
    const links = reads.filter(({ sql }) => / FROM session_links /.test(sql));
    expect(links.length).toBeGreaterThan(0);
    for (const { sql, plan } of links) {
      expect(plan, sql).toMatch(/SEARCH session_links USING .*\(session_id=\?\)/);
      expect(plan, sql).not.toContain("related_session_id=?");
    }
  });
});
