import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  AttachDiagramInput,
  AttachDiagramResult,
  DiagramContentInput,
  PolicyDecision,
  RedactionSummary,
  SessionDiagramKind,
  SessionDiagramRecord,
  SetDiagramVoidInput,
  SetDiagramVoidResult,
} from "@work-intelligence/core";
import { diagramContentInputSchema } from "@work-intelligence/schema";
import { nowIso } from "@work-intelligence/shared";
import { prepared } from "./prepared-statements.js";
import { REASON_TEXT } from "./result-reason-text.js";
import { combineRedactionSummaries, redactText } from "./secret-redaction.js";
import { redactNewDiagramSource } from "./diagram-source-redaction.js";
import { type Admission, UNDER_LOCK, writeAdmitted } from "./observation-stamp.js";
import { SESSION_PART_SQL } from "./query/session-parts.js";
import { refusal } from "./policy-helper.js";
import { advancedAtSql } from "./version-rank.js";

/** `finalizeSessionInputSchema.diagrams` allows no more. */
const MAX_FINALIZE_DIAGRAMS = 5;

/** The keys of the diagrams a Session made under `madeUnder` can be finalized with, by their place in the request. */
export const finalizeDiagramKeys = (madeUnder: string): string[] =>
  Array.from({ length: MAX_FINALIZE_DIAGRAMS }, (_, index) => `${madeUnder}:diagram:${index}`);

export interface DiagramDependencies {
  checkProjectById(projectId: string): PolicyDecision;
  touchSession(sessionId: string, at: string): void;
}

interface DiagramRow {
  id: string;
  session_id: string;
  project_id: string;
  idempotency_key: string;
  title: string;
  kind: SessionDiagramKind;
  format_version: number;
  source: string;
  created_at: string;
  voided_at: string | null;
  void_reason: string | null;
}

function toDiagram(row: DiagramRow): SessionDiagramRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    projectId: row.project_id,
    title: row.title,
    kind: row.kind,
    formatVersion: row.format_version,
    source: row.source,
    createdAt: row.created_at,
    ...(row.voided_at ? { voided: { at: row.voided_at, reason: row.void_reason ?? "" } } : {}),
  };
}

function skipped(decision: PolicyDecision) {
  return refusal(decision, { projectRoot: decision.canonicalRoot });
}

type MaskedDiagram = ReturnType<typeof maskedDiagram>;

/** A diagram's content as it is stored. */
function maskedDiagram(input: DiagramContentInput) {
  // Validates direct storage callers too; portable imports use the separate historical schema.
  const { kind, formatVersion } = diagramContentInputSchema.parse(input);
  const title = redactText(input.title.trim());
  const source = redactNewDiagramSource(input.source, kind);
  return {
    title: title.value,
    source: source.value,
    kind,
    formatVersion,
    redactions: combineRedactionSummaries(title.redactions, source.redactions),
  };
}

interface WrittenDiagram {
  readonly diagram: SessionDiagramRecord;
  readonly duplicate: boolean;
  readonly redactions: RedactionSummary;
  /** The key holds other content, which stays. */
  readonly conflict: boolean;
}

/** What an attach answers for the diagram its key holds. */
function attached({ diagram, duplicate, redactions, conflict }: WrittenDiagram): AttachDiagramResult {
  if (conflict) {
    return {
      outcome: "idempotency_conflict",
      reason: "This idempotencyKey already saved a different diagram for the Session; use a new key.",
    };
  }
  if (diagram.voided) {
    return {
      outcome: "diagram_voided",
      diagram,
      reason: "這個 idempotencyKey 的圖表已作廢，這次沒有寫入。要恢復請在 Web UI 取消作廢；新的圖請用新的 key。",
    };
  }
  return { outcome: "diagram_attached", duplicate, diagram, ...(redactions.total > 0 ? { redactions } : {}) };
}

