import type { DatabaseSync } from "node:sqlite";
import type { ImportSide, ProjectDataRow } from "@work-intelligence/core";
import { DRAWN_COLUMNS, drawnByPlace, finalizeDiagramKeys } from "./finalize-drawings.js";
import type { PlannedSession } from "./project-data-decision-sets.js";
import { hydrateRow } from "./project-data-spill.js";
import { settleCopies, type SettledCopies } from "./project-data-unreadable-cells.js";
import { sessionParts } from "./session-content.js";

/**
 * The diagrams a Session was finalized with are part of what it says, their voids included, so an import takes them
 * with the Session that wins, as a whole set: those of the side that lost go. A diagram attached by itself is merged
 * alone.
 */
export interface DiagramSetPlan {
  /** Rows of the file that are not written: the local set stays. */
  keepIds: ReadonlySet<string>;
  /** Those of them a person chose the local set over: what is here was kept knowing them. */
  answered: ReadonlySet<string>;
  /** Rows of the file that are written whatever their own counts say. */
  taken: ReadonlySet<string>;
  /** Local rows of a set that lost: they are deleted before the file's are written. */
  removed: ReadonlySet<string>;
}

export const noDiagramSets = () => ({
  keepIds: new Set<string>(),
  answered: new Set<string>(),
  taken: new Set<string>(),
  removed: new Set<string>(),
});

type Drawings = ReadonlyMap<string, ProjectDataRow>;
const NONE: Drawings = new Map();
const without = (ids: readonly string[], others: readonly string[]) => ids.filter((id) => !others.includes(id));
const idsOf = (drawings: Drawings) => [...drawings.values()].map(({ id }) => String(id));

/** Whether the import writes the file's list of this Session. */
const fileWritten = ({ disposition, copies }: PlannedSession): boolean =>
  disposition === "add" || (disposition === "update" && (copies?.base ?? "file") === "file");

/** Its title, after a tab that it is voided, and why on a line of its own. */
const drawingLine = ({ title, voided_at: voidedAt, void_reason: reason }: ProjectDataRow): string =>
  `${String(title)}${voidedAt ? "\tvoided" : ""}${reason ? `\n${String(reason)}` : ""}`;

/** One drawing of a side, with its source where nothing else tells the two apart. */
const drawingText = (row: ProjectDataRow | undefined, withSource: boolean | undefined): string | undefined =>
  row && [drawingLine(row), ...(withSource ? [String(row.source)] : [])].join("\n");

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
      /** What a Session of the file says beside its columns (`sessionParts`), or would with other drawings. */
      partsOf: (session: ProjectDataRow, drawn?: readonly ProjectDataRow[]) => string;
      /** Who made each decision a Session here lists once those of the file are merged with them. */
      originsOf: (sessionId: string) => readonly unknown[];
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
        sessionParts(drawnByPlace(String(session.idempotency_key), rows), this.rules.originsOf(sessionId));
      answer = theirs === says(drawings) || theirs === says(drawings.map(this.rules.asImported));
      this.answers.set(sessionId, answer);
    }
    return answer;
  }

  /**
   * Whether two copies of one version are alike once each drawing nobody can read on one side is read on the other. Each
   * of those drawings is then merged by itself, as one of an alike set is.
   */
  public alikeWhereRead(sessionId: string): boolean {
    if (this.alike(sessionId)) return true;
    const copies = this.settledDrawings(sessionId);
    if (!copies.some(({ here, file, mine, theirs }) => mine !== here || theirs !== file)) return false;
    const session = this.sessions.get(sessionId)!;
    const ours = copies.flatMap(({ mine }) => (mine ? [mine] : []));
    const theirs = copies.flatMap((copy) => (copy.theirs ? [copy.theirs] : []));
    const says = this.rules.partsOf(session, theirs);
    const answer = [ours, ours.map(this.rules.asImported)].some(
      (rows) =>
        says === sessionParts(drawnByPlace(String(session.idempotency_key), rows), this.rules.originsOf(sessionId)),
    );
    this.answers.set(sessionId, answer);
    return answer;
  }

  /** Whether the file has a drawing of the Session nobody can read where this computer has another one. */
  public isTorn(sessionId: string): boolean {
    return this.settledDrawings(sessionId).some(({ torn }) => torn.length > 0);
  }

  /** The drawings at the places where the two sides differ, as a person is shown them; undefined where none does. */
  public differing(sessionId: string): Record<ImportSide, string | null> | undefined {
    const madeUnder = String(this.sessions.get(sessionId)!.idempotency_key);
    const theirs = this.file.get(sessionId) ?? NONE;
    const ours = new Map(this.storedDrawings(sessionId).map((row) => [String(row.idempotency_key), row]));
    const says = (row: ProjectDataRow | undefined) => drawnByPlace(madeUnder, row ? [row] : []);
    const places = finalizeDiagramKeys(madeUnder).flatMap((key) => {
      const [local, inFile] = [ours.get(key), theirs.get(key)];
      const file = inFile && hydrateRow(inFile);
      if ([local, local && this.rules.asImported(local)].some((row) => says(row) === says(file))) return [];
      const alike = local && file && drawingLine(local) === drawingLine(file);
      return [{ local: drawingText(local, alike), file: drawingText(file, alike) }];
    });
    if (places.length === 0) return undefined;
    const lines = (side: ImportSide) => places.flatMap((place) => place[side] ?? []).join("\n") || null;
    return { local: lines("local"), file: lines("file") };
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
    const plan = noDiagramSets();
    for (const session of sessions) {
      const sessionId = String(session.row.id);
      const [file, here] = [this.file.get(sessionId) ?? NONE, this.here.get(sessionId) ?? NONE];
      const [theirs, ours] = [idsOf(file), idsOf(here)];
      if (theirs.length + ours.length === 0) continue;
      if ([...file.values()].some((row) => issueOf({ ...row }) !== undefined)) continue;
      const alike = this.alike(sessionId);
      const comes = !alike && fileWritten(session);
      const apart = alike ? without(theirs, ours) : theirs;
      for (const id of apart) (comes ? plan.taken : plan.keepIds).add(id);
      if (comes) for (const id of without(ours, theirs)) plan.removed.add(id);
      if (session.taken === "local") for (const id of theirs) plan.answered.add(id);
    }
    return plan;
  }

  /** Both copies of each drawing of a Session, here and in the file, and how an import would settle them. */
  private settledDrawings(
    sessionId: string,
  ): Array<Partial<SettledCopies> & Record<"here" | "file", ProjectDataRow | undefined> & Pick<SettledCopies, "torn">> {
    const inFile = this.file.get(sessionId) ?? NONE;
    const stored = this.here.has(sessionId) ? this.storedDrawings(sessionId) : [];
    const ours = new Map(stored.map((row) => [String(row.idempotency_key), row]));
    return [...new Set([...inFile.keys(), ...ours.keys()])].map((key) => {
      const [here, sent] = [ours.get(key), inFile.get(key)];
      const file = sent && hydrateRow(sent);
      const alone = { ...(here && { mine: here }), ...(file && { theirs: file }), torn: [] };
      return { here, file, ...(here && file ? settleCopies("session_diagrams", here, file) : alone) };
    });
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
