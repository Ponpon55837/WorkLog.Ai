/** Everything that waits for a person, put away or not, as one snapshot of the database has it. */
import type { DatabaseSync } from "node:sqlite";
import {
  ATTENTION_KINDS,
  isGroupedAttentionKind,
  type AttentionKind,
  type AttentionReason,
} from "@work-intelligence/core";
import {
  ATTENTION_STREAMS,
  compareWalkKeys,
  headsSql,
  kindRank,
  placeAfter,
  startOf,
  streamByIdSql,
  streamCountsSql,
  streamSql,
  toAttentionRow,
  type AttentionRow,
  type AttentionStream,
  type StreamRow,
  type WalkKey,
} from "./attention-streams.js";
import type { DoubtedKnowledge } from "./knowledge-doubt.js";
import { openForks, type UndecidedFork } from "./knowledge-forks.js";
import {
  hasKnowledgeWithAppliesTo,
  stalenessOnce,
  type StalenessOnce,
  type StalenessState,
} from "./knowledge-staleness.js";
import { throughIndex } from "./database-schema.js";
import { REQUESTED_PAGES_SQL } from "./knowledge-page-requests.js";
import { KNOWLEDGE_PAGE_STATE } from "./projector/knowledge-page-state.js";
import { preparedOnce, type PrepareOnce } from "./prepared-statements.js";
import { projectionReadState } from "./projector/read-gate.js";
import { mergedInKeyOrder } from "./query/keyset.js";
import { idListJson } from "./query/single-candidate.js";
import { asMarkedAt, BACKFILL_REQUESTS, SYNTHESIS_REQUESTS } from "./stalled-requests.js";

/** Which kinds and projects are asked about; a kind in `failed` is left out. */
export interface AttentionScope {
  readonly projectId?: string;
  readonly kind?: AttentionKind;
  readonly failed?: ReadonlySet<AttentionKind>;
  /** The instant a request is judged to have stalled at. */
  readonly asOf: string;
  /** The undecided forks in scope, from a caller that holds those of this snapshot. */
  readonly forks?: readonly UndecidedFork[];
}

/** The source of one kind could not be read; the others can. */
export class KindReadError extends Error {
  public constructor(
    public readonly kind: AttentionKind,
    options: ErrorOptions,
  ) {
    super(`The reminders of kind ${kind} could not be read.`, options);
    this.name = "KindReadError";
  }
}

/** Runs what reads one kind, so that a failure says which. */
export function readingKind<T>(kind: AttentionKind, read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw error instanceof KindReadError ? error : new KindReadError(kind, { cause: error });
  }
}

/** Rows no index holds in order: few, and kept in memory under the same keys as a stream's. */
interface HeldRows {
  readonly kind: AttentionKind;
  readonly reason: AttentionReason;
  readonly priority: number;
  readonly rows: readonly AttentionRow[];
}

/** What stands in for the streams of a kind, and the sources its streams list that are listed elsewhere. */
interface KindParts {
  readonly pending: boolean;
  readonly streams: readonly AttentionStream[];
  readonly held: readonly HeldRows[];
  readonly without: ReadonlySet<string>;
}

/** How many reminders of one kind and reason a project has; `projectId` is null for a request of every project. */
export interface AttentionCount {
  readonly kind: AttentionKind;
  readonly reason: AttentionReason;
  readonly projectId: string | null;
  readonly count: number;
}

export type AttentionCounts = Map<AttentionKind, readonly AttentionCount[]>;

/** Whether a reminder is left out of the list its group is placed by. */
export type LeavesOut = (row: AttentionRow) => boolean;

const NONE: ReadonlySet<string> = new Set();

function heldRows(
  kind: AttentionKind,
  reason: AttentionReason,
  priority: number,
  found: readonly DoubtedKnowledge[],
): HeldRows {
  const rows = found
    .map(({ id, projectId, at, seq }): AttentionRow => ({
      key: [priority, at, kindRank(kind), seq, 0],
      kind,
      reason,
      sourceId: id,
      projectId,
    }))
    .sort((a, b) => compareWalkKeys(a.key, b.key));
  return { kind, reason, priority, rows };
}

function firstOfEachProject(rows: readonly AttentionRow[], leavesOut: LeavesOut): AttentionRow[] {
  const placed = new Set<string | null>();
  return rows.filter((row) => {
    if (placed.has(row.projectId) || leavesOut(row)) return false;
    placed.add(row.projectId);
    return true;
  });
}