export class DiagramService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: DiagramDependencies,
  ) {}

  public attach(input: AttachDiagramInput): AttachDiagramResult {
    const session = this.db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(input.sessionId) as
      { project_id: string } | undefined;
    if (!session) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }
    const decision = this.dependencies.checkProjectById(session.project_id);
    if (!decision.allowed) {
      return skipped(decision);
    }
    const { sessionId, idempotencyKey } = input;
    const admit = (): Admission<MaskedDiagram, AttachDiagramResult> => {
      const refused = this.attachRefusal(sessionId, session.project_id);
      return refused ? { refused } : { found: maskedDiagram(input) };
    };
    const replay = (masked: MaskedDiagram) => {
      const stored = this.storedDiagram(sessionId, idempotencyKey, masked);
      return stored && attached(stored);
    };
    return writeAdmitted(this.db, admit, replay, (masked) =>
      attached(this.insertDiagram(sessionId, session.project_id, idempotencyKey, masked, nowIso())),
    );
  }

  /** Why the Session takes no diagram now; undefined when it does. */
  private attachRefusal(sessionId: string, projectId: string): AttachDiagramResult | undefined {
    const current = this.db.prepare("SELECT voided_at FROM sessions WHERE id = ?").get(sessionId) as
      { voided_at: string | null } | undefined;
    if (!current) return { outcome: "not_found", sessionId };
    const decision = this.dependencies.checkProjectById(projectId);
    if (!decision.allowed) return skipped(decision);
    if (!current.voided_at) return undefined;
    return refusal(
      {
        projectStatus: decision.projectStatus,
        reason: REASON_TEXT.voidedTakesNoDiagram["zh-TW"],
        cause: "session_voided",
      },
      { sessionId },
    );
  }

  public attachWithFinalize(
    sessionId: string,
    projectId: string,
    finalizeKey: string,
    diagrams: ReadonlyArray<DiagramContentInput>,
    createdAt: string,
  ): RedactionSummary | undefined {
    const keys = finalizeDiagramKeys(finalizeKey);
    let summary: RedactionSummary | undefined;
    diagrams.forEach((diagram, index) => {
      const { redactions } = this.write(sessionId, projectId, { ...diagram, idempotencyKey: keys[index]! }, createdAt);
      summary = summary ? combineRedactionSummaries(summary, redactions) : redactions;
    });
    return summary;
  }

  /**
   * The diagrams of a start record become those of the request that rewrites it in place. They keep the key the record
   * was made under, whichever key this request names it by, so every computer's copy of one place has one key:
   *
   *   same content      the row stays as it is, a void included
   *   other content     the row takes it and is no longer void; its rank rises above the row it replaces
   *   no row            a new one
   *   a row past them   removed, by its exact key (a request holds five at most)
   */
  public replaceWithFinalize(
    sessionId: string,
    projectId: string,
    diagrams: ReadonlyArray<DiagramContentInput>,
    changedAt: string,
  ): RedactionSummary | undefined {
    const { madeUnder } = this.db
      .prepare("SELECT ifnull(first_idempotency_key, idempotency_key) AS madeUnder FROM sessions WHERE id = ?")
      .get(sessionId) as { madeUnder: string };
    const keys = finalizeDiagramKeys(madeUnder);
    let summary: RedactionSummary | undefined;
    diagrams.forEach((diagram, index) => {
      const idempotencyKey = keys[index]!;
      const written = this.write(sessionId, projectId, { ...diagram, idempotencyKey }, changedAt);
      summary = summary ? combineRedactionSummaries(summary, written.redactions) : written.redactions;
      if (!written.conflict) return;
      const { kind, formatVersion } = diagramContentInputSchema.parse(diagram);
      this.db
        .prepare(
          `UPDATE session_diagrams SET title = @title, kind = @kind, format_version = @formatVersion, source = @source,
             voided_at = NULL, void_reason = NULL, state_changed_at = ${advancedAtSql("session_diagrams", "@now")}
           WHERE id = @id`,
        )
        .run({
          id: written.diagram.id,
          title: redactText(diagram.title.trim()).value,
          kind,
          formatVersion,
          source: redactNewDiagramSource(diagram.source, kind).value,
          now: changedAt,
        });
    });
    const extra = keys.slice(diagrams.length);
    if (extra.length > 0) {
      this.db
        .prepare(
          `DELETE FROM session_diagrams WHERE session_id = ? AND idempotency_key IN (${extra.map(() => "?").join(", ")})`,
        )
        .run(sessionId, ...extra);
    }
    return summary;
  }

  public listForSession(sessionId: string): SessionDiagramRecord[] {
    return (this.db.prepare(SESSION_PART_SQL.diagrams).all(sessionId) as unknown as DiagramRow[]).map(toDiagram);
  }

  public setVoid(input: SetDiagramVoidInput): SetDiagramVoidResult {
    const row = this.db.prepare("SELECT * FROM session_diagrams WHERE id = ?").get(input.diagramId) as
      DiagramRow | undefined;
    if (!row) {
      return { outcome: "not_found", diagramId: input.diagramId };
    }
    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision.allowed) {
      return skipped(decision);
    }
    const reason = input.voided ? redactText(input.reason?.trim() ?? "").value : null;
    // Another void or restore, or a permanent deletion, may have run since the read above.
    const admit = (): Admission<DiagramRow, SetDiagramVoidResult> => {
      const current = this.db.prepare("SELECT * FROM session_diagrams WHERE id = ?").get(row.id) as
        DiagramRow | undefined;
      if (!current) return { refused: { outcome: "not_found", diagramId: input.diagramId } };
      const allowedNow = this.dependencies.checkProjectById(current.project_id);
      return allowedNow.allowed ? { found: current } : { refused: skipped(allowedNow) };
    };
    return writeAdmitted(this.db, admit, UNDER_LOCK, (current): SetDiagramVoidResult => {
      const duplicate = Boolean(current.voided_at) === input.voided;
      if (duplicate) {
        return { outcome: "diagram_void_updated", duplicate, diagram: toDiagram(current) };
      }
      const now = nowIso();
      const changedAt = advancedAtSql("session_diagrams", "@now");
      const updated = this.db
        .prepare(
          `UPDATE session_diagrams SET voided_at = CASE WHEN @voided THEN ${changedAt} END, void_reason = @reason,
             state_changed_at = ${changedAt}
           WHERE id = @id RETURNING *`,
        )
        .get({ now, voided: input.voided ? 1 : 0, reason, id: current.id }) as unknown as DiagramRow;
      this.dependencies.touchSession(updated.session_id, now);
      return { outcome: "diagram_void_updated", duplicate, diagram: toDiagram(updated) };
    });
  }

  private write(
    sessionId: string,
    projectId: string,
    input: DiagramContentInput & { idempotencyKey: string },
    createdAt: string,
  ): WrittenDiagram {
    const masked = maskedDiagram(input);
    return (
      this.storedDiagram(sessionId, input.idempotencyKey, masked) ??
      this.insertDiagram(sessionId, projectId, input.idempotencyKey, masked, createdAt)
    );
  }

  /** The diagram the key holds, against the one sent under it; undefined for a new key. */
  private storedDiagram(sessionId: string, idempotencyKey: string, sent: MaskedDiagram): WrittenDiagram | undefined {
    const existing = prepared(
      this.db,
      "SELECT * FROM session_diagrams WHERE session_id = ? AND idempotency_key = ?",
    ).get(sessionId, idempotencyKey) as DiagramRow | undefined;
    if (!existing) return undefined;
    const same =
      existing.title === sent.title &&
      existing.source === sent.source &&
      existing.kind === sent.kind &&
      existing.format_version === sent.formatVersion;
    return { diagram: toDiagram(existing), duplicate: true, redactions: sent.redactions, conflict: !same };
  }

  private insertDiagram(
    sessionId: string,
    projectId: string,
    idempotencyKey: string,
    { title, source, kind, formatVersion, redactions }: MaskedDiagram,
    createdAt: string,
  ): WrittenDiagram {
    const row: DiagramRow = {
      id: randomUUID(),
      session_id: sessionId,
      project_id: projectId,
      idempotency_key: idempotencyKey,
      title,
      kind,
      format_version: formatVersion,
      source,
      created_at: createdAt,
      voided_at: null,
      void_reason: null,
    };
    prepared(
      this.db,
      `INSERT INTO session_diagrams (id, session_id, project_id, idempotency_key, title, kind, format_version, source, created_at, state_changed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      row.id,
      sessionId,
      projectId,
      row.idempotency_key,
      row.title,
      row.kind,
      row.format_version,
      row.source,
      createdAt,
      createdAt,
    );
    return { diagram: toDiagram(row), duplicate: false, redactions, conflict: false };
  }
}
