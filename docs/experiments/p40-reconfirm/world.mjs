// The built product (WL_ROOT, default: this checkout) driven through its own write entries, with a clock that moves
// one minute per write. Nothing here changes the product. Fictional data only; everything is removed at exit.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = process.env.WL_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "../../..");
export const load = (path) => import(pathToFileURL(join(ROOT, path)).href);
const { WorkIntelligenceStore } = await load("packages/storage/dist/index.js");

export const scratch = mkdtempSync(join(tmpdir(), "wi-reconfirm-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const RealDate = Date;
export const clock = { now: RealDate.UTC(2030, 0, 1), skew: 0 };
globalThis.Date = class extends RealDate {
  constructor(...given) {
    super(...(given.length > 0 ? given : [clock.now + clock.skew]));
  }
  static now() {
    return clock.now + clock.skew;
  }
};
export const iso = (ms) => new RealDate(ms).toISOString();

let bad = 0;
export function check(name, holds, detail = "") {
  if (!holds) bad += 1;
  console.log(`${holds ? "ok " : "BAD"} ${name}${holds || !detail ? "" : `\n      ${detail}`}`);
}
export const finish = () => (process.exitCode = bad ? 1 : 0);
export const expect = (result, ...outcomes) => {
  if (!outcomes.includes(result?.outcome)) throw new Error(`Expected ${outcomes}: ${JSON.stringify(result).slice(0, 600)}`);
  return result;
};

let made = 0;
export class Computer {
  constructor(name, root, { skew = 0 } = {}) {
    Object.assign(this, { name, root, skew });
    mkdirSync(root, { recursive: true });
    const empty = join(scratch, "empty.sqlite");
    if (!existsSync(empty)) new WorkIntelligenceStore(empty).close();
    this.file = join(scratch, `${(made += 1)}-${name}.sqlite`);
    copyFileSync(empty, this.file);
    // Permanent deletion writes a backup beside the file; a folder per run keeps them out of the way.
    this.store = new WorkIntelligenceStore(this.file);
    this.db = this.store.db;
    this.db.exec("PRAGMA synchronous = OFF");
  }
  tick() {
    clock.now += 60_000;
    clock.skew = this.skew;
  }
  project() {
    this.tick();
    this.projectId = this.store.addProject("Orchard", this.root).id;
    this.store.updateProject(this.projectId, { status: "tracked" });
    return this;
  }
  knowledge(key = "rule") {
    this.tick();
    return expect(this.store.recordKnowledge({ projectRoot: this.root, idempotencyKey: key, kind: "gotcha", title: `Orchard ${key}`, body: `${key} body.`, appliesTo: [] }), "knowledge_recorded").knowledge.id;
  }
  session(key, fields = {}) {
    this.tick();
    return expect(this.store.finalizeSession({ projectRoot: this.root, idempotencyKey: key, title: `Session ${key}`, summary: `Fictional ${key}.`, workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] }, changedFiles: [], verification: { status: "passed" }, ...fields }), "finalized");
  }
  metadata(sessionId, fields) {
    this.tick();
    return this.store.updateSessionMetadata({ projectRoot: this.root, sessionId, ...fields });
  }
  confirm(knowledgeId) {
    this.tick();
    return expect(this.store.updateKnowledge({ projectRoot: this.root, knowledgeId, confirm: true }), "knowledge_updated");
  }
  setVoid(sessionId, voided) {
    this.tick();
    return expect(this.store.setSessionVoid({ sessionId, voided, ...(voided ? { reason: "Fictional reason." } : {}) }), "session_void_updated");
  }
  export() {
    this.tick();
    return structuredClone(this.store.exportProjectData({ type: "project", projectId: this.projectId }));
  }
  import(bundle, strategy = "newer-wins") {
    this.tick();
    const result = this.store.importProjectData({ bundle: structuredClone(bundle), strategy });
    this.projectId ??= bundle.tables.projects[0].id;
    this.store.updateProject(this.projectId, { status: "tracked" });
    return result;
  }
  row(id) {
    return this.db.prepare("SELECT last_confirmed_at AS at, last_confirmed_session_id AS session, review_json AS review, updated_at AS updated FROM knowledge WHERE id = ?").get(id);
  }
  reports(id) {
    return this.db.prepare("SELECT session_id AS session, kind, occurred_at AS at FROM knowledge_feedback WHERE knowledge_id = ? ORDER BY rowid").all(id);
  }
  /** What a person (the Knowledge list of the web page) and an Agent (search and the review queue) are shown. */
  asks(id) {
    this.tick();
    const { items } = expect(this.store.searchKnowledge({ projectRoot: this.root, status: "active", limit: 100 }), "knowledge");
    const web = Boolean(items.find((item) => item.id === id)?.review);
    const context = this.store.getContext(this.root);
    const agent = JSON.stringify(context).includes('"needsReview":true');
    const request = this.store.requestAgentReview({ projectRoot: this.root, idempotencyKey: `ask-${(made += 1)}` });
    return { web, agent, queued: request.outcome === "agent_review_request" };
  }
  close() {
    this.store.close();
  }
}
