/** The list of what waits for a person, and the choices a person makes about it. */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  AttentionKind,
  AttentionPreferenceResult,
  AttentionQuery,
  AttentionResult,
  PolicyDecision,
  PutAwayRecord,
  UpdateAttentionPreference,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { type ReminderFacts, seenRevisionOf, sourceRevisionOf } from "./attention-facts.js";
import { attentionItemId, AttentionItems } from "./attention-items.js";
import { AttentionSources } from "./attention-sources.js";
import { AttentionWalk, throwIfUpgraded, type AttentionWalkDependencies } from "./attention-walk.js";
import { refusal } from "./policy-helper.js";
import { KNOWLEDGE_PAGE_STATE } from "./projector/knowledge-page-state.js";
import { catchUpForRead } from "./projector/read-gate.js";
import { SESSION_PATHS } from "./projector/session-paths.js";
import { admission, UNDER_LOCK, writeAdmitted } from "./observation-stamp.js";

const REQUEST_KINDS = ["synthesis", "backfill"] as const;

export interface AttentionDependencies extends AttentionWalkDependencies {
  readonly readOnly: boolean;
  checkProjectById(projectId: string): PolicyDecision;
  /** Marks the requests an Agent left, those of the project when one is given. */
  refreshRequests(kind: (typeof REQUEST_KINDS)[number], projectId?: string): void;
}

export class AttentionPreferenceError extends Error {
  public constructor(public readonly code: "conflict" | "not_found") {
    super(code);
    this.name = "AttentionPreferenceError";
  }
}

export class AttentionService {
  private readonly walk: AttentionWalk;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: AttentionDependencies,
  ) {
    this.walk = new AttentionWalk(db, dependencies);
  }

  public list(query: AttentionQuery = {}): AttentionResult {
    if (query.projectId) {
      const decision = this.dependencies.checkProjectById(query.projectId);
      if (!decision.allowed) return refusal(decision, { projectId: query.projectId });
    }
    this.catchUp();
    // Between two pages nothing is moved by the read itself.
    const page = this.walk.page(query, query.cursor === undefined ? this.unrefreshed(query) : []);
    return "outcome" in page ? page : { outcome: "attention", ...page };
  }

  /** The records the reminders of `kind` that are put away now are about. The caller has caught up and holds the snapshot. */
  public putAway(kind: AttentionKind, projectId?: string): PutAwayRecord[] {
    return this.walk.putAway(kind, projectId);
  }

  public updatePreference(input: UpdateAttentionPreference): AttentionPreferenceResult {
    this.catchUp();
    const { projectId } = input;
    const admit = () => admission(this.dependencies.checkProjectById(projectId), { projectId });
    return writeAdmitted(this.db, admit, UNDER_LOCK, (): AttentionPreferenceResult => {
      const facts = this.factsAsShown(input);
      const stored = this.db
        .prepare("SELECT revision FROM attention_preferences WHERE project_id=? AND kind=? AND source_id=?")
        .get(input.projectId, input.kind, input.sourceId) as { revision: number } | undefined;
      if ((stored?.revision ?? 0) !== input.expectedRevision) throw new AttentionPreferenceError("conflict");
      const revision = (stored?.revision ?? 0) + 1;
      const state = input.action === "hide" ? "hidden" : input.action === "snooze" ? "snoozed" : "visible";
      const updatedAt = nowIso();
      const until =
        state === "snoozed" ? new Date(Date.parse(updatedAt) + 7 * 24 * 60 * 60 * 1000).toISOString() : null;
      this.db
        .prepare(
          `INSERT INTO attention_preferences (id,project_id,kind,source_id,source_revision,state,snoozed_until,revision,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,kind,source_id) DO UPDATE SET
        source_revision=excluded.source_revision,state=excluded.state,snoozed_until=excluded.snoozed_until,revision=excluded.revision,updated_at=excluded.updated_at`,
        )
        .run(
          randomUUID(),
          input.projectId,
          input.kind,
          input.sourceId,
          seenRevisionOf(facts),
          state,
          until,
          revision,
          updatedAt,
        );
      return {
        outcome: "attention_preference",
        preference: { revision, state, ...(until ? { snoozedUntil: until } : {}) },
      };
    });
  }

  private catchUp(): void {
    catchUpForRead(this.db, [{ projection: SESSION_PATHS }, { projection: KNOWLEDGE_PAGE_STATE }], this.dependencies);
  }

  /** Brings back the requests an Agent left; the kinds asked about whose requests could not be. */
  private unrefreshed({ kind: asked, projectId }: AttentionQuery): AttentionKind[] {
    return REQUEST_KINDS.filter((kind) => {
      if (asked && asked !== kind) return false;
      try {
        this.dependencies.refreshRequests(kind, projectId);
        return false;
      } catch (error) {
        throwIfUpgraded(this.dependencies, error);
        return true;
      }
    });
  }

  /** What the reminder is about now, for a choice made about it as it is now and no other. */
  private factsAsShown({ kind, projectId, sourceId, sourceRevision }: UpdateAttentionPreference): ReminderFacts {
    const { doubt, pages, refreshRequests } = this.dependencies;
    if (kind === "synthesis" || kind === "backfill") refreshRequests(kind, projectId);
    const sources = new AttentionSources(this.db, (of) => doubt.doubted(of), { kind, projectId, asOf: nowIso() });
    const row = sources.current(kind, [sourceId]).get(sourceId);
    // One that cannot be told yet to wait is not gone: the client reads the list again.
    if (!row) throw new AttentionPreferenceError(sources.pending(kind) ? "conflict" : "not_found");
    const items = new AttentionItems(this.db, { doubt, sources, pages: pages(undefined, () => sources.keptPages()) });
    const id = attentionItemId(row);
    if (sourceRevisionOf(id, items.states([row]).get(id) ?? null) !== sourceRevision)
      throw new AttentionPreferenceError("conflict");
    // A reminder that is listed has its facts in the same snapshot.
    return items.facts([row]).get(id)!;
  }
}
