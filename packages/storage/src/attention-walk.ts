/**
 * The list of what waits for a person (#659), page by page:
 *
 *   A = what waits        H = { i in A | put away(i, asOf) }        list(asOf) = A - H in key order (`attention-streams.ts`)
 *   put away(i, t) <=> its choice stands at t (hidden, or snoozed until after t) and nothing it is about is new to it
 *
 * Every page of a walk judges snoozes at the instant of the first, so time alone moves nothing between two pages, and
 * leaves out what any page before it could not read, so no kind is listed in part without being named. The
 * totals are |A| - |H| and |H|, each counted, and only for a first page.
 */
import type { DatabaseSync } from "node:sqlite";
import {
  ATTENTION_KINDS,
  KEYSET_CURSOR_SHAPES,
  type AttentionGroup,
  type AttentionItem,
  type AttentionKind,
  type AttentionPage,
  type AttentionPreference,
  type AttentionQuery,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { isSeen, SEEN_PREFIX, sourceRevisionOf, tellingRecords, type ReminderFacts } from "./attention-facts.js";
import { attentionItemId, AttentionItems } from "./attention-items.js";
import { AttentionSources, KindReadError, type AttentionScope } from "./attention-sources.js";
import { orderedRowsSql, PUT_AWAY_ROWS, startOf, type AttentionRow, type WalkKey } from "./attention-streams.js";
import { DataRevisionCache } from "./data-revision-cache.js";
import type { KnowledgeDoubtReader } from "./knowledge-doubt.js";
import { openForks, type UndecidedFork } from "./knowledge-forks.js";
import type { PageReminders } from "./knowledge-page-reminders.js";
import { decodeCursor, type CursorValue } from "./query/cursor-codec.js";
import { keysetFilterOf, runKeysetRows, type KeysetRefusal, type KeysetSpec } from "./query/keyset.js";
import { byIdList } from "./query/single-candidate.js";
import { currentDataRevision } from "./session-receipt.js";
import { runReadTransaction } from "./sqlite-transaction.js";

/** The rows one request may examine: a page can end there, even empty, and goes on after the last row examined. */
const ATTENTION_EXAMINE_LIMIT = 5_000;

export interface AttentionWalkDependencies {
  doubt: KnowledgeDoubtReader;
  /** The pages by id, read in the transaction it is called in. */
  pages(): PageReminders;
}

type ChoiceRow = {
  at: string;
  seq: number;
  project_id: string;
  kind: AttentionKind;
  source_id: string;
  source_revision: string;
  state: AttentionPreference["state"];
  snoozed_until: string | null;
  revision: number;
};
type Choice = Omit<ChoiceRow, "at" | "seq">;

/** A place in one of the two lists: its key, then what the walk left out and the instant it is judged at. */
interface Place {
  readonly cursor: readonly CursorValue[];
  /** Of a row listed there. */
  readonly row?: AttentionRow;
}

/** @internal test-only: a test reads short of the limits and at instants of its own */
export interface AttentionLimits {
  readonly examine: number;
  now(): string;
}

const WAITING: KeysetSpec<Place> = {
  ...KEYSET_CURSOR_SHAPES.attention,
  class: "display",
  columns: [
    { sql: "priority", direction: "asc", kind: "integer", read: ({ cursor }) => cursor[0]! },
    { sql: "at", direction: "desc", kind: "timestamp", read: ({ cursor }) => cursor[1]! },
    { sql: "kind", direction: "asc", kind: "integer", read: ({ cursor }) => cursor[2]! },
    { sql: "walk_seq", direction: "desc", kind: "integer", read: ({ cursor }) => cursor[3]! },
    { sql: "position", direction: "asc", kind: "integer", read: ({ cursor }) => cursor[4]! },
    { sql: "unread", direction: "asc", kind: "integer", read: ({ cursor }) => cursor.at(-2)! },
    { sql: "as_of", direction: "asc", kind: "timestamp", read: ({ cursor }) => cursor.at(-1)! },
  ],
  defaultLimit: 20,
  maxLimit: 50,
};

const PUT_AWAY: KeysetSpec<Place> = {
  ...KEYSET_CURSOR_SHAPES.attentionPutAway,
  class: "display",
  columns: [
    { sql: "updated_at", direction: "desc", kind: "timestamp", read: ({ cursor }) => cursor[0]! },
    { sql: "walk_seq", direction: "desc", kind: "integer", read: ({ cursor }) => cursor[1]! },
    { sql: "unread", direction: "asc", kind: "integer", read: ({ cursor }) => cursor.at(-2)! },
    { sql: "as_of", direction: "asc", kind: "timestamp", read: ({ cursor }) => cursor.at(-1)! },
  ],
  defaultLimit: 20,
  maxLimit: 50,
};

const CHOICE_COLUMNS = ", t.kind, t.source_revision, t.state, t.snoozed_until, t.revision";

function stands({ state, snoozed_until: until }: Choice, asOf: string): boolean {
  return state === "hidden" || (state === "snoozed" && (until ?? "") > asOf);
}

function choiceKey(choice: Choice): string {
  return attentionItemId({ kind: choice.kind, projectId: choice.project_id, sourceId: choice.source_id });
}

/** Up to `count` of `source`, and fewer only at its end. */
function take<T>(source: Iterator<T>, count: number): T[] {
  const taken: T[] = [];
  while (taken.length < count) {
    const next = source.next();
    if (next.done) break;
    taken.push(next.value);
  }
  return taken;
}

const bitsOf = (kinds: ReadonlySet<AttentionKind>) =>
  ATTENTION_KINDS.reduce((bits, kind, index) => (kinds.has(kind) ? bits + 2 ** index : bits), 0);

/** What the walk a cursor belongs to left out. A cursor this list refuses names nothing; reading it says why. */
function leftOutBy(spec: KeysetSpec<Place>, cursor: string | undefined): AttentionKind[] {
  if (cursor === undefined) return [];
  const kinds = spec.columns.map((column) => column.kind);
  const decoded = decodeCursor(cursor, { name: spec.name, version: spec.version, kinds });
  if (typeof decoded === "string") return [];
  return ATTENTION_KINDS.filter((_, index) => Number(decoded.values.at(-2)) & (2 ** index));
}

function walkKeyOf([priority, at, kind, seq, position]: readonly CursorValue[]): WalkKey {
  return [Number(priority), String(at), Number(kind), Number(seq), Number(position)];
}

/** One request in one snapshot, without the kinds that failed. */
class AttentionReading {
  private readonly sources: AttentionSources;
  private readonly items: AttentionItems;
  /** By item id, as the facts. */
  private readonly choices = new Map<string, Choice>();
  private readonly facts = new Map<string, ReminderFacts>();
  /** The kinds left out, as the cursors of this page carry them. */
  private readonly unread: number;
  /** The last place examined, when the page ends there and the list does not. */
  private examinedTo?: Place;

  public constructor(
    private readonly db: DatabaseSync,
    { doubt, pages }: AttentionWalkDependencies,
    private readonly query: AttentionQuery,
    private readonly known: Required<Pick<AttentionScope, "failed">> & Pick<AttentionScope, "forks">,
    private readonly limits: AttentionLimits,
  ) {
    this.sources = new AttentionSources(db, (projectId) => doubt.doubted(projectId), { ...query, ...known });
    this.items = new AttentionItems(db, { doubt, forks: () => this.sources.forks(), pages: pages() });
    this.unread = bitsOf(known.failed);
  }

  public page(): AttentionPage | KeysetRefusal {
    const { view = "visible", projectId, kind, cursor, limit } = this.query;
    const now = this.limits.now();
    // Told once for the totals of a first page, whose rows are then tested against it.
    const away = cursor === undefined ? this.everythingPutAway(now) : undefined;
    const page = runKeysetRows<Place>(
      this.db,
      view === "visible" ? WAITING : PUT_AWAY,
      { cursor, limit, filter: keysetFilterOf({ view, projectId, kind }) },
      ({ from, fetchLimit }) => {
        const asOf = String(from?.at(-1) ?? now);
        return view === "visible" ? this.visible(from, asOf, fetchLimit, away) : this.putAway(from, asOf, fetchLimit);
      },
      undefined,
      () => this.examinedTo,
    );
    if ("outcome" in page) return page;
    return {
      items: this.answer(page.items.flatMap(({ row }) => row ?? [])),
      completeness: page.completeness,
      ...this.totals(away),
    };
  }

  private *visible(
    from: readonly CursorValue[] | undefined,
    asOf: string,
    count: number,
    known: ReadonlyMap<string, AttentionRow> | undefined,
  ): Generator<Place, void, undefined> {
    const listed = (row: AttentionRow): Place => ({ cursor: [...row.key, this.unread, asOf], row });
    for (const rows of this.examined(this.sources.rows(from && walkKeyOf(from)), count, listed)) {
      const away = known ?? this.putAwayAmong(rows, asOf);
      yield* rows.filter((row) => !away.has(attentionItemId(row))).map(listed);
    }
  }

  private *putAway(
    from: readonly CursorValue[] | undefined,
    asOf: string,
    count: number,
  ): Generator<Place, void, undefined> {
    const placeOf = ({ at, seq }: ChoiceRow): Place => ({ cursor: [at, seq, this.unread, asOf] });
    for (const choices of this.examined(this.storedChoices(from), count, placeOf)) {
      const away = this.putAwayAmong(this.rowsOf(choices), asOf);
      yield* choices.flatMap((choice) => {
        const row = away.get(choiceKey(choice));
        return row ? [{ ...placeOf(choice), row }] : [];
      });
    }
  }

  /** `source` in chunks of `count`, up to the limit of one request; the place reached there is kept. */
  private *examined<T>(
    source: Iterator<T>,
    count: number,
    placeOf: (value: T) => Place,
  ): Generator<T[], void, undefined> {
    try {
      for (let left = this.limits.examine; left > 0; left -= count) {
        const wanted = Math.min(count, left);
        const chunk = take(source, wanted);
        if (left <= count && chunk.length === wanted) this.examinedTo = placeOf(chunk.at(-1)!);
        yield chunk;
        if (chunk.length < wanted) return;
      }
    } finally {
      source.return?.();
    }
  }

  /** The choices that are not to show, the newest first, over every project in scope. */
  private storedChoices(from?: readonly CursorValue[]): IterableIterator<ChoiceRow> {
    const { projectId } = this.query;
    const [at, seq] = from ?? startOf(PUT_AWAY_ROWS);
    return this.db
      .prepare(orderedRowsSql(PUT_AWAY_ROWS, projectId !== undefined, CHOICE_COLUMNS))
      .iterate(at!, seq!, ...(projectId === undefined ? [] : [projectId])) as IterableIterator<ChoiceRow>;
  }

  /** The reminders these choices are about, those that still wait. */
  private rowsOf(choices: readonly ChoiceRow[]): AttentionRow[] {
    return this.sources.kinds.flatMap((kind) => {
      const own = new Set(choices.filter((choice) => choice.kind === kind).map(choiceKey));
      if (own.size === 0) return [];
      const ids = choices.filter((choice) => choice.kind === kind).map((choice) => choice.source_id);
      return [...this.sources.current(kind, ids).values()].filter((row) => own.has(attentionItemId(row)));
    });
  }

  private everythingPutAway(asOf: string): Map<string, AttentionRow> {
    const standing = [...this.storedChoices()].filter((choice) => stands(choice, asOf));
    return this.putAwayAmong(this.rowsOf(standing), asOf);
  }

  /** Those of `rows` that are put away at `asOf`, by item id. */
  private putAwayAmong(rows: readonly AttentionRow[], asOf: string): Map<string, AttentionRow> {
    this.readChoices(rows);
    // What a reminder is about is read only for one with a choice to compare.
    const chosen = rows.flatMap((row) => {
      const id = attentionItemId(row);
      const choice = this.choices.get(id);
      return choice && stands(choice, asOf) && choice.source_revision.startsWith(SEEN_PREFIX)
        ? [{ id, row, seen: choice.source_revision }]
        : [];
    });
    const read = this.items.facts(
      chosen.filter(({ id }) => !this.facts.has(id)).map(({ row }) => row),
      (row) => tellingRecords(this.choices.get(attentionItemId(row))!.source_revision),
    );
    for (const [id, facts] of read) this.facts.set(id, facts);
    return new Map(
      chosen.flatMap(({ id, row, seen }) => {
        const facts = this.facts.get(id);
        return facts && isSeen(seen, facts) ? [[id, row] as const] : [];
      }),
    );
  }

  private readChoices(rows: readonly AttentionRow[]): void {
    const keys = rows.flatMap(({ kind, projectId, sourceId }) => (projectId ? [[kind, projectId, sourceId]] : []));
    if (keys.length === 0) return;
    const found = this.db
      .prepare(
        `SELECT t.project_id, t.source_id${CHOICE_COLUMNS}
         FROM ${byIdList("sqlite_autoindex_attention_preferences_2", "t")}
           ON t.project_id = json_extract(ids.value, '$[1]') AND t.kind = json_extract(ids.value, '$[0]')
             AND t.source_id = json_extract(ids.value, '$[2]')`,
      )
      .all(JSON.stringify(keys)) as Choice[];
    for (const choice of found) this.choices.set(choiceKey(choice), choice);
  }

  private answer(rows: readonly AttentionRow[]): AttentionItem[] {
    this.readChoices(rows);
    const shown = this.items.shown(rows);
    const states = this.items.states(rows);
    const away = this.query.view === "suppressed";
    return [...shown.values()].map((item) => {
      const choice = this.choices.get(item.id);
      const undetermined = this.facts.get(item.id)?.undetermined;
      return {
        ...item,
        sourceRevision: sourceRevisionOf(item.id, states.get(item.id) ?? null),
        ...(undetermined ? { undetermined } : {}),
        ...(item.projectId
          ? {
              preference: {
                revision: choice?.revision ?? 0,
                state: away && choice ? choice.state : "visible",
                ...(away && choice?.snoozed_until ? { snoozedUntil: choice.snoozed_until } : {}),
              },
            }
          : {}),
      };
    });
  }

  private totals(
    away: ReadonlyMap<string, AttentionRow> | undefined,
  ): Pick<AttentionPage, "groups" | "total" | "suppressedCount"> {
    const asked = this.query.kind ? [this.query.kind] : ATTENTION_KINDS;
    const groups = asked.map((kind): AttentionGroup => {
      if (this.known.failed.has(kind)) return { kind, state: "failed" };
      return { kind, state: this.sources.pending(kind) ? "pending" : "complete" };
    });
    if (!away) return { groups };
    const hidden = [...away.values()];
    let total = 0;
    for (const group of groups) {
      if (group.state === "failed") continue;
      group.total = this.sources.count(group.kind) - hidden.filter(({ kind }) => kind === group.kind).length;
      total += group.total;
    }
    return { groups, total, suppressedCount: hidden.length };
  }
}

export class AttentionWalk {
  private readonly forks: DataRevisionCache<UndecidedFork[]>;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: AttentionWalkDependencies,
    private readonly limits: AttentionLimits = { examine: ATTENTION_EXAMINE_LIMIT, now: nowIso },
  ) {
    this.forks = new DataRevisionCache(db);
  }

  /**
   * `unread`: kinds the caller already knows cannot be read, on top of those the cursor names. A kind that fails is left
   * out and the page taken again.
   */
  public page(query: AttentionQuery, unread: Iterable<AttentionKind> = []): AttentionPage | KeysetRefusal {
    const failed = new Set([...unread, ...leftOutBy(query.view === "suppressed" ? PUT_AWAY : WAITING, query.cursor)]);
    const kept = this.keptForks(query);
    return runReadTransaction(this.db, () => {
      const forks = kept?.revision === currentDataRevision(this.db) ? kept.forks : undefined;
      for (;;) {
        try {
          return new AttentionReading(this.db, this.dependencies, query, { failed, forks }, this.limits).page();
        } catch (error) {
          if (!(error instanceof KindReadError) || failed.has(error.kind)) throw error;
          failed.add(error.kind);
        }
      }
    });
  }

  /**
   * The undecided forks and the revision they are of: finding them walks every replacement, and pages follow each other
   * at one revision. The cache answers outside a transaction only, so the snapshot of a page takes them when it is of
   * that revision and reads its own when something was written since.
   */
  private keptForks({ kind, projectId }: AttentionQuery): { revision: number; forks: UndecidedFork[] } | undefined {
    if (kind !== undefined && kind !== "knowledge") return undefined;
    const revision = currentDataRevision(this.db);
    try {
      return { revision, forks: this.forks.get(projectId ?? "*", () => openForks(this.db, projectId)) };
    } catch {
      // Read again in the snapshot, where a kind that cannot be read is named.
      return undefined;
    }
  }
}
