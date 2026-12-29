import type { DatabaseSync } from "node:sqlite";
import { standingOf, type ImportSide, type ProjectDataRow } from "@work-intelligence/core";
import type { DecisionSetPlan } from "./project-data-decision-sets.js";
import { rowsBy } from "./project-data-file-versions.js";
import { listedDecisions, listedOrigins, listedTexts } from "./session-content.js";

const same = (left: readonly unknown[], right: readonly unknown[]) => JSON.stringify(left) === JSON.stringify(right);

/** Who made the decisions of the Sessions of a file, here and there: part of what a Session says (`sessionParts`). */
export class DecisionOrigins {
  private readonly here: ReadonlyMap<string, readonly ProjectDataRow[]>;
  private readonly file: ReadonlyMap<string, readonly ProjectDataRow[]>;
  private readonly sessions: ReadonlyMap<string, ProjectDataRow>;

  public constructor(
    db: DatabaseSync,
    file: { readonly sessions: readonly ProjectDataRow[]; readonly session_decisions: readonly ProjectDataRow[] },
    private readonly stored: ReadonlyMap<string, ProjectDataRow>,
    /** Whether this import writes a copy that was made knowing the one here. */
    private readonly takesNewer: (row: ProjectDataRow) => boolean,
  ) {
    this.sessions = new Map(file.sessions.map((row) => [String(row.id), row]));
    this.file = rowsBy(file.session_decisions, "session_id");
    this.here = rowsBy(
      db
        .prepare(
          `SELECT id, session_id, position, origin, retired_at, vv FROM session_decisions
            WHERE session_id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify([...this.sessions.keys()])) as ProjectDataRow[],
      "session_id",
    );
  }

  /**
   * Who made each decision a Session here lists, as its file is compared with it. A decision a person is asked about is
   * no difference of the Session: the question is on the decision. Nor is one that was answered here while others are
   * still asked: the Session waits for all of them, and would ask the same again.
   */
  public merged(sessionId: string): unknown[] {
    const inFile = this.listedInFile(sessionId);
    const waits = this.asked(sessionId).length > 0;
    return this.listedHere(sessionId).map((here) => {
      const row = inFile.get(String(here.id));
      const standing = row && standingOf(String(row.vv), String(here.vv));
      const stays = (standing === "older" && !waits) || (standing === "newer" && !this.takesNewer(row!));
      return !row || stays ? here.origin : row.origin;
    });
  }

  /** The decisions both sides list, naming another maker of each, where neither copy was made knowing the other. */
  public asked(sessionId: string): string[] {
    const rows = new Map((this.file.get(sessionId) ?? []).map((row) => [String(row.id), row.origin]));
    if (
      !(this.here.get(sessionId) ?? []).some(
        ({ id, origin }) => rows.has(String(id)) && rows.get(String(id)) !== origin,
      )
    )
      return [];
    const inFile = this.listedInFile(sessionId);
    return this.listedHere(sessionId).flatMap(({ id, origin, vv }) => {
      const row = inFile.get(String(id));
      if (!row || row.origin === origin) return [];
      return ["newer", "older"].includes(standingOf(String(row.vv), String(vv))) ? [] : [String(id)];
    });
  }

  /**
   * Each decision with who made it, where a Session lists the same ones on both sides and the makers are part of what
   * differs: a decision a side has no row of has no maker there. Undefined otherwise.
   */
  public differing(sessionId: string): Record<ImportSide, string | null> | undefined {
    const [ours, theirs] = [this.listedHere(sessionId), [...this.listedInFile(sessionId).values()]];
    const texts = listedTexts(this.stored.get(sessionId)!);
    const origins = theirs.map(({ origin }) => origin);
    if (same(this.merged(sessionId), origins) || !same(texts, listedTexts(this.sessions.get(sessionId)!))) return;
    const lines = (rows: readonly ProjectDataRow[]) => {
      const makers = new Map(rows.map(({ position, origin }) => [Number(position), String(origin)]));
      return texts
        .map((text, place) => [text, ...(makers.has(place) ? [makers.get(place)] : [])].join("\t"))
        .join("\n");
    };
    return { local: lines(ours), file: lines(theirs) };
  }

  /** Whether the import leaves `session` with other makers than it has where it comes from: the file, or here. */
  public changedBy(
    session: ProjectDataRow,
    written: readonly ProjectDataRow[],
    { place, removed }: { place: DecisionSetPlan["place"]; removed: ReadonlySet<string> },
    fromFile: boolean,
  ): boolean {
    const id = String(session.id);
    const local = this.here.get(id) ?? [];
    if (local.length + written.length === 0) return false;
    const after = new Map(
      [...local, ...written].flatMap((row) => {
        if (removed.has(String(row.id))) return [];
        const at = place.get(String(row.id));
        return [[String(row.id), at ? { ...row, position: at.position, retired_at: at.retiredAt } : row]];
      }),
    );
    const before = fromFile ? (this.file.get(id) ?? []) : local;
    return !same(listedOrigins(session, [...after.values()]), listedOrigins(session, before));
  }

  private listedHere(sessionId: string): ProjectDataRow[] {
    const [session, rows] = [this.stored.get(sessionId), this.here.get(sessionId)];
    return session && rows ? listedDecisions(session, rows) : [];
  }

  private listedInFile(sessionId: string): ReadonlyMap<string, ProjectDataRow> {
    const [session, rows] = [this.sessions.get(sessionId), this.file.get(sessionId)];
    return new Map((session && rows ? listedDecisions(session, rows) : []).map((row) => [String(row.id), row]));
  }
}
