// Copied from docs/experiments/p27-report-source-change/world.mjs at 81663446aba2d3f872d041a05bdcfabf3c58ad40. What
// differs: the product is a patched copy (`copy.mjs`), so the stamp is `sessions.content_seq` and R is
// `report_synthesis_requests.read_revision`, both written by that copy; and a backup can be taken and restored.
//
// Two computers are two database files with their own clocks; what passes between them is the product's own export and
// import. Every step is done by the product and told to `History`, and after every step the two must say the same thing.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { mock } from "node:test";
import { load } from "./copy.mjs";
import { evidenceAtStart, evidenceOfRead, evidenceThatTravels, restampContent } from "./report-rules.mjs";
import { History } from "./report-truth.mjs";

export const VARIANT = process.env.P27_VARIANT ?? "column";
export const product = await load(VARIANT);

const MINUTE = 60_000;
/** T of every scenario: the minute a report starts to be read. */
const START = Date.UTC(2026, 8, 16, 12);
mock.timers.enable({ apis: ["Date"], now: START });

const scratch = mkdtempSync(join(tmpdir(), "p27-content-seq-reports-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const template = join(scratch, "template.db");
{
  const store = new product.WorkIntelligenceStore(template, { backup: { directory: join(scratch, "backups") } });
  store.close();
}

export const isoAt = (minutes) => new Date(START + Math.round(minutes * MINUTE)).toISOString();

/** The answer, when its outcome is the one the script needs. */
export function expect(result, outcome) {
  if (result?.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result).slice(0, 400)}`);
  return result;
}

// Assembled here so that no file holds a text shaped like a credential.
const OLD_SECRET = ["ghp", "Ab1".repeat(12)].join("_");
let worlds = 0;

class Computer {
  constructor(directory, name, offsetMinutes) {
    this.name = name;
    this.offset = offsetMinutes;
    this.file = join(directory, `${name}.db`);
    this.backup = { directory: join(directory, `${name}-backups`) };
    copyFileSync(template, this.file);
    this.evidence = new Map();
    this.open();
  }

  open() {
    this.store = new product.WorkIntelligenceStore(this.file, { backup: this.backup });
    this.db = this.store.db;
  }
}

export class World {
  #directory = join(scratch, `world-${(worlds += 1)}`);
  #ids = new Map();
  #requests = new Map();
  #cursors = new Map();
  #files = new Map();
  #computers = new Map();
  #keys = 0;

  /** `clocks`: minutes each computer's clock is ahead of the true time. `wrongStamp`: a wrong content condition. */
  constructor({ clocks = {}, wrongStamp } = {}) {
    this.history = new History();
    this.root = join(this.#directory, "project");
    mkdirSync(this.root, { recursive: true });
    for (const name of ["A", "B"]) this.#computers.set(name, new Computer(this.#directory, name, clocks[name] ?? 0));
    const [a, b] = this.#computers.values();
    if (wrongStamp) for (const { db } of [a, b]) restampContent(db, wrongStamp);
    this.#clock(a, -900);
    this.projectId = a.store.addProject("Fictional", this.root).id;
    a.store.updateProject(this.projectId, { status: "tracked" });
    this.track = () => b.store.updateProject(this.projectId, { status: "tracked" });
  }

  close() {
    for (const { store } of this.#computers.values()) store.close();
    rmSync(this.#directory, { recursive: true, force: true });
  }

  computer(name) {
    return this.#computers.get(name);
  }

  id(name) {
    return this.#ids.get(name);
  }

  /** Whether the report is on this computer: written there, or arrived. */
  holds(name, report) {
    const sql = "SELECT COUNT(*) AS n FROM report_synthesis_requests WHERE id = ?";
    return this.#requests.has(report) && this.computer(name).db.prepare(sql).get(this.#requests.get(report)).n === 1;
  }

  #clock(computer, minutes) {
    const now = START + Math.round((minutes + computer.offset) * MINUTE);
    mock.timers.setTime(now);
    return now;
  }

  #key() {
    return `key-${worlds}-${(this.#keys += 1)}`;
  }

  /** `[computer, minute, operation, ...arguments]`: the minute is the true time, T is 0. */
  run(steps) {
    for (const [on, at, operation, ...rest] of steps) {
      const computer = this.computer(on);
      const clock = this.#clock(computer, at);
      this[`_${operation}`](computer, clock, ...rest);
      this.check(`${on} ${at} ${operation}`);
    }
    return this;
  }

  /** The product holds what the history says, on both computers. */
  check(step) {
    for (const { name, store } of this.#computers.values()) {
      const expected = [...this.history.sources(name)].map(([source, { content }]) => [this.id(source), content]);
      for (const [id, content] of expected) {
        const row = store.getSessionById(id);
        const actual = row && {
          title: row.title,
          summary: row.summary,
          outcomes: row.workSummary.outcomes,
          verification: row.verification?.status,
          files: row.changedFiles,
          voided: row.voided !== undefined,
        };
        if (JSON.stringify(actual) !== JSON.stringify(content))
          throw new Error(`After ${step}, ${name} holds ${JSON.stringify(actual)}, not ${JSON.stringify(content)}`);
      }
      const stored = store.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n;
      if (stored !== expected.length) throw new Error(`After ${step}, ${name} holds ${stored} Sessions`);
    }
  }

  _create({ name, store }, clock, source) {
    const content = {
      title: `Work ${source}`,
      summary: `Summary ${source}.`,
      outcomes: [`Outcome ${source}.`],
      verification: "passed",
      files: [`src/${source}.ts`],
      voided: false,
    };
    const { title, summary, outcomes, verification, files } = content;
    const result = store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: this.#key(),
      title,
      summary,
      workSummary: { outcomes, scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: files,
      verification: { status: verification },
    });
    this.#ids.set(source, expect(result, "finalized").session.id);
    this.history.create(name, source, content, clock);
  }

  _edit({ name, store }, clock, source, field, value) {
    const sessionId = this.id(source);
    const key = { sessionId, idempotencyKey: this.#key() };
    if (field === "title") expect(store.updateSessionTitle({ sessionId, title: value }), "title_updated");
    else if (field === "summary")
      expect(store.updateSessionSummary({ ...key, summary: value, mode: "replace" }), "summary_updated");
    else if (field === "outcomes")
      expect(
        store.updateSessionWorkSummary({
          ...key,
          mode: "replace",
          workSummary: { outcomes: value, scope: [], decisions: [], verification: [], nextSteps: [] },
        }),
        "work_summary_updated",
      );
    else if (field === "verification") expect(store.updateSessionVerification(sessionId, { status: value }), "updated");
    else if (field === "files")
      expect(store.updateSessionMetadata({ sessionId, changedFiles: value, changedFilesMode: "replace" }), "updated");
    else throw new Error(`No field ${field}`);
    this.history.write(name, source, { [field]: value }, clock);
  }

  _link({ name, store }, clock, source, other) {
    const ids = { sessionId: this.id(source), relatedSessionId: this.id(other) };
    const input = { ...ids, relation: "related", linked: true };
    // The same link again is no write.
    if (expect(store.linkSessions(input), "session_link_updated").duplicate) return;
    for (const each of [source, other]) this.history.touch(name, each, clock);
  }

  _evidence({ name, store }, clock, source) {
    const reference = `command-${this.#key()}`;
    expect(store.attachEvidence({ sessionId: this.id(source), kind: "command", reference }), "evidence_attached");
    this.history.touch(name, source, clock);
  }

  _void({ name, store }, clock, source, voided = true) {
    const input = { sessionId: this.id(source), voided, ...(voided ? { reason: "Synthetic." } : {}) };
    expect(store.setSessionVoid(input), "session_void_updated");
    this.history.write(name, source, { voided }, clock);
  }

  _restore(computer, clock, source) {
    this._void(computer, clock, source, false);
  }

  _delete({ name, store }, _clock, source) {
    expect(store.deleteSession(this.id(source)), "session_deleted");
    this.history.delete(name, source);
  }

  /** A text an older version stored before it masked such a value: no write path of today leaves one. */
  _oldSecret({ name, db }, _clock, source) {
    const summary = `Used ${OLD_SECRET} once.`;
    db.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(summary, this.id(source));
    this.history.write(name, source, { summary });
  }

  /** The maintenance command that masks stored texts; it runs with the App closed. */
  _mask(computer, _clock, source) {
    computer.store.close();
    product.redactDatabase({ databasePath: computer.file, apply: true, backup: computer.backup });
    computer.open();
    const { summary } = computer.store.getSessionById(this.id(source));
    if (summary.includes(OLD_SECRET)) throw new Error("The stored secret was not masked");
    this.history.write(computer.name, source, { summary });
  }

  _backup({ name, store }, _clock, file) {
    this.#files.set(file, { backup: join(store.backupDirectory, store.createBackup().created.fileName) });
    this.history.backup(name, file);
  }

  /** The whole database is put back, with the App closed. */
  _restoreBackup(computer, _clock, file) {
    computer.store.close();
    product.restoreDatabase({
      source: this.#files.get(file).backup,
      databasePath: computer.file,
      upgradeAllowedAt: null,
      initializeStaging: (database) => product.initializeWorkIntelligenceDatabase(database, ":memory:"),
      backupDirectory: computer.backup.directory,
    });
    computer.open();
    this.history.restoreBackup(computer.name, file);
  }

  _export({ name, store, evidence }, _clock, file) {
    const bundle = JSON.stringify(store.exportProjectData({ type: "project", projectId: this.projectId }));
    this.#files.set(file, { bundle, evidence: globalThis.structuredClone([...evidence]) });
    this.history.export(name, file);
  }

  _import(computer, _clock, file, strategy = "newer-wins") {
    const { bundle, evidence } = this.#files.get(file);
    const input = { bundle: JSON.parse(bundle), remap: [], strategy };
    this.imported = expect(computer.store.importProjectData(input), "project_data_imported");
    if (computer.store.getProjectById(this.projectId)?.status !== "tracked") this.track();
    this.history.import(computer.name, file, strategy === "newer-wins");
    for (const [report, held] of evidence)
      if (!computer.evidence.has(report)) computer.evidence.set(report, evidenceThatTravels(held));
  }

  /** The Agent takes the request: T is what the product stores as `started_at`. `limit` leaves sources for `page`. */
  _start(computer, _clock, report, limit = 100) {
    const { store, name, evidence } = computer;
    const asked = store.createReportSynthesisRequest({
      period: "month",
      date: isoAt(0).slice(0, 10),
      projectId: this.projectId,
    });
    const requestId = expect(asked, "report_synthesis_request").request.id;
    this.#requests.set(report, requestId);
    this.history.startReport(name, report);
    const context = expect(store.getReportSynthesisContext({ requestId, limit }), "report_context");
    evidence.set(report, evidenceAtStart());
    this.#read(computer, report, context);
  }

  _page(computer, _clock, report) {
    const query = { requestId: this.#requests.get(report), cursor: this.#cursors.get(report), limit: 100 };
    this.#read(computer, report, expect(computer.store.getReportSynthesisContext(query), "report_context"));
  }

  #read({ name, db, evidence }, report, context) {
    const names = new Map([...this.#ids].map(([source, id]) => [id, source]));
    this.#cursors.set(report, context.completeness.nextCursor);
    this.history.read(
      name,
      report,
      context.sessions.map(({ id }) => names.get(id)),
    );
    evidenceOfRead(
      db,
      evidence.get(report),
      context.sessions.map(({ id }) => id),
    );
  }

  _save({ store }, _clock, report) {
    const sourceSessionIds = this.history.reportSources(report).map((source) => this.id(source));
    const block = { title: "Synthetic", detail: "Synthetic.", sourceSessionIds: sourceSessionIds.slice(0, 1) };
    const saved = store.saveReportSummary({
      requestId: this.#requests.get(report),
      title: `Report ${report}`,
      executiveSummary: "Synthetic.",
      highlights: [block],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds,
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    });
    this.#ids.set(`report:${report}`, expect(saved, "report_summary_saved").summary.id);
  }

  /** Another product call at this computer's time, one that changes no Session. */
  _act({ store }, _clock, act) {
    act(store);
  }

  /** The upgrade: a report written before the new evidence existed holds only what the product stores today. */
  _forget({ db, evidence }, _clock, report) {
    evidence.set(report, evidenceThatTravels({}));
    db.prepare("UPDATE report_synthesis_requests SET read_revision = NULL WHERE id = ?").run(
      this.#requests.get(report),
    );
  }

  /** What a rule may read: the database of one computer, the report's request and the evidence kept there. */
  question(name, report) {
    const { db, evidence } = this.computer(name);
    const sources = this.history.reportSources(report);
    return {
      db,
      requestId: this.#requests.get(report),
      evidence: evidence.get(report) ?? {},
      ids: sources.map((source) => this.id(source)),
      sources,
    };
  }
}