function countsByProject(
  kind: AttentionKind,
  reason: AttentionReason,
  rows: readonly AttentionRow[],
): AttentionCount[] {
  const counts = new Map<string | null, number>();
  for (const { projectId } of rows) counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
  return [...counts].map(([projectId, count]) => ({ kind, reason, projectId, count }));
}

/** One per snapshot: it is made, asked and let go inside one transaction. */
export class AttentionSources {
  public readonly kinds: readonly AttentionKind[];
  /** What `counts` found so far; a caller that holds those of this scope and snapshot puts them here. */
  public readonly counted: AttentionCounts = new Map();
  /** What later work may be told of every tracked project. */
  public readonly staleness: StalenessOnce;
  private readonly parts = new Map<AttentionKind, KindParts>();
  private readonly prepareFollowing: PrepareOnce;
  private forksFound?: ReadonlyMap<string, UndecidedFork>;
  private pagesKept?: boolean;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly doubted: (projectId?: string) => DoubtedKnowledge[],
    private readonly scope: AttentionScope,
  ) {
    this.prepareFollowing = preparedOnce(db);
    this.staleness = stalenessOnce(db, "tracked");
    this.kinds = (scope.kind ? [scope.kind] : ATTENTION_KINDS).filter((kind) => !scope.failed?.has(kind));
  }

  /** The undecided forks in scope, by the item that was replaced. */
  public forks(): ReadonlyMap<string, UndecidedFork> {
    return (this.forksFound ??= new Map(
      (this.scope.forks ?? openForks(this.db, this.scope.projectId)).map((fork) => [fork.id, fork]),
    ));
  }

  /**
   * Whether the kept state of every page in scope is that of its records, once their list is read. The state of all
   * projects tells that of one only when nothing is pending.
   */
  public keptPages(): boolean | undefined {
    return this.pagesKept || this.scope.projectId !== undefined ? this.pagesKept : undefined;
  }

  /** Whether what is stored of the kind may lack some of what waits. */
  public pending(kind: AttentionKind): boolean {
    return this.partsOf(kind).pending;
  }

  /**
   * Every row after `after`, in the order of the list; with `leavesOut`, of a kind that is grouped only the first member
   * of each group it does not leave out, which is the group's place. Cost: a seek per row taken, and per project and
   * stream of it, and per member left out before the first.
   */
  public *rows(after?: WalkKey, leavesOut?: LeavesOut): Generator<AttentionRow, void, undefined> {
    const parts = this.kinds.map((kind) => this.partsOf(kind));
    const priorities = new Set(
      parts.flatMap(({ streams, held }) => [...streams, ...held]).map((part) => part.priority),
    );
    const follows = ({ key }: AttentionRow) => !after || compareWalkKeys(key, after) > 0;
    for (const priority of [...priorities].sort((a, b) => a - b)) {
      if (after && priority < after[0]) continue;
      yield* mergedInKeyOrder(
        parts.flatMap(({ streams, held, without }) => [
          ...streams
            .filter((stream) => stream.priority === priority)
            .map((stream) =>
              leavesOut && isGroupedAttentionKind(stream.kind)
                ? this.heads(stream, without, leavesOut).filter(follows).values()
                : this.read(stream, without, this.scope.projectId, after),
            ),
          ...held
            .filter((part) => part.priority === priority)
            .map(({ kind, rows }) =>
              (leavesOut && isGroupedAttentionKind(kind) ? firstOfEachProject(rows, leavesOut) : rows)
                .filter(follows)
                .values(),
            ),
        ]),
        (a, b) => compareWalkKeys(a.key, b.key),
      );
    }
  }

  /** The rows of these sources as they are now, by source id; one that waits no more has none. */
  public current(kind: AttentionKind, sourceIds: readonly string[]): Map<string, AttentionRow> {
    return readingKind(kind, () => {
      const { streams, held, without } = this.partsOf(kind);
      const asked = new Set(sourceIds);
      const list = idListJson(sourceIds);
      const listed = streams.flatMap((stream) =>
        (this.db.prepare(streamByIdSql(stream)).all(list) as StreamRow[])
          .filter((row) => !without.has(row.source_id) && this.inScope(row.project_id))
          .map((row) => toAttentionRow(stream, row)),
      );
      const kept = held.flatMap(({ rows }) => rows.filter(({ sourceId }) => asked.has(sourceId)));
      return new Map([...listed, ...kept].map((row) => [row.sourceId, row]));
    });
  }

  /**
   * The rows of `row`'s kind, reason and project after it. Cost: a seek per row taken. One call ends the rows of the
   * call before: a list asks this for each of its groups, and compiling the statement again cost more than the seeks.
   */
  public *following(row: AttentionRow): Generator<AttentionRow, void, undefined> {
    const { streams, held, without } = this.partsOf(row.kind);
    const stream = streams.find(({ reason }) => reason === row.reason);
    if (stream) return yield* this.read(stream, without, row.projectId ?? undefined, row.key, this.prepareFollowing);
    const rows = held.find(({ reason }) => reason === row.reason)?.rows ?? [];
    yield* rows.filter(({ projectId, key }) => projectId === row.projectId && compareWalkKeys(key, row.key) > 0);
  }

  /**
   * How many rows `rows()` has of the kind, by reason and project. Cost: the kind's index ranges, and a seek per row
   * where one is checked.
   */
  public counts(kind: AttentionKind): readonly AttentionCount[] {
    const known = this.counted.get(kind);
    if (known) return known;
    const counts = readingKind(kind, () => {
      const { streams, held, without } = this.partsOf(kind);
      return [
        ...streams.flatMap((stream) => this.streamCounts(stream, without)),
        ...held.flatMap(({ reason, rows }) => countsByProject(kind, reason, rows)),
      ];
    });
    this.counted.set(kind, counts);
    return counts;
  }

  private inScope(projectId: string | null): boolean {
    return this.scope.projectId === undefined || projectId === this.scope.projectId;
  }

  private streamCounts(stream: AttentionStream, without: ReadonlySet<string>): AttentionCount[] {
    const { projectId: given } = this.scope;
    const { kind, reason } = stream;
    const stored = this.db
      .prepare(streamCountsSql(stream, given !== undefined))
      .all(...(given === undefined ? [] : [given])) as Array<{ project_id: string | null; count: number }>;
    const elsewhere =
      without.size > 0 ? (this.db.prepare(streamByIdSql(stream)).all(idListJson(without)) as StreamRow[]) : [];
    const taken = new Map<string | null, number>();
    for (const { project_id: of } of elsewhere) taken.set(of, (taken.get(of) ?? 0) + 1);
    return stored.map(({ project_id: projectId, count }) => ({
      kind,
      reason,
      projectId,
      count: count - (taken.get(projectId) ?? 0),
    }));
  }

  /** The first row of each project that is listed and not left out, in the order of the list. */
  private heads(stream: AttentionStream, without: ReadonlySet<string>, leavesOut: LeavesOut): AttentionRow[] {
    const { projectId } = this.scope;
    const newest = readingKind(stream.kind, () =>
      this.db
        .prepare(headsSql(stream, projectId !== undefined))
        .all(...startOf(stream), ...(projectId === undefined ? [] : [projectId])),
    ) as StreamRow[];
    return newest
      .map((row) => toAttentionRow(stream, row))
      .flatMap((row) => {
        if (!without.has(row.sourceId) && !leavesOut(row)) return [row];
        for (const next of this.following(row)) if (!leavesOut(next)) return [next];
        return [];
      })
      .sort((a, b) => compareWalkKeys(a.key, b.key));
  }

  private *read(
    stream: AttentionStream,
    without: ReadonlySet<string>,
    projectId: string | undefined,
    after: WalkKey | undefined,
    prepare: PrepareOnce = (sql) => this.db.prepare(sql),
  ): Generator<AttentionRow, void, undefined> {
    const start = after ? placeAfter(stream, after) : startOf(stream);
    const resumed = after?.[0] === stream.priority ? after : undefined;
    let previous = resumed;
    const source = readingKind(stream.kind, () =>
      prepare(streamSql(stream, projectId !== undefined)).iterate(
        ...start,
        ...(projectId === undefined ? [] : [projectId]),
      ),
    );
    try {
      for (;;) {
        const row = readingKind(stream.kind, () => {
          const next = source.next();
          if (next.done) return undefined;
          const read = toAttentionRow(stream, next.value as StreamRow);
          // A Session the last page ended in is read again from its first decision.
          const passed = resumed !== undefined && compareWalkKeys(read.key, resumed) <= 0;
          if (!passed && previous && compareWalkKeys(read.key, previous) <= 0)
            throw new Error(`The ${stream.reason} rows of ${stream.kind} are not in key order.`);
          if (!passed) previous = read.key;
          return { read, listed: !passed && !without.has(read.sourceId) };
        });
        if (!row) return;
        if (row.listed) yield row.read;
      }
    } finally {
      source.return?.();
    }
  }

  private partsOf(kind: AttentionKind): KindParts {
    const known = this.parts.get(kind);
    if (known) return known;
    const parts = readingKind(kind, () => {
      const streams = ATTENTION_STREAMS.filter((stream) => stream.kind === kind);
      if (kind === "knowledge") return this.knowledgeParts(streams);
      if (kind === "knowledge_page") return this.pageParts(streams);
      if (kind === "synthesis" || kind === "backfill") return this.requestParts(kind, streams);
      return { pending: false, streams, held: [], without: NONE };
    });
    this.parts.set(kind, parts);
    return parts;
  }

  /** A request that stalled is stored as processing until it is marked, and waits as the failed one it is. */
  private requestParts(kind: "synthesis" | "backfill", streams: readonly AttentionStream[]): KindParts {
    const { projectId, asOf } = this.scope;
    const queue = kind === "synthesis" ? SYNTHESIS_REQUESTS : BACKFILL_REQUESTS;
    const { stalled } = asMarkedAt(this.db, queue, { projectId, now: Date.parse(asOf) });
    if (stalled.size === 0) return { pending: false, streams, held: [], without: NONE };
    const streamOf = (reason: AttentionReason) => streams.find((stream) => stream.reason === reason)!;
    const failed = streamOf("failed");
    const rows = (this.db.prepare(streamByIdSql(streamOf("processing"))).all(idListJson(stalled)) as StreamRow[])
      .map((row) => toAttentionRow(failed, row))
      .sort((a, b) => compareWalkKeys(a.key, b.key));
    return {
      pending: false,
      streams,
      held: [{ kind, reason: "failed", priority: failed.priority, rows }],
      without: stalled,
    };
  }

  /**
   * Forks are computed from the replacements and stored nowhere. An item both forked and in doubt is listed for the
   * fork: the two would share one id and one stored choice. While what is stored of doubts may be behind, the
   * contradictions are read from the reports, and what is only stale is listed as far as it may be told.
   */
  private knowledgeParts(streams: readonly AttentionStream[]): KindParts {
    const { projectId } = this.scope;
    const state = projectId === undefined ? this.staleness() : stalenessOnce(this.db, [projectId])();
    const forks = this.forks();
    const forked = heldRows(
      "knowledge",
      "forked",
      0,
      [...forks.values()].map(({ id, projectId: of, newestRuleAt, walkSeq }) => ({
        id,
        projectId: of,
        at: newestRuleAt,
        seq: walkSeq,
      })),
    );
    if (!state.pending) return { pending: false, streams, held: [forked], without: new Set(forks.keys()) };
    const doubted = this.doubted(projectId).filter(({ id }) => !forks.has(id));
    return {
      pending: this.mayBeStale(state),
      streams: state.told ? streams.filter(({ reason }) => reason === "stale") : [],
      held: [forked, heldRows("knowledge", "review", 0, doubted)],
      without: new Set([...forks.keys(), ...doubted.map(({ id }) => id)]),
    };
  }

  /** Without a Knowledge that says what it covers there is nothing that could be missing. */
  private mayBeStale({ pending }: StalenessState): boolean {
    return pending !== undefined && hasKnowledgeWithAppliesTo(this.db, this.scope.projectId);
  }

  /** The requests are facts, so they are listed even when the state of the pages cannot be read. */
  private pageParts(streams: readonly AttentionStream[]): KindParts {
    const { projectId } = this.scope;
    const { readable, completeness } = projectionReadState(
      this.db,
      [{ projection: KNOWLEDGE_PAGE_STATE }],
      projectId === undefined ? "tracked" : [projectId],
    );
    const pending = completeness.state !== "complete";
    this.pagesKept = !pending;
    if (readable) return { pending, streams, held: [], without: NONE };
    const requested = this.db
      .prepare(
        `SELECT k.id, k.project_id AS projectId, asked.at, k.walk_seq AS seq
         FROM ${REQUESTED_PAGES_SQL(projectId !== undefined)} asked
         CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_pages_1", "k")} ON k.id = asked.page_id`,
      )
      .all(...(projectId === undefined ? [] : [projectId])) as DoubtedKnowledge[];
    return { pending, streams: [], held: [heldRows("knowledge_page", "requested", 0, requested)], without: NONE };
  }
}
