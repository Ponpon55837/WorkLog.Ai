import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { attentionPage, shownReminders } from "./attention-pages.js";
import { buildProjections } from "./build-projections.js";
import { everyProject } from "./every-project.js";
import { importChoosing } from "./import-choices.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

/** One computer: a real store, a clock the test moves, and short names for the writes on Knowledge reports. */
const scratch: string[] = [];
const machines: Machine[] = [];
let clock = Date.UTC(2030, 0, 1, 8);
let keys = 0;

export function startClock(): void {
  clock = Date.UTC(2030, 0, 1, 8);
  keys = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
}

export function closeMachines(): void {
  vi.useRealTimers();
  for (const machine of machines.splice(0)) machine.store.close();
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
}

/** Each write happens a minute after the last one. */
export function tick(minutes = 1): string {
  clock += minutes * 60_000;
  vi.setSystemTime(clock);
  return new Date(clock).toISOString();
}

export const minutesAfter = (at: string, minutes: number): string =>
  new Date(Date.parse(at) + minutes * 60_000).toISOString();

export class Machine {
  public readonly store: WorkIntelligenceStore;
  public readonly db: DatabaseSync;
  public readonly root: string;
  public projectId = "";

  public constructor() {
    const directory = makeTemporaryDirectory("wi-feedback-");
    scratch.push(directory);
    this.root = join(directory, "Apiary");
    mkdirSync(this.root);
    this.store = new WorkIntelligenceStore(join(directory, "work.db"), {
      backup: { directory: join(directory, "backups") },
    });
    buildProjections(this.store);
    this.db = (this.store as unknown as { db: DatabaseSync }).db;
    machines.push(this);
  }

  public addProject(): this {
    this.projectId = this.store.addProject("Apiary", this.root).id;
    this.store.updateProject(this.projectId, { status: "tracked" });
    return this;
  }

  /** Another computer that has just imported everything of this one. */
  public copy(): Machine {
    const other = new Machine();
    other.receive(this.file());
    other.projectId = this.projectId;
    other.store.updateProjectLocation(this.projectId, other.root);
    other.store.updateProject(this.projectId, { status: "tracked" });
    return other;
  }

  public file() {
    return structuredClone(this.store.exportProjectData(everyProject(this.store)));
  }

  public receive(bundle: ReturnType<Machine["file"]>): void {
    tick();
    const result = importChoosing(this.store, { bundle, strategy: "newer-wins" });
    const refused = result.conflictDetails.filter(({ category }) => category !== "dependency");
    if (refused.length > 0) throw new Error(`Import conflicts: ${JSON.stringify(refused).slice(0, 400)}`);
  }

