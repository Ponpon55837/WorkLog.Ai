import type { DatabaseSync } from "node:sqlite";
import { isFirstCode, parseVersionVector, type ProjectDataRow } from "@work-intelligence/core";
import { drawnText, finalizeDiagramKeys } from "./finalize-drawings.js";
import type { PlannedSession } from "./project-data-decision-sets.js";
import { hydrateRow } from "./project-data-spill.js";

/**
 * The diagrams a Session was finalized with are part of what it says, so an import takes them with the Session that
 * wins, as a whole set: those of the side that lost go. A diagram attached by itself is merged alone.
 */
export interface DiagramSetPlan {
  /** Rows of the file that must not be written: the local Session stays, and its set with it. */
  keepIds: ReadonlySet<string>;
  /** Local rows of a Session that lost: they are deleted before the file's are written. */
  removed: ReadonlySet<string>;
  /** Rows that only one side has, and that a person is asked about: nothing proves the other side saw all of them. */
  asked: ReadonlyMap<string, string>;
  /** The local ones of these: no row of the file stands for them. */
  askedHere: readonly ProjectDataRow[];
}

export const NO_DIAGRAM_SETS: DiagramSetPlan = {
  keepIds: new Set(),
  removed: new Set(),
  asked: new Map(),
  askedHere: [],
};

const GONE_THERE = "檔案那邊已經拿掉或重畫這張圖，沒有看過這台對它的作廢或還原，保留這台的圖。";
const GONE_HERE = "這台已經拿掉或重畫這張圖，沒有看過檔案那邊對它的作廢或還原，沒有匯入那張圖。";
const APART = "兩台這筆工作紀錄收尾時附的圖不同，看不出哪一邊較新，保留這台的圖。";

type Drawings = ReadonlyMap<string, ProjectDataRow>;
const NONE: Drawings = new Map();

/**
 * Whether who took this drawing out, knowing the Session as it was here, had seen all of the drawing: it was only
 * drawn. That is a change of its Session; a void or a restore is not. The one count of a row from before changes were
 * counted does not say how often it changed, so its time must still be the one it was drawn at.
 */
function seenWhole(row: ProjectDataRow): boolean {
  const [first, ...others] = parseVersionVector(row.vv) ?? [];
  if (!first || others.length > 0 || first[1] !== 1 || row.voided_at) return false;
  return !isFirstCode(first[0]) || row.state_changed_at === row.created_at;
}

/** What became of the Session of a set of drawings. */
interface SessionOutcome {
  /** A person is asked about the Session itself. */
  asked: boolean;
  /** The file's drawings come with it. */
  comes: boolean;
  /** Its text or its counts are the same on both sides, and its drawings are not. */
  apart: boolean;
}

type PlacesPlan = { keepIds: Set<string>; removed: Set<string>; asked: Map<string, string> };

/** The drawing here, where the file has none or another one. True where it stays and is asked about. */
function planOurs(ours: ProjectDataRow, { comes, apart }: SessionOutcome, plan: PlacesPlan): boolean {
  const id = String(ours.id);
  if (comes && seenWhole(ours)) {
    plan.removed.add(id);
    return false;
  }
  if (!comes && !apart) return false;
  plan.asked.set(id, apart ? APART : GONE_THERE);
  return true;
}

/** The file's drawing, where this side has none or another one, which stays (`stays`) or goes. */
function planTheirs(
  theirs: ProjectDataRow,
  { asked, comes, apart }: SessionOutcome,
  stays: boolean,
  plan: PlacesPlan,
): void {
  if (comes && !stays) return;
  if (stays || asked || (!apart && seenWhole(theirs))) plan.keepIds.add(String(theirs.id));
  else plan.asked.set(String(theirs.id), apart ? APART : GONE_HERE);
}

/** The finalize drawings of every Session of a file, here and there, by their key. */
export class DiagramSets {
  private readonly file = new Map<string, Map<string, ProjectDataRow>>();
  private readonly here = new Map<string, Map<string, ProjectDataRow>>();
  private readonly answers = new Map<string, boolean>();
  /**
   * Sessions whose text and drawings are the same here, or whose counts are: they are no question themselves. The value
   * says whether the file's counts are ahead: then its copy is the later one, and its drawings come as they are there.
   */
  private readonly settled = new Map<string, boolean>();

