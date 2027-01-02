// A decision whose one part a cleanup review closed on some Sessions, on one computer or on two that exchange files.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import type { DecisionFollowUp, ProjectDataExport } from "../../packages/core/src/index.js";
import { newVersionAuthor } from "../../packages/storage/src/row-versions.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { importChoosing } from "./import-choices.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

const PART = "Give the other list its total";
const START = Date.UTC(2026, 0, 5, 9);
const DAY = 86_400_000;

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

export type VerdictStatus = "completed" | "not_needed" | "acknowledged";

export class Computer {
  public readonly db: DatabaseSync;
  private projectId: string | undefined;
  private writes = 0;

  public constructor(
    public readonly store: WorkIntelligenceStore,
    private readonly root: string,
  ) {
    this.db = store.databaseHandle;
    this.db.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
  }

  public get project(): string {
    this.projectId ??= String(this.db.prepare("SELECT id FROM projects").get()!.id);
    return this.projectId;
  }

  public track(): this {
    this.store.updateProject(this.store.addProject("Fictional", this.root).id, { status: "tracked" });
    return this;
  }

  public finalize(more: Record<string, unknown> = {}): string {
    const write = (this.writes += 1);
    const result = this.store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: `write-${write}`,
      title: `Session ${write}`,
      summary: "Fictional work.",
      completedAt: new Date(START + write * DAY).toISOString(),
      changedFiles: [],
      verification: { status: "passed" },
      ...more,
    } as never);
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
    return result.session.id;
  }

  /** A decision that leaves one part. */
  public leavePart(): void {
    this.finalize({
      workSummary: {
        outcomes: [],
        scope: [],
        verification: [],
        decisions: [
          {
            text: "Show the true total on every list.",
            origin: "user_requested",
            places: [{ place: "The list", nextStep: 0 }],
          },
        ],
        nextSteps: [PART],
      },
    });
  }

  /** `leavePart`, and `evidence` Sessions a review closes the part on; their ids. */
  public closeOn(evidence: number, status: VerdictStatus = "completed"): string[] {
    this.leavePart();
    const sessions = Array.from({ length: evidence }, () => this.finalize());
    this.review(sessions, status);
    return sessions;
  }

  public get part(): string {
    return String(this.db.prepare("SELECT id FROM outstanding_items").get()!.id);
  }

  public review(evidenceSessionIds: string[], status: VerdictStatus = "completed"): void {
    const itemId = this.part;
    const made = this.store.createOutstandingCleanupRequest({ projectId: this.project, idempotencyKey: "ask" });
    if (made.outcome !== "outstanding_cleanup_request_created") throw new Error(made.outcome);
    const result = this.store.submitOutstandingCleanupProposals({
      requestId: made.request.id,
      idempotencyKey: "review",
      examinedItemIds: [itemId],
      proposals: [{ itemId, status, reason: "Checked.", evidenceSessionIds }],
    });
    if (result.outcome !== "outstanding_cleanup_proposals_submitted") throw new Error(JSON.stringify(result));
  }

  public void(sessionId: string, voided = true): void {
    this.store.setSessionVoid({ sessionId, voided, ...(voided ? { reason: "Fictional." } : {}) });
  }

  public purge(sessionId: string): void {
    this.void(sessionId);
    const { outcome } = this.store.deleteSession(sessionId);
    if (outcome !== "session_deleted") throw new Error(outcome);
  }

  public file(): ProjectDataExport {
    return this.store.exportProjectData({ projectIds: [this.project] });
  }

  /** Every difference takes the copy that was changed last. */
  public take(bundle: ProjectDataExport): void {
    const { planDigest } = this.store.previewProjectDataImport({ bundle, strategy: "newer-wins" });
    importChoosing(this.store, { bundle, strategy: "newer-wins", expectedPlanDigest: planDigest }, "newer");
    this.store.updateProject(this.project, { status: "tracked" });
  }

  /** The one decision's follow-up, which the list, its state's page and the counts must agree on. */
  public followUp(): DecisionFollowUp {
    const query = { origin: "user_requested", status: "all" } as const;
    const list = this.store.listSessionDecisions(query);
    if (list.outcome !== "session_decisions") throw new Error(list.outcome);
    const followUp = list.items[0]!.followUp!;
    const page = this.store.listSessionDecisions({ ...query, followUp: followUp.state });
    if (page.outcome !== "session_decisions" || page.total !== 1 || list.followUpCounts![followUp.state] !== 1)
      throw new Error(`${followUp.state} is miscounted.`);
    return followUp;
  }
}

/** `count` computers with databases of their own; the first tracks the project, another gets it from a file. */
export function computers(count = 1): Computer[] {
  const directory = makeTemporaryDirectory("cleanup-evidence-");
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "root");
  mkdirSync(root);
  return Array.from({ length: count }, (_, index) => {
    const store = new WorkIntelligenceStore(join(directory, `${index}.db`), {
      backup: { directory: join(directory, `backups-${index}`) },
    });
    cleanups.push(() => store.close());
    const computer = new Computer(store, root);
    return index === 0 ? computer.track() : computer;
  });
}

/** Each takes the file the other had before. */
export function exchange(one: Computer, other: Computer): void {
  const file = one.file();
  one.take(other.file());
  other.take(file);
}
