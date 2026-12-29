import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import { DRAWN_COLUMNS, drawnByPlace, finalizeDiagramKeys } from "./finalize-drawings.js";
import type { PlannedSession } from "./project-data-decision-sets.js";
import { sessionParts } from "./session-content.js";

/**
 * The diagrams a Session was finalized with are part of what it says, their voids included, so an import takes them
 * with the Session that wins, as a whole set: those of the side that lost go. A diagram attached by itself is merged
 * alone.
 */
export interface DiagramSetPlan {
  /** Rows of the file that are not written: the local set stays. */
  keepIds: ReadonlySet<string>;
  /** Rows of the file that are written whatever their own counts say. */
  taken: ReadonlySet<string>;
  /** Local rows of a set that lost: they are deleted before the file's are written. */
  removed: ReadonlySet<string>;
}

export const NO_DIAGRAM_SETS: DiagramSetPlan = { keepIds: new Set(), taken: new Set(), removed: new Set() };

type Drawings = ReadonlyMap<string, ProjectDataRow>;
const NONE: Drawings = new Map();
const idsOf = (drawings: Drawings) => [...drawings.values()].map(({ id }) => String(id));

/** What the Sessions of a file say beside their columns, here and there, and the finalize drawings of both by key. */
export class DiagramSets {
  private readonly file = new Map<string, Map<string, ProjectDataRow>>();
  private readonly here = new Map<string, Map<string, ProjectDataRow>>();
  private readonly sessions: ReadonlyMap<string, ProjectDataRow>;
  private readonly answers = new Map<string, boolean>();

  public constructor(
    private readonly db: DatabaseSync,
    sessions: readonly ProjectDataRow[],
    fileRows: readonly ProjectDataRow[],
    private readonly rules: {
      /** What a Session of the file says beside its columns (`sessionParts`). */
      partsOf: (session: ProjectDataRow) => string;
      /** The decisions a Session here has once those of the file are merged with them. */
      decisionsOf: (sessionId: string) => readonly ProjectDataRow[];
      /** A local drawing as an import would store it. */
      asImported: (row: ProjectDataRow) => ProjectDataRow;
    },
  ) {
    this.sessions = new Map(sessions.map((row) => [String(row.id), row]));
    const local = db
      .prepare(
        `SELECT id, session_id, idempotency_key, vv FROM session_diagrams
          WHERE session_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
      )
      .all(JSON.stringify(sessions.map(({ id }) => id))) as ProjectDataRow[];
    const drawn = new Set([...fileRows, ...local].map((row) => String(row.session_id)));
    const keys = new Map(
      sessions.flatMap(({ id, idempotency_key: madeUnder }) =>
        drawn.has(String(id)) ? [[String(id), new Set(finalizeDiagramKeys(String(madeUnder)))] as const] : [],
      ),
    );
    for (const [rows, sets] of [[fileRows, this.file] as const, [local, this.here] as const]) {
      for (const row of rows) {
        const [sessionId, key] = [String(row.session_id), String(row.idempotency_key)];
        if (!keys.get(sessionId)?.has(key)) continue;
        const set = sets.get(sessionId) ?? new Map<string, ProjectDataRow>();
        sets.set(sessionId, set.set(key, row));
      }
    }
  }

  /** Whether both sides drew, voided and left the same at every place, and list decisions made by the same. */
  public alike(sessionId: string): boolean {
    let answer = this.answers.get(sessionId);
    if (answer === undefined) {
      const session = this.sessions.get(sessionId)!;
      const theirs = this.rules.partsOf(session);
      const drawings = this.here.has(sessionId) ? this.storedDrawings(sessionId) : [];
      const says = (rows: readonly ProjectDataRow[]) =>
        sessionParts(drawnByPlace(String(session.idempotency_key), rows), this.rules.decisionsOf(sessionId));
      answer = theirs === says(drawings) || theirs === says(drawings.map(this.rules.asImported));
      this.answers.set(sessionId, answer);
    }
    return answer;
  }

  /** What a preview depends on beside the rows it lists: the local drawings where the two sides differ. */
  public digest(): unknown[] {
    return [...new Set([...this.file.keys(), ...this.here.keys()])]
      .filter((sessionId) => !this.alike(sessionId))
      .sort()
      .map((sessionId) => [
        sessionId,
        [...(this.here.get(sessionId) ?? [])].map(([key, row]) => [key, row.id, row.vv]),
      ]);
  }

  /**
   * Per Session, once the Sessions are planned:
   *
   *   both sets say the same         each row is merged by itself; of one drawn on both by itself the local one stays
   *   the file's Session is written  its set replaces the local one
   *   otherwise                      the local set stays; where a person is asked, it is part of that question
   *
   * One whose Session cannot be written is refused row by row. O(m) for m rows.
   */
  public plan(
    sessions: readonly PlannedSession[],
    issueOf: (row: ProjectDataRow) => string | undefined,
  ): DiagramSetPlan {
    const plan = { keepIds: new Set<string>(), taken: new Set<string>(), removed: new Set<string>() };
    for (const { row: session, disposition } of sessions) {
      const sessionId = String(session.id);
      const [file, here] = [this.file.get(sessionId) ?? NONE, this.here.get(sessionId) ?? NONE];
      const [theirs, ours] = [idsOf(file), idsOf(here)];
      if (theirs.length + ours.length === 0) continue;
      if ([...file.values()].some((row) => issueOf({ ...row }) !== undefined)) continue;
      const alike = this.alike(sessionId);
      const comes = !alike && (disposition === "add" || disposition === "update");
      for (const id of theirs) {
        if (comes) plan.taken.add(id);
        else if (!alike || !ours.includes(id)) plan.keepIds.add(id);
      }
      for (const id of ours) if (comes && !theirs.includes(id)) plan.removed.add(id);
    }
    return plan;
  }

  private storedDrawings(sessionId: string): ProjectDataRow[] {
    return this.db
      .prepare(`SELECT idempotency_key, ${DRAWN_COLUMNS.join(", ")} FROM session_diagrams WHERE session_id = ?`)
      .all(sessionId) as ProjectDataRow[];
  }
}

export function applyDiagramSets(db: DatabaseSync, { removed }: DiagramSetPlan): void {
  if (removed.size === 0) return;
  db.prepare("DELETE FROM session_diagrams WHERE id IN (SELECT value FROM json_each(?))").run(
    JSON.stringify([...removed]),
  );
}