  public constructor(
    private readonly db: DatabaseSync,
    sessions: readonly ProjectDataRow[],
    fileRows: readonly ProjectDataRow[],
    private readonly rules: {
      /** Whether the rules here masked text of the file's row. */
      masked: (row: ProjectDataRow) => boolean;
      /** A local row as an import would store it. */
      asImported: (row: ProjectDataRow) => ProjectDataRow;
    },
  ) {
    const local = db
      .prepare(
        `SELECT id, session_id, idempotency_key, vv, created_at, voided_at, state_changed_at FROM session_diagrams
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

  /** Whether both sides drew the same at every place. A void is no part of it. */
  public alike(sessionId: string): boolean {
    let answer = this.answers.get(sessionId);
    if (answer === undefined) {
      const [file, here] = [this.file.get(sessionId) ?? NONE, this.here.get(sessionId) ?? NONE];
      answer = file.size === here.size && [...file].every(([key, row]) => this.drawnAlike(row, here.get(key)));
      this.answers.set(sessionId, answer);
    }
    return answer;
  }

  /** The Session itself is no question: its text is the same, and so are its drawings or its counts. */
  public settle(sessionId: string, ahead: boolean): void {
    this.settled.set(sessionId, ahead);
  }

  /** Whether the rules here masked a drawing of the file's Session, so that no other computer has what is stored. */
  public hasMasked(sessionId: string): boolean {
    return [...(this.file.get(sessionId)?.values() ?? [])].some(this.rules.masked);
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
   * Per place of a Session's drawings, once the Sessions are planned:
   *
   *   the file's Session is written   the file's set replaces the local one
   *   a person is asked about it      nothing moves: the drawings are part of that question
   *   the local Session stays         the local set stays
   *
   * A row that both sides hold stands by the counts of its own changes. One that only one side holds goes, or stays out,
   * unasked where the other side is proved to have seen all of it (`seenWhole`), and is asked about otherwise; where the
   * counts of the two Sessions are the same, nothing proves it. One place is one question. A row the import refuses
   * replaces none. O(m) for m rows.
   */
  public plan(
    sessions: readonly PlannedSession[],
    stored: ReadonlyMap<string, ProjectDataRow>,
    issueOf: (row: ProjectDataRow) => string | undefined,
  ): DiagramSetPlan {
    const plan: PlacesPlan = { keepIds: new Set(), removed: new Set(), asked: new Map() };
    const askedHere: ProjectDataRow[] = [];
    for (const { row: session, disposition } of sessions) {
      const sessionId = String(session.id);
      const [file, here] = [this.file.get(sessionId) ?? NONE, this.here.get(sessionId) ?? NONE];
      const outcome = this.outcomeOf(sessionId, disposition);
      for (const key of new Set([...here.keys(), ...file.keys()])) {
        const [theirs, ours] = [file.get(key), here.get(key)];
        if (theirs && issueOf({ ...theirs }) !== undefined) continue;
        const held = theirs && this.heldAs(theirs, ours, stored.get(String(theirs.id)), outcome);
        if (held === "kept") plan.keepIds.add(String(theirs!.id));
        if (held) continue;
        const stays = ours !== undefined && planOurs(ours, outcome, plan);
        if (stays) askedHere.push({ id: ours.id!, session_id: sessionId, vv: ours.vv! });
        if (theirs) planTheirs(theirs, outcome, stays, plan);
      }
    }
    return { ...plan, askedHere };
  }

  private outcomeOf(sessionId: string, disposition: PlannedSession["disposition"]): SessionOutcome {
    const written = disposition === "add" || disposition === "update";
    return {
      asked: disposition === "conflict",
      comes: written && this.settled.get(sessionId) !== false,
      apart: this.settled.has(sessionId) && !this.alike(sessionId),
    };
  }

  /** The file's drawing where it is here: its own row, which its counts settle, or one drawn alike by itself. */
  private heldAs(
    theirs: ProjectDataRow,
    ours: ProjectDataRow | undefined,
    row: ProjectDataRow | undefined,
    { asked }: SessionOutcome,
  ): "merged" | "kept" | undefined {
    if (row) return asked && !this.drawnAlike(theirs, row) ? "kept" : "merged";
    const twin = ours && Boolean(theirs.voided_at) === Boolean(ours.voided_at) && this.drawnAlike(theirs, ours);
    return twin ? "kept" : undefined;
  }

  private drawnAlike(file: ProjectDataRow, here: ProjectDataRow | undefined): boolean {
    if (!here) return false;
    if (file.id === here.id && file.vv === here.vv && !this.rules.masked(file)) return true;
    const stored = this.db
      .prepare("SELECT title, kind, format_version, source FROM session_diagrams WHERE id = ?")
      .get(String(here.id)) as ProjectDataRow;
    const theirs = drawnText(hydrateRow(file));
    return theirs === drawnText(stored) || theirs === drawnText(this.rules.asImported(stored));
  }
}

export function applyDiagramSets(db: DatabaseSync, { removed }: DiagramSetPlan): void {
  if (removed.size === 0) return;
  db.prepare("DELETE FROM session_diagrams WHERE id IN (SELECT value FROM json_each(?))").run(
    JSON.stringify([...removed]),
  );
}
