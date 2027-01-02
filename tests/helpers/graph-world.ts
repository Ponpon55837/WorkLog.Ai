// Randomized synthetic worlds for the graph walk tests: projects, Sessions, Knowledge, Evidence and links with ties,
// voided and archived rows, removed links, a paused project and a hub Session. Synthetic data only.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { copyRows } from "./repro-fixture.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

export interface WorldShape {
  projects: number;
  sessions: number;
  knowledge: number;
  files: number;
  filePool: number;
  evidencePerSession: number;
  links: number;
  voided: number;
  archived: number;
  voidedEvidence: number;
  removedLinks: number;
  orphanShare: number;
  pausedProjects: number;
  hub: number;
  ties: boolean;
}

export interface World {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  /** Tracked projects first, in creation order; the paused ones are the last `pausedProjects`. */
  projects: Array<{ id: string; root: string }>;
  close: () => void;
}

/** The generator the bench uses, so a seed names one world. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random world shape for `seed`, small enough that one world is built in milliseconds. */
export function randomShape(random: () => number): WorldShape {
  const pick = (n: number) => Math.floor(random() * n);
  const shape: WorldShape = {
    projects: 1 + pick(4),
    sessions: pick(26),
    knowledge: pick(30),
    files: pick(7),
    filePool: 4 + pick(12),
    evidencePerSession: pick(5),
    links: pick(40),
    voided: [0, 0.1, 0.3][pick(3)]!,
    archived: [0, 0.2, 0.5][pick(3)]!,
    voidedEvidence: [0, 0.2][pick(2)]!,
    removedLinks: [0, 0.3][pick(2)]!,
    orphanShare: [0, 0.4, 1][pick(3)]!,
    pausedProjects: pick(2),
    hub: random() < 0.25 ? 20 + pick(60) : 0,
    ties: random() < 0.5,
  };
  if (shape.pausedProjects >= shape.projects) shape.pausedProjects = 0;
  return shape;
}

const time = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();

/** Builds a world: real writes for one template row per table, then copies of them, as the scale bench does. */
export function buildWorld(seed: number, shape: WorldShape): World {
  const random = mulberry32(seed);
  const pick = (n: number) => Math.floor(random() * n);
  const directory = makeTemporaryDirectory("work-intelligence-graph-world-");
  const store = new WorkIntelligenceStore(":memory:");
  const db = store.databaseHandle;
  const projects: Array<{ id: string; root: string; template: string; sessions: string[] }> = [];
  for (let index = 0; index < shape.projects; index += 1) {
    const root = join(directory, `p-${index}`);
    mkdirSync(root, { recursive: true });
    const project = store.addProject(`Project ${index}`, root);
    store.updateProject(project.id, { status: "tracked" });
    const done = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `t-${index}`,
      title: `Template ${index}`,
      summary: "Synthetic.",
      completedAt: time(0),
      changedFiles: ["src/t.ts"],
      verification: { status: "passed" },
    });
    if (done.outcome !== "finalized") throw new Error("Expected a template Session.");
    const knowledge = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `tk-${index}`,
        kind: "gotcha",
        title: "T",
        body: "T body.",
      },
      "agent",
    );
    if (knowledge.outcome !== "knowledge_recorded") throw new Error("Expected a template Knowledge item.");
    const evidence = store.attachEvidence({
      sessionId: done.session.id,
      kind: "url",
      reference: `https://example.test/${index}`,
    });
    if (evidence.outcome !== "evidence_attached") throw new Error("Expected a template Evidence item.");
    projects.push({ id: project.id, root, template: done.session.id, sessions: [done.session.id] });
  }
  // Coarse times make ties on completed_at, updated_at and captured_at.
  const step = shape.ties ? 3_600_000 : 1;
  const all: string[] = [];
  let evidenceCount = 0;
  db.exec("BEGIN");
  for (const [projectIndex, project] of projects.entries()) {
    const row = (sql: string) => db.prepare(sql).get(project.id) as Record<string, unknown>;
    const addSession = copyRows(db, "sessions", row("SELECT * FROM sessions WHERE project_id = ?"));
    const addKnowledge = copyRows(db, "knowledge", row("SELECT * FROM knowledge WHERE project_id = ?"));
    const addEvidence = copyRows(db, "evidence", row("SELECT * FROM evidence WHERE project_id = ?"));
    for (let index = 0; index < shape.sessions; index += 1) {
      const id = `s-${projectIndex}-${String(index).padStart(6, "0")}`;
      const files = Array.from({ length: pick(shape.files + 1) }, () => `src/f-${pick(shape.filePool)}.ts`);
      const completedAt = time(pick(shape.ties ? 40 : 4_000_000) * step);
      addSession({
        id,
        idempotency_key: id,
        title: `S ${id}`,
        completed_at: completedAt,
        started_at: completedAt,
        changed_files_json: JSON.stringify(files),
        voided_at: random() < shape.voided ? time(9_000_000_000) : null,
      });
      project.sessions.push(id);
      const evidence = shape.evidencePerSession ? pick(shape.evidencePerSession + 1) : 0;
      for (let item = 0; item < evidence; item += 1) {
        evidenceCount += 1;
        addEvidence({
          // Ids out of insertion order, so a tie on captured_at is broken by walk_seq, not by id.
          id: `e-${String((evidenceCount * 7_919) % 1_000_003).padStart(8, "0")}`,
          session_id: id,
          project_id: project.id,
          reference: `https://example.test/e/${evidenceCount}`,
          captured_at: time(pick(shape.ties ? 6 : 4_000_000) * step),
          voided_at: random() < shape.voidedEvidence ? time(9_000_000_000) : null,
        });
      }
    }
    for (let index = 0; index < shape.knowledge; index += 1) {
      const id = `k-${projectIndex}-${String(index).padStart(6, "0")}`;
      const updatedAt = time(pick(shape.ties ? 30 : 4_000_000) * step);
      addKnowledge({
        id,
        idempotency_key: id,
        title: `K ${id}`,
        session_id: random() < shape.orphanShare ? null : project.sessions[pick(project.sessions.length)],
        status: random() < shape.archived ? "archived" : "active",
        created_at: updatedAt,
        updated_at: updatedAt,
      });
    }
    all.push(...project.sessions);
  }
  const addLink = copyRows(db, "session_links", {
    id: "",
    session_id: "",
    related_session_id: "",
    relation: "related",
    source: "agent",
    created_at: time(0),
    removed_at: null,
  });
  const seen = new Set<string>();
  const link = (from: string, to: string, removed: boolean) => {
    // The database keeps one link per pair of Sessions.
    const pair = from < to ? `${from}|${to}` : `${to}|${from}`;
    if (from === to || seen.has(pair)) return;
    seen.add(pair);
    addLink({
      id: `l-${seen.size}`,
      session_id: from,
      related_session_id: to,
      relation: random() < 0.5 ? "continues" : "related",
      removed_at: removed ? time(1) : null,
    });
  };
  for (let index = 0; index < shape.links; index += 1)
    link(all[pick(all.length)]!, all[pick(all.length)]!, random() < shape.removedLinks);
  const hub = projects[0]!.sessions.at(-1)!;
  for (let index = 0; index < shape.hub; index += 1) {
    const other = all[pick(all.length)]!;
    if (random() < 0.5) link(hub, other, false);
    else link(other, hub, false);
  }
  db.exec("COMMIT");
  for (let index = 0; index < shape.pausedProjects; index += 1)
    store.updateProject(projects[projects.length - 1 - index]!.id, { status: "paused" });
  return {
    store,
    db,
    projects: projects.map(({ id, root }) => ({ id, root })),
    close: () => {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
