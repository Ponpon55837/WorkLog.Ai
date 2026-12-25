// Shared setup of the issue census: loads the built product of WI_PRODUCT_ROOT (default: this checkout) and records one
// line per check. Only calls that exist on both `main` and the 1.8 line are used, unless a case tests for the call.
// Every project, file and text is fictional.
import { Buffer } from "node:buffer";
import console from "node:console";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const ROOT = resolve(process.env.WI_PRODUCT_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "../../.."));
const load = (path) => import(pathToFileURL(join(ROOT, path)).href);
export const storage = await load("packages/storage/dist/index.js");
const projectorPath = "packages/storage/dist/projector/projector.js";
const projector = existsSync(join(ROOT, projectorPath)) ? await load(projectorPath) : undefined;

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-census-")));
const stores = [];
const disposables = [];
process.on("exit", () => {
  for (const item of disposables) item.dispose();
  for (const store of stores) store.close();
  rmSync(scratch, { recursive: true, force: true });
});

mock.timers.enable({ apis: ["Date"], now: Date.UTC(2030, 0, 1) });
export const tick = (milliseconds = 60_000) => mock.timers.setTime(Date.now() + milliseconds);
export const setNow = (time) => mock.timers.setTime(time);

let folders = 0;
export function folder(name) {
  const path = join(scratch, `${(folders += 1)}`, name);
  mkdirSync(path, { recursive: true });
  return path;
}

export const EMPTY = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };

export function expectOutcome(result, outcome) {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result).slice(0, 300)}`);
  return result;
}

/** The sweep's work at once: `main` has no projections, so nothing is done there. */
export function buildProjections(store) {
  if (!projector) return;
  for (const projection of storage.PROJECTIONS)
    while (!projector.isProjectionCurrent(store.db, projection))
      for (const work of ["changes", "walk"])
        projector.runProjectionSlice(store.db, projection, work, { maxEntities: 500 });
}

export class World {
  constructor(name = "orchard", store = new storage.WorkIntelligenceStore(":memory:")) {
    this.store = store;
    if (!stores.includes(store)) stores.push(store);
    this.db = store.db;
    this.root = folder(name);
    this.project = store.addProject(name, this.root);
    store.updateProject(this.project.id, { status: "tracked" });
  }

  finalize(key, more = {}) {
    tick();
    const { nextSteps, decisions, ...rest } = more;
    return expectOutcome(
      this.store.finalizeSession({
        projectRoot: this.root,
        idempotencyKey: key,
        title: `Session ${key}`,
        summary: `${key} summary.`,
        workSummary: { ...EMPTY, ...(nextSteps ? { nextSteps } : {}), ...(decisions ? { decisions } : {}) },
        changedFiles: [],
        verification: { status: "passed" },
        ...rest,
      }),
      "finalized",
    );
  }

  session(key, more) {
    return this.finalize(key, more).session.id;
  }

  void(sessionId, voided = true) {
    tick();
    this.store.setSessionVoid({ sessionId, voided, ...(voided ? { reason: "Fictional mistake." } : {}) });
  }

  record(key, more = {}) {
    tick();
    return expectOutcome(
      this.store.recordKnowledge({
        projectRoot: this.root,
        idempotencyKey: key,
        kind: "gotcha",
        title: `Rule ${key}`,
        body: `${key} body.`,
        ...more,
      }),
      "knowledge_recorded",
    ).knowledge.id;
  }

  setStatus(knowledgeId, status) {
    tick();
    return this.store.updateKnowledge({ projectRoot: this.root, knowledgeId, status });
  }

  /** The Knowledge as the list gives it. */
  knowledge(id) {
    for (const status of ["active", "archived"]) {
      const found = this.store
        .searchKnowledge({ projectRoot: this.root, status, limit: 100 })
        .items.find((item) => item.id === id);
      if (found) return found;
    }
    return undefined;
  }

  /** The changes of one Knowledge, newest first: `main` answers a list, the 1.8 line a page. */
  history(knowledgeId) {
    const { history } = this.store.getKnowledgeHistory({ projectRoot: this.root, knowledgeId });
    return Array.isArray(history) ? history : history.items;
  }

  activeIds() {
    return this.store
      .searchKnowledge({ projectRoot: this.root, status: "active", limit: 100 })
      .items.map((item) => item.id)
      .sort();
  }

  export() {
    return JSON.parse(JSON.stringify(this.store.exportProjectData({ type: "project", projectId: this.project.id })));
  }
}

/** A second computer that got `source`'s project from a file. */
export function copyOf(source) {
  const store = new storage.WorkIntelligenceStore(":memory:");
  stores.push(store);
  store.importProjectData({ bundle: source.export() });
  store.updateProject(source.project.id, { status: "tracked" });
  const world = Object.create(World.prototype);
  return Object.assign(world, { store, db: store.db, root: source.root, project: source.project });
}

export const PATHS = ["bundle", "stream"];

/** The import request as the whole bundle or as the streaming reader hands it over. */
function importInput(path, bundle, strategy) {
  if (path === "bundle") return { bundle: JSON.parse(JSON.stringify(bundle)), strategy };
  const input = storage.readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle, strategy })), {
    envelope: "request",
    spillPath: join(folder("spill"), "import.spill"),
  });
  disposables.push(input);
  return input;
}

const sum = (counts = {}) => Object.values(counts).reduce((total, count) => total + count, 0);
/** `conflicts` as one number; the other counts stay by table. */
const totals = (part) => ({ ...part, conflicts: typeof part.conflicts === "number" ? part.conflicts : sum(part.conflicts) });

/** Preview, then import, the way the Web does. */
export function importInto(target, bundle, path = "bundle", strategy = "newer-wins") {
  tick();
  const preview = target.store.previewProjectDataImport(importInput(path, bundle, strategy));
  const result = target.store.importProjectData(importInput(path, bundle, strategy));
  return { preview: totals(preview), result: totals(result) };
}

const checks = [];
/** `symptom`: the reported problem itself (it must fail on `main`); `accept`: an acceptance item of the issue. */
function check(kind, item, text, actual, expected) {
  const ok = isDeepStrictEqual(actual, expected);
  checks.push({ kind, item, text, ok, ...(ok ? {} : { actual, expected }) });
}
export const symptom = (text, actual, expected) => check("symptom", "S", text, actual, expected);
export const accept = (item, text, actual, expected) => check("accept", item, text, actual, expected);
/** A fact worth reading that decides nothing. */
export const note = (text, value) => checks.push({ kind: "note", text, value });

export function done(issue) {
  console.log(JSON.stringify({ issue, root: process.env.WI_PRODUCT_LABEL ?? ROOT, checks }));
}