  public session({
    files = ["docs/other.md"],
    at,
    status = "passed",
  }: { files?: string[]; at?: string; status?: "passed" | "failed" } = {}): string {
    const time = tick();
    const key = `session-${(keys += 1)}`;
    const result = this.store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: "Fictional work.",
      completedAt: at ?? time,
      changedFiles: files,
      verification: { status },
    });
    if (!("session" in result)) throw new Error(`Expected a Session: ${result.outcome}`);
    return result.session.id;
  }

  /** `sessionId`: the Session the rule came from. */
  public rule({ sessionId, supersedesId }: { sessionId?: string; supersedesId?: string } = {}): string {
    tick();
    const result = this.store.recordKnowledge(
      {
        projectRoot: this.root,
        idempotencyKey: `rule-${(keys += 1)}`,
        kind: "gotcha",
        title: "Fictional rule",
        body: "Fictional rule body.",
        appliesTo: ["src/hive/frame.ts"],
        sessionId,
        supersedesId,
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") throw new Error(`Expected Knowledge: ${result.outcome}`);
    return result.knowledge.id;
  }

  public report(sessionId: string, knowledgeId: string, kind: "applied" | "contradicted") {
    tick();
    const result = this.store.updateSessionMetadata({ sessionId, [`${kind}KnowledgeIds`]: [knowledgeId] });
    if (result.outcome !== "updated") throw new Error(`Expected updated: ${result.outcome}`);
    return result;
  }

  public say(
    knowledgeId: string,
    kind: "applied" | "contradicted",
    { files = ["src/hive/frame.ts"], at }: { files?: string[]; at?: string } = {},
  ): string {
    const id = this.session({ files, at });
    this.report(id, knowledgeId, kind);
    return id;
  }

  /** Every report of a rule as an upgrade from 1.7 leaves it: nothing says which contradictions it saw. */
  public asUpgraded(knowledgeId: string): void {
    this.db.prepare("UPDATE knowledge_feedback SET seen_json = NULL WHERE knowledge_id = ?").run(knowledgeId);
  }

  public setVoided(sessionId: string, voided: boolean): void {
    tick();
    const result = this.store.setSessionVoid({ sessionId, voided, ...(voided ? { reason: "Fictional." } : {}) });
    if (result.outcome !== "session_void_updated") throw new Error(`Expected a void: ${result.outcome}`);
  }

  /** `sameInstant`: at the time of the write before, as two computers can confirm. */
  public confirm(knowledgeId: string, { sameInstant = false } = {}): void {
    if (!sameInstant) tick();
    const read = this.store.getKnowledgeHistory({ projectRoot: this.root, knowledgeId, view: "current" });
    if (read.outcome !== "knowledge_current") throw new Error(`Expected the record: ${read.outcome}`);
    const result = this.store.updateKnowledge(
      {
        projectRoot: this.root,
        knowledgeId,
        confirm: true,
        review: { seen: read.seen, reason: "Fictional check." },
      },
      "agent",
    );
    if (result.outcome !== "knowledge_updated") throw new Error(`Expected updated: ${result.outcome}`);
  }

  /** Takes the last confirmation back, as undoing the review it came from does. */
  public takeBack(knowledgeId: string): void {
    tick();
    const { knowledgeService } = this.store as unknown as {
      knowledgeService: { withdrawConfirmation(projectId: string, knowledgeId: string, since: string): unknown };
    };
    knowledgeService.withdrawConfirmation(this.projectId, knowledgeId, this.current(knowledgeId).lastConfirmedAt!);
  }

  /** The button of the web app: what the screen showed goes with it. Without `shown`, a caller from before 1.8. */
  public press(knowledgeId: string, shown?: string[]) {
    tick();
    const sent = { projectRoot: this.root, knowledgeId, confirm: true, seenContradictions: shown };
    const result = this.store.updateKnowledge(sent, "user");
    if (result.outcome !== "knowledge_updated") throw new Error(`Expected updated: ${result.outcome}`);
    return result;
  }

  public current(knowledgeId: string) {
    const result = this.store.getKnowledgeHistory({ projectRoot: this.root, knowledgeId, view: "current" });
    if (result.outcome !== "knowledge_current") throw new Error(`Expected the record: ${result.outcome}`);
    return result.knowledge;
  }

  public review(knowledgeId: string): "in doubt" | "settled" {
    return this.current(knowledgeId).review ? "in doubt" : "settled";
  }

  public liveReports(knowledgeId: string): number {
    return (
      this.db
        .prepare("SELECT COUNT(*) AS n FROM knowledge_feedback WHERE knowledge_id = ? AND reversed_at IS NULL")
        .get(knowledgeId) as { n: number }
    ).n;
  }

  public mark(knowledgeId: string): boolean {
    tick();
    const result = this.store.setKnowledgeConvention({ projectRoot: this.root, knowledgeId, confirmed: true });
    return result.outcome === "knowledge_updated";
  }

  public marked(knowledgeId: string): boolean {
    return Boolean(
      (
        this.db.prepare("SELECT convention_confirmed_at AS at FROM knowledge WHERE id = ?").get(knowledgeId) as {
          at: string | null;
        }
      ).at,
    );
  }

  /** How many Knowledge the count of what waits holds. */
  public waiting(): number {
    const counted = this.store.getWaitingKnowledge();
    if (counted.outcome !== "waiting_knowledge" || !counted.stale) throw new Error("Expected a count.");
    return counted.stale.listed;
  }

  /** The reminder of one record, shown or suppressed. */
  private reminder(knowledgeId: string) {
    for (const view of [undefined, "suppressed"] as const) {
      const { items } = attentionPage(this.store, { projectId: this.projectId, view, limit: 50, kind: "knowledge" });
      const found = shownReminders(items).find((item) => item.sourceId === knowledgeId);
      if (found) return { ...found, hidden: view === "suppressed" };
    }
    return undefined;
  }

  public shown(knowledgeId: string): string {
    const item = this.reminder(knowledgeId);
    return item ? `${item.reason ?? ""} ${item.hidden ? "hidden" : "shown"}`.trim() : "none";
  }

  public hide(knowledgeId: string): void {
    tick();
    const item = this.reminder(knowledgeId);
    if (!item) throw new Error("No reminder to hide.");
    const result = this.store.updateAttentionPreference({
      projectId: this.projectId,
      kind: "knowledge",
      sourceId: knowledgeId,
      sourceRevision: item.sourceRevision,
      expectedRevision: item.preference?.revision ?? 0,
      action: "hide",
    });
    if (result.outcome !== "attention_preference") throw new Error(`Expected a preference: ${result.outcome}`);
  }
}
