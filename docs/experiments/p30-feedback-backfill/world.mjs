// Shared by the scripts: a store of either build seen as one computer, and the report they print.
import { performance } from "node:perf_hooks";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { threadId } from "node:worker_threads";
import { directory } from "./replica.mjs";

export const root = join(directory, "root");
mkdirSync(root, { recursive: true });
export const PERSON = "manual_confirm";

export function must(result, outcome) {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result).slice(0, 400)}`);
  return result;
}

let writes = 0;
const me = `${process.pid}-${threadId}`;
export class Computer {
  constructor(Store, path = ":memory:") {
    this.store = new Store(path, { backup: { directory: join(directory, "backups") } });
    this.db = this.store.db;
    this.adopt();
  }
  /** These stores are thrown away: no write has to survive a power cut. */
  fast() {
    this.db.exec("PRAGMA synchronous = OFF");
    return this;
  }
  adopt() {
    this.projectId = this.db.prepare("SELECT id FROM projects").get()?.id;
    return this;
  }
  track() {
    this.projectId = this.store.addProject("Synthetic", root).id;
    this.store.updateProject(this.projectId, { status: "tracked" });
    return this;
  }
  session(at) {
    writes += 1;
    return must(
      this.store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `s-${me}-${writes}`,
        title: `Session ${writes}`,
        summary: "Synthetic.",
        completedAt: at,
        changedFiles: [],
        verification: { status: "passed" },
      }),
      "finalized",
    ).session.id;
  }
  knowledge(title = "Rule") {
    writes += 1;
    return must(
      this.store.recordKnowledge({
        projectRoot: root,
        idempotencyKey: `k-${me}-${writes}`,
        kind: "gotcha",
        title: `${title} ${writes}`,
        body: "Synthetic.",
      }),
      "knowledge_recorded",
    ).knowledge.id;
  }
  /** The receipt, whatever its outcome: a voided Session is refused. */
  report(sessionId, kind, knowledgeId) {
    return this.store.updateSessionMetadata({ sessionId, [`${kind}KnowledgeIds`]: [knowledgeId] });
  }
  confirm(knowledgeId) {
    return must(this.store.updateKnowledge({ projectRoot: root, knowledgeId, confirm: true }), "knowledge_updated")
      .knowledge.lastConfirmedAt;
  }
  /** Withdraws the person's confirmation made at `at`; answers whether it did. */
  withdraw(knowledgeId, at) {
    return this.store.knowledgeService.withdrawConfirmation(this.projectId, knowledgeId, at).withdrawn;
  }
  void(sessionId, voided = true) {
    must(this.store.setSessionVoid({ sessionId, voided, reason: "Synthetic." }), "session_void_updated");
  }
  remove(sessionId) {
    if (!this.db.prepare("SELECT voided_at FROM sessions WHERE id = ?").get(sessionId).voided_at) this.void(sessionId);
    must(this.store.deleteSession(sessionId), "session_deleted");
  }
  export() {
    return JSON.parse(JSON.stringify(this.store.exportProjectData({ type: "project", projectId: this.projectId })));
  }
  import(bundle, strategy = "newer-wins") {
    const result = must(this.store.importProjectData({ bundle, remap: [], strategy }), "project_data_imported");
    if (!this.projectId) {
      this.adopt();
      this.store.updateProject(this.projectId, { status: "tracked" });
    }
    return result;
  }
  rows(knowledgeId) {
    return this.db
      .prepare("SELECT * FROM knowledge_feedback WHERE knowledge_id = ? ORDER BY occurred_at, session_id, kind, id")
      .all(knowledgeId);
  }
  close() {
    this.store.close();
  }
}

/** Imports both ways until neither side writes; the number of rounds, or undefined when `limit` rounds do not settle. */
export function settle(a, b, strategy = "newer-wins", limit = 5) {
  for (let round = 1; round <= limit; round += 1) {
    const toB = b.import(a.export(), strategy).changed;
    const toA = a.import(b.export(), strategy).changed;
    if (!toA && !toB) return round;
  }
  return undefined;
}

let failures = 0;
export function check(name, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : `  ${detail}`}`);
}
/** A wrong version has to break at least one expectation; prints how many and the first ones. */
export function red(name, broken) {
  check(`wrong version turns red: ${name}`, broken.length > 0, `(${broken.length}: ${broken.slice(0, 2).join("; ")})`);
}
export function finish(startedAt) {
  console.log(
    `time ${((performance.now() - startedAt) / 1000).toFixed(1)} s, Node ${process.version}, ${process.arch}`,
  );
  console.log(failures === 0 ? "PASS" : `${failures} FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}
