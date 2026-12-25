// Synthetic worlds for the context-omission red team. Everything is fictional; nothing is read from a real database.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const repo = resolve(process.env.WI_REPO ?? ".");
const load = (path) => import(pathToFileURL(join(repo, path)).href);
export const { WorkIntelligenceStore } = await load("packages/storage/dist/index.js");
const { projectionSettler } = await load("packages/storage/bench/lib/settle-projections.mjs");
export const settle = await projectionSettler(repo);

export function world({ file = false, dir = mkdtempSync(join(tmpdir(), "wi-omission-")) } = {}) {
  const databasePath = file ? join(dir, "world.sqlite") : ":memory:";
  const store = new WorkIntelligenceStore(databasePath);
  const addProject = (name, status = "tracked") => {
    const root = join(dir, name);
    mkdirSync(root);
    const project = store.addProject(name, root);
    if (status !== "none") store.updateProject(project.id, { status });
    return { root, id: project.id };
  };
  let clock = Date.parse("2026-01-01T00:00:00.000Z");
  let sequence = 0;
  const session = (root, title, fields = {}) => {
    clock += 60_000;
    sequence += 1;
    const { summary = "", nextSteps = [], decisions = [], changedFiles = [], ...rest } = fields;
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s-${sequence}`,
      title,
      summary: summary || `Summary ${sequence}.`,
      workSummary: { outcomes: [], scope: [], decisions, verification: [], nextSteps },
      changedFiles,
      verification: { status: "passed" },
      completedAt: new Date(clock).toISOString(),
      ...rest,
    });
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
    return result.session.id;
  };
  const knowledge = (root, title, fields = {}) => {
    sequence += 1;
    const result = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `k-${sequence}`,
      kind: "gotcha",
      title,
      body: `Body ${sequence}.`,
      ...fields,
    });
    if (result.outcome !== "knowledge_recorded") throw new Error(JSON.stringify(result));
    return result.knowledge.id;
  };
  const close = () => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, databasePath, store, addProject, session, knowledge, close };
}

export function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** The answer in short: what is shown, what `omitted` says, the hint, and its served length. */
export function brief(context) {
  const relevant = context.relevant;
  const of = (section) => context.omitted?.find((entry) => entry.section === section);
  return {
    sessions: relevant.sessions.length,
    knowledge: relevant.knowledge.length,
    decisions: relevant.decisions.length,
    omittedSessions: of("relevant.sessions") ?? null,
    omittedKnowledge: of("relevant.knowledge") ?? null,
    hint: relevant.knowledgeHint ?? null,
    pendingShown: context.pendingOutstandingItems.length,
    recentSessions: context.recentSessions.length,
    recentKnowledge: context.recentKnowledge.length,
    chars: JSON.stringify(context).length,
  };
}
