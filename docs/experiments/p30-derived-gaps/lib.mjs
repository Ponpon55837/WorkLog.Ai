// Shared by the scripts here: throwaway stores written through the built product (`pnpm build` first), and a report.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";

export const directory = mkdtempSync(join(tmpdir(), "p30-derived-gaps-"));
process.on("exit", () => rmSync(directory, { recursive: true, force: true }));

/** Day `n` of a past month, at noon. */
export const day = (n) => new Date(Date.UTC(2026, 8, n, 12)).toISOString();

export function must(result, outcome) {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result).slice(0, 400)}`);
  return result;
}

let stores = 0;
/** One computer: its own database file and one tracked project. `root` is shared, so an import finds the project. */
export class Computer {
  constructor(root = join(directory, "root")) {
    const home = join(directory, `computer-${(stores += 1)}`);
    mkdirSync(home, { recursive: true });
    mkdirSync(root, { recursive: true });
    this.root = root;
    this.store = new WorkIntelligenceStore(join(home, "facts.db"), { backup: { directory: join(home, "backups") } });
    this.db = this.store.db;
    this.writes = 0;
  }
  track(name = "Synthetic") {
    this.projectId = this.store.addProject(name, this.root).id;
    this.store.updateProject(this.projectId, { status: "tracked" });
    return this;
  }
  session(at, extra = {}) {
    const input = {
      projectRoot: this.root,
      idempotencyKey: `s-${stores}-${(this.writes += 1)}`,
      title: `Session ${this.writes}`,
      summary: "Synthetic.",
      completedAt: at,
      changedFiles: [],
      verification: { status: "passed" },
      ...extra,
    };
    return must(this.store.finalizeSession(input), "finalized").session.id;
  }
  knowledge(title = "Rule", body = "Synthetic.") {
    const input = { projectRoot: this.root, idempotencyKey: `k-${(this.writes += 1)}`, kind: "gotcha", title, body };
    return must(this.store.recordKnowledge(input), "knowledge_recorded").knowledge.id;
  }
  report(sessionId, kind, knowledgeId) {
    must(this.store.updateSessionMetadata({ sessionId, [`${kind}KnowledgeIds`]: [knowledgeId] }), "updated");
  }
  confirm(knowledgeId) {
    const input = { projectRoot: this.root, knowledgeId, confirm: true };
    return must(this.store.updateKnowledge(input), "knowledge_updated").knowledge.lastConfirmedAt;
  }
  void(sessionId, voided = true) {
    must(this.store.setSessionVoid({ sessionId, voided, reason: "Synthetic." }), "session_void_updated");
  }
  remove(sessionId) {
    this.void(sessionId);
    must(this.store.deleteSession(sessionId), "session_deleted");
  }
  export() {
    return JSON.parse(JSON.stringify(this.store.exportProjectData({ type: "project", projectId: this.projectId })));
  }
  import(bundle, strategy = "merge") {
    const result = must(this.store.importProjectData({ bundle, remap: [], strategy }), "project_data_imported");
    if (!this.projectId) {
      this.projectId = this.db.prepare("SELECT id FROM projects").get().id;
      this.store.updateProject(this.projectId, { status: "tracked" });
    }
    return result;
  }
}

let failures = 0;
export function check(name, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : `  ${detail}`}`);
}
/** A wrong version must break at least one expectation; prints which. */
export function mutant(name, broken) {
  check(`wrong version turns red: ${name}`, broken.length > 0, `(${broken.length}: ${broken.slice(0, 3).join("; ")})`);
}
export function finish() {
  console.log(failures === 0 ? "PASS" : `${failures} FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}
