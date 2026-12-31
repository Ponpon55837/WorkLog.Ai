/**
 * The list of what waits for a person (#659), its first rows at once or page by page:
 *
 *   A = what waits        H = { i in A | put away(i, asOf) }        list(asOf) = A - H in key order (`attention-streams.ts`)
 *   put away(i, t) <=> its choice stands at t (hidden, or snoozed until after t) and nothing it is about is new to it
 *
 * What is not put away is listed a row per group (`attention-groups.ts`), or one by one when both the project and the
 * kind are asked for. Every page of that walk is of one data revision and judges snoozes at the instant of the first, so
 * nothing moves between two pages, and leaves out what any page before it could not read, so no kind is listed in part
 * without being named. The totals are |A| - |H| and |H|, each counted, and only for a first page. An answer to `rows = N`
 * is of one snapshot:
 *
 *   rows(N) = list[0..N)        there are more <=> |list| > N, told by the row after them
 */
import type { DatabaseSync } from "node:sqlite";
import {
  ATTENTION_KINDS,
  ATTENTION_ROW_LIMIT,
  COMPLETE,
  KEYSET_CURSOR_SHAPES,
  type AttentionCursorRefusal,
  type AttentionEntry,
  type AttentionGroup,
  type AttentionItem,
  type AttentionKind,
  type AttentionPage,
  type AttentionPreference,
  type AttentionQuery,
  type PutAwayRecord,
  type UndeterminedCount,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import {
  digestsOfOneRead,
  isSeen,
  SEEN_PREFIX,
  sourceRevisionOf,
  tellingRecords,
  type ReminderFacts,
} from "./attention-facts.js";
import { AttentionGroups, entryOf } from "./attention-groups.js";
import { attentionItemId, AttentionItems } from "./attention-items.js";
import { AttentionSources, KindReadError, type AttentionCounts, type AttentionScope } from "./attention-sources.js";
import { orderedRowsSql, PUT_AWAY_ROWS, startOf, type AttentionRow, type WalkKey } from "./attention-streams.js";
import { DataRevisionCache } from "./data-revision-cache.js";
import type { KnowledgeDoubtReader } from "./knowledge-doubt.js";
import { openForks, type UndecidedFork } from "./knowledge-forks.js";
import type { PageReminders } from "./knowledge-page-reminders.js";
import { decodeCursor, type CursorValue } from "./query/cursor-codec.js";
import { keysetFilterOf, keysetScope, readKeysetCursor, runKeysetRows, type KeysetSpec } from "./query/keyset.js";
import { byIdList, perTrackedProject } from "./query/single-candidate.js";
import { isDatabaseSchemaChangedError } from "./schema-write-gate.js";
import { currentDataRevision } from "./session-receipt.js";
import { runReadTransaction } from "./sqlite-transaction.js";

const DEFAULT_ROWS = 50;

/** The rows one page may examine: it can end there, even empty, and goes on after the last row examined. */
const ATTENTION_EXAMINE_LIMIT = 5_000;

export interface AttentionWalkDependencies {
  doubt: KnowledgeDoubtReader;
  /** The pages by id, read in the transaction it is called in, with what that has read of them (`byId`). */
  pages(revision?: number, kept?: () => boolean | undefined): PageReminders;
  explainFailure(error: unknown): unknown;
}

/** A kind that fails is only left out of the list; a database a newer build upgraded is told. */
export function throwIfUpgraded({ explainFailure }: AttentionWalkDependencies, error: unknown): void {
  const failure = explainFailure(error);
  if (isDatabaseSchemaChangedError(failure)) throw failure;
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

/**
 * A place in one of the two lists: its key, of the waiting list the data revision, then what the walk left out and the
 * instant it is judged at.
 */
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

const REVISION_AT = 5;

const WAITING: KeysetSpec<Place> = {
  ...KEYSET_CURSOR_SHAPES.attention,
  class: "display",
  columns: [
    { sql: "priority", direction: "asc", kind: "integer", read: ({ cursor }) => cursor[0]! },
    { sql: "at", direction: "desc", kind: "timestamp", read: ({ cursor }) => cursor[1]! },
    { sql: "kind", direction: "asc", kind: "integer", read: ({ cursor }) => cursor[2]! },
    { sql: "walk_seq", direction: "desc", kind: "integer", read: ({ cursor }) => cursor[3]! },
    { sql: "position", direction: "asc", kind: "integer", read: ({ cursor }) => cursor[4]! },
    { sql: "data_revision", direction: "asc", kind: "integer", read: ({ cursor }) => cursor[REVISION_AT]! },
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

/** How much of a list one request is for, and how many rows it may examine for that. */
interface Extent {
  readonly limit?: number;
  /** Where it is not that of a page. */
  readonly maxLimit?: number;
  readonly examine: number;
}

/** The first rows of the list, however many are put away before them, unless a page is asked for. */
function extentOf({ rows, limit, cursor }: AttentionQuery, examine: number): Extent {
  if (rows === undefined && (limit !== undefined || cursor !== undefined)) return { limit, examine };
  return { limit: rows ?? DEFAULT_ROWS, maxLimit: ATTENTION_ROW_LIMIT, examine: Infinity };
}

const CHOICE_COLUMNS = ", t.kind, t.source_revision, t.state, t.snoozed_until, t.revision";

/** The choices about one kind that are not to show, in no order: a seek per project of the key of a choice. */
const kindChoicesSql = (given: boolean) =>
  `SELECT t.project_id, t.source_id${CHOICE_COLUMNS}
   FROM ${perTrackedProject("sqlite_autoindex_attention_preferences_2", "t", given)}
   WHERE t.kind = ? AND ${PUT_AWAY_ROWS.where("t.")}`;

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

/**
 * What the walk a cursor belongs to left out, and its instant. A cursor this list refuses names nothing; reading it says
 * why.
 */
function walkOf(spec: KeysetSpec<Place>, cursor: string | undefined): { leftOut: AttentionKind[]; asOf?: string } {
  if (cursor === undefined) return { leftOut: [] };
  const kinds = spec.columns.map((column) => column.kind);
  const decoded = decodeCursor(cursor, { name: spec.name, version: spec.version, kinds });
  if (typeof decoded === "string") return { leftOut: [] };
  return {
    leftOut: ATTENTION_KINDS.filter((_, index) => Number(decoded.values.at(-2)) & (2 ** index)),
    asOf: String(decoded.values.at(-1)),
  };
}

function walkKeyOf([priority, at, kind, seq, position]: readonly CursorValue[]): WalkKey {
  return [Number(priority), String(at), Number(kind), Number(seq), Number(position)];
}

/** Everything put away, and how many records nobody can tell are about it each reminder with a choice has. */
interface PutAway {
  readonly rows: ReadonlyMap<string, AttentionRow>;
  readonly undetermined: ReadonlyMap<string, UndeterminedCount>;
}

/** What is the same for every page of a walk: it follows from the scope, the kinds left out, the revision and the instant. */
interface WalkConstants {
  readonly away: PutAway;
  readonly counts: AttentionCounts;
}

/** What one attempt at a page is given: the kinds left out, and what the caller already holds of the snapshot. */
interface Known extends Required<Pick<AttentionScope, "failed">>, Pick<AttentionScope, "forks"> {
  readonly revision: number;
  /** The instant every snooze of the walk is compared with. */
  readonly asOf: string;
  readonly constants?: WalkConstants;
}

/** One request in one snapshot, without the kinds that failed. */
class AttentionReading {
  private readonly sources: AttentionSources;
  private readonly items: AttentionItems;
  /** By item id, as the facts; undefined for a reminder read without one. */
  private readonly choices = new Map<string, Choice | undefined>();
  private readonly facts = new Map<string, ReminderFacts>();
  private readonly digestOf = digestsOfOneRead();
  private readonly extent: Extent;
  /** The kinds left out, as the cursors of this page carry them. */
  private readonly unread: number;
  /** A list of one project and one kind is that list as it is. */
  private readonly grouped: boolean;
  /** Everything put away, once asked for. */
  private away?: PutAway;
  /** Every choice that is not to show, in the order of a walk, once read. */
  private stored?: readonly ChoiceRow[];
  /** Of the rows listed, when they are grouped. */
  private groups?: AttentionGroups;
  /** The last place examined, when the page ends there and the list does not. */
  private examinedTo?: Place;

  public constructor(
    private readonly db: DatabaseSync,
    { doubt, pages }: AttentionWalkDependencies,
    private readonly query: AttentionQuery,
    private readonly known: Known,
    { examine }: AttentionLimits,
  ) {
    this.extent = extentOf(query, examine);
    this.sources = new AttentionSources(db, (projectId) => doubt.doubted(projectId), { ...query, ...known });
    this.items = new AttentionItems(db, {
      doubt,
      sources: this.sources,
      pages: pages(known.revision, () => this.sources.keptPages()),
    });
    this.unread = bitsOf(known.failed);
    this.grouped = query.view !== "suppressed" && !(query.projectId && query.kind);
    if (known.constants && !this.preparing()) this.resume(known.constants);
  }

  public page(): AttentionPage | AttentionCursorRefusal {
    const { view = "visible", projectId, kind, cursor, sourceId } = this.query;
    if (kind !== undefined && sourceId !== undefined) return this.one(kind, sourceId);
    const spec = view === "visible" ? WAITING : PUT_AWAY;
    const { limit, maxLimit = spec.maxLimit } = this.extent;
    const filter = keysetFilterOf({ view, projectId, kind });
    if (view === "visible" && cursor !== undefined) {
      const place = readKeysetCursor(WAITING, cursor, { filter }, keysetScope(this.db));
      if ("outcome" in place) return place;
      if (place[REVISION_AT] !== this.known.revision) return { outcome: "invalid_cursor", reason: "data_changed" };
    }
    // Told once for the totals of a first page, whose rows are then tested against it.
    if (cursor === undefined) this.everythingPutAway();
    const page = runKeysetRows<Place>(
      this.db,
      { ...spec, maxLimit },
      { cursor, limit, filter },
      ({ from, fetchLimit }) => (view === "visible" ? this.visible(from, fetchLimit) : this.putAway(from, fetchLimit)),
      undefined,
      () => this.examinedTo,
    );
    if ("outcome" in page) return page;
    return {
      items: this.entries(page.items.flatMap(({ row }) => row ?? [])),
      completeness: page.completeness,
      ...this.totals(cursor === undefined ? this.away?.rows : undefined),
    };
  }

  /** The list as it is for one record, by the keys of its rows: the length of the list costs nothing. */
  private one(kind: AttentionKind, sourceId: string): AttentionPage {
    const rows = this.known.failed.has(kind) ? [] : [...this.sources.current(kind, [sourceId]).values()];
    const away = this.putAwayAmong(rows);
    return {
      items: this.entries(rows.filter((row) => !away.has(attentionItemId(row)))),
      completeness: COMPLETE,
      ...this.totals(undefined),
    };
  }

  /** What the next page of this walk need not read again. */
  public constants(): WalkConstants | undefined {
    return this.away && !this.preparing() ? { away: this.away, counts: this.sources.counted } : undefined;
  }

  private resume({ away, counts }: WalkConstants): void {
    this.away = away;
    for (const [kind, counted] of counts) this.sources.counted.set(kind, counted);
  }

  /**
   * Whether a kind is still being prepared: its rows change without a write, so they do not follow from the revision.
   * What is kept is neither made nor used then, as a kind can be prepared again at the same revision.
   */
  private preparing(): boolean {
    return this.sources.kinds.some((kind) => this.sources.pending(kind));
  }

  private *visible(from: readonly CursorValue[] | undefined, count: number): Generator<Place, void, undefined> {
    const { revision, asOf } = this.known;
    const listed = (row: AttentionRow): Place => ({ cursor: [...row.key, revision, this.unread, asOf], row });
    // A group is placed and counted by its members that are not put away, so all that is has to be known first.
    if (this.grouped) this.groups = new AttentionGroups(this.sources, this.everythingPutAway());
    const source = this.sources.rows(from && walkKeyOf(from), this.groups?.isAway);
    for (const rows of this.examined(source, count, listed)) {
      const away = this.away?.rows ?? this.putAwayAmong(rows);
      yield* rows.filter((row) => !away.has(attentionItemId(row))).map(listed);
    }
  }

  private *putAway(from: readonly CursorValue[] | undefined, count: number): Generator<Place, void, undefined> {
    const placeOf = ({ at, seq }: ChoiceRow): Place => ({ cursor: [at, seq, this.unread, this.known.asOf] });
    for (const choices of this.examined(
      from || !this.stored ? this.storedChoices(from) : this.stored.values(),
      count,
      placeOf,
    )) {
      const away = this.away?.rows ?? this.putAwayAmong(this.rowsOf(choices));
      yield* choices.flatMap((choice) => {
        const row = away.get(choiceKey(choice));
        return row ? [{ ...placeOf(choice), row }] : [];
      });
    }
  }

  /** `source` in chunks of `count`, up to the limit of the request; the place reached there is kept. */
  private *examined<T>(
    source: Iterator<T>,
    count: number,
    placeOf: (value: T) => Place,
  ): Generator<T[], void, undefined> {
    try {
      for (let left = this.extent.examine; left > 0; left -= count) {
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

  /** Every choice in scope that is not to show. */
  private choicesInScope(): readonly Choice[] {
    const { projectId, kind } = this.query;
    if (kind === undefined) return (this.stored = [...this.storedChoices()]);
    return this.db
      .prepare(kindChoicesSql(projectId !== undefined))
      .all(...(projectId === undefined ? [] : [projectId]), kind) as Choice[];
  }

  /** The reminders these choices are about, those that still wait. */
  private rowsOf(choices: readonly Choice[]): AttentionRow[] {
    return this.sources.kinds.flatMap((kind) => {
      const own = new Set(choices.filter((choice) => choice.kind === kind).map(choiceKey));
      if (own.size === 0) return [];
      const ids = choices.filter((choice) => choice.kind === kind).map((choice) => choice.source_id);
      return [...this.sources.current(kind, ids).values()].filter((row) => own.has(attentionItemId(row)));
    });
  }

  public recordsPutAway(): PutAwayRecord[] {
    return [...this.everythingPutAway()].map(([item, { sourceId: id }]) => {
      const { state, snoozed_until: until } = this.choices.get(item)!;
      return state === "snoozed" ? { id, state, snoozedUntil: until! } : { id, state: "hidden" };
    });
  }

  private everythingPutAway(): ReadonlyMap<string, AttentionRow> {
    if (!this.away) {
      const choices = this.choicesInScope();
      for (const choice of choices) this.choices.set(choiceKey(choice), choice);
      const standing = choices.filter((choice) => stands(choice, this.known.asOf));
      const rows = this.putAwayAmong(this.rowsOf(standing));
      const undetermined = [...this.facts].flatMap(([id, facts]) =>
        facts.undetermined ? [[id, facts.undetermined] as const] : [],
      );
      this.away = { rows, undetermined: new Map(undetermined) };
    }
    return this.away.rows;
  }

  /** Those of `rows` that are put away at the instant of the walk, by item id. */
  private putAwayAmong(rows: readonly AttentionRow[]): Map<string, AttentionRow> {
    this.readChoices(rows);
    // What a reminder is about is read only for one with a choice to compare.
    const chosen = rows.flatMap((row) => {
      const id = attentionItemId(row);
      const choice = this.choices.get(id);
      return choice && stands(choice, this.known.asOf) && choice.source_revision.startsWith(SEEN_PREFIX)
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
        return facts && isSeen(seen, facts, this.digestOf) ? [[id, row] as const] : [];
      }),
    );
  }

  private readChoices(rows: readonly AttentionRow[]): void {
    const unread = rows.filter((row) => row.projectId && !this.choices.has(attentionItemId(row)));
    if (unread.length === 0) return;
    for (const row of unread) this.choices.set(attentionItemId(row), undefined);
    const found = this.db
      .prepare(
        `SELECT t.project_id, t.source_id${CHOICE_COLUMNS}
         FROM ${byIdList("sqlite_autoindex_attention_preferences_2", "t")}
           ON t.project_id = json_extract(ids.value, '$[1]') AND t.kind = json_extract(ids.value, '$[0]')
             AND t.source_id = json_extract(ids.value, '$[2]')`,
      )
      .all(JSON.stringify(unread.map(({ kind, projectId, sourceId }) => [kind, projectId, sourceId]))) as Choice[];
    for (const choice of found) this.choices.set(choiceKey(choice), choice);
  }

  /** The page's rows as they are shown, each in its place. */
  private entries(rows: readonly AttentionRow[]): AttentionEntry[] {
    const { groups } = this;
    if (!groups) return [...this.answer(rows).values()];
    const places = rows.map((row) => groups.of(row));
    const items = this.answer(places.flatMap(({ members }) => members));
    return places.flatMap((place) => entryOf(place, items));
  }

  /** By item id, in the order of `rows`. */
  private answer(rows: readonly AttentionRow[]): Map<string, AttentionItem> {
    this.readChoices(rows);
    const shown = this.items.shown(rows);
    const states = this.items.states(rows);
    const away = this.query.view === "suppressed";
    const answered = [...shown.values()].map((item): AttentionItem => {
      const choice = this.choices.get(item.id);
      const undetermined = this.away?.undetermined.get(item.id) ?? this.facts.get(item.id)?.undetermined;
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
    return new Map(answered.map((item) => [item.id, item]));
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
      const waiting = this.sources.counts(group.kind).reduce((sum, { count }) => sum + count, 0);
      group.total = waiting - hidden.filter(({ kind }) => kind === group.kind).length;
      total += group.total;
    }
    return { groups, total, suppressedCount: hidden.length };
  }
}

export class AttentionWalk {
  private readonly forks: DataRevisionCache<UndecidedFork[]>;
  private readonly away: DataRevisionCache<PutAwayRecord[]>;
  /** Of the walk read last. */
  private last?: { readonly of: string; readonly constants: WalkConstants };

  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: AttentionWalkDependencies,
    private readonly limits: AttentionLimits = { examine: ATTENTION_EXAMINE_LIMIT, now: nowIso },
  ) {
    this.forks = new DataRevisionCache(db);
    this.away = new DataRevisionCache(db);
  }

  /**
   * `unread`: kinds the caller already knows cannot be read, on top of those the cursor names. A kind that fails is left
   * out and the page taken again.
   */
  public page(query: AttentionQuery, unread: Iterable<AttentionKind> = []): AttentionPage | AttentionCursorRefusal {
    const { leftOut, asOf = this.limits.now() } = walkOf(
      query.view === "suppressed" ? PUT_AWAY : WAITING,
      query.cursor,
    );
    const failed = new Set([...unread, ...leftOut]);
    // A revision read inside a transaction of the caller can be taken back, and then be that of other data.
    const committed = !this.db.isTransaction;
    return runReadTransaction(this.db, () => {
      const revision = currentDataRevision(this.db);
      const forks = this.keptForks(query);
      for (;;) {
        const of = JSON.stringify([revision, query.projectId, query.kind, bitsOf(failed), asOf]);
        const constants = committed && this.last?.of === of ? this.last.constants : undefined;
        const known: Known = { failed, forks, revision, asOf, constants };
        try {
          const reading = new AttentionReading(this.db, this.dependencies, query, known, this.limits);
          const page = reading.page();
          const same = committed ? reading.constants() : undefined;
          if (same) this.last = { of, constants: same };
          return page;
        } catch (error) {
          if (!(error instanceof KindReadError) || failed.has(error.kind)) throw error;
          throwIfUpgraded(this.dependencies, error.cause);
          failed.add(error.kind);
        }
      }
    });
  }

  /**
   * The records the reminders of `kind` that are put away now are about. The caller's transaction has the snapshot. Until the
   * next write only the end of a snooze changes them, so what each is about is compared once per data revision.
   */
  public putAway(kind: AttentionKind, projectId?: string): PutAwayRecord[] {
    const query = { kind, projectId };
    const asOf = this.limits.now();
    const away = this.away.get(JSON.stringify([kind, projectId]), () => {
      const known: Known = {
        failed: new Set(),
        forks: this.keptForks(query),
        revision: currentDataRevision(this.db),
        asOf,
      };
      return new AttentionReading(this.db, this.dependencies, query, known, this.limits).recordsPutAway();
    });
    return away.filter(({ snoozedUntil: until }) => until === undefined || until > asOf);
  }

  /** The undecided forks: finding them walks every replacement, and pages follow each other at one revision. */
  private keptForks({ kind, projectId }: AttentionQuery): UndecidedFork[] | undefined {
    if (kind !== undefined && kind !== "knowledge") return undefined;
    try {
      return this.forks.get(projectId ?? "*", () => openForks(this.db, projectId));
    } catch {
      // Read again by the page, where a kind that cannot be read is named.
      return undefined;
    }
  }
}
