/** Everything that waits for a person, put away or not, as one snapshot of the database has it. */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ATTENTION_KINDS, type AttentionKind, type AttentionReason } from "@work-intelligence/core";
import {
  ATTENTION_STREAMS,
  compareWalkKeys,
  kindRank,
  placeAfter,
  startOf,
  streamByIdSql,
  streamCountSql,
  streamSql,
  toAttentionRow,
  type AttentionRow,
  type AttentionStream,
  type StreamRow,
  type WalkKey,
} from "./attention-streams.js";
import type { DoubtedKnowledge } from "./knowledge-doubt.js";
import { openForks, type UndecidedFork } from "./knowledge-forks.js";
import { hasKnowledgeWithAppliesTo, readStalenessAsKept, type StalenessState } from "./knowledge-staleness.js";
import { KNOWLEDGE_PAGE_STATE } from "./projector/knowledge-page-state.js";
import { projectionReadState } from "./projector/read-gate.js";
import { mergedInKeyOrder } from "./query/keyset.js";
import { idListJson, perTrackedProject } from "./query/single-candidate.js";

/** Which kinds and projects are asked about; a kind in `failed` is left out. */
export interface AttentionScope {
  readonly projectId?: string;
  readonly kind?: AttentionKind;
  readonly failed?: ReadonlySet<AttentionKind>;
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
  return { kind, priority, rows };
}

/** One per snapshot: it is made, asked and let go inside one transaction. */
export class AttentionSources {
  public readonly kinds: readonly AttentionKind[];
  private readonly parts = new Map<AttentionKind, KindParts>();
  private forksFound?: ReadonlyMap<string, UndecidedFork>;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly doubted: (projectId?: string) => DoubtedKnowledge[],
    private readonly scope: AttentionScope,
  ) {
    this.kinds = (scope.kind ? [scope.kind] : ATTENTION_KINDS).filter((kind) => !scope.failed?.has(kind));
  }

  /** The undecided forks in scope, by the item that was replaced. */
  public forks(): ReadonlyMap<string, UndecidedFork> {
    return (this.forksFound ??= new Map(
      (this.scope.forks ?? openForks(this.db, this.scope.projectId)).map((fork) => [fork.id, fork]),
    ));
  }

  /** Whether what is stored of the kind may lack some of what waits. */
  public pending(kind: AttentionKind): boolean {
    return this.partsOf(kind).pending;
  }

  /** Every row after `after`, in the order of the list. Cost: a seek per row taken, and per project and stream of it. */
  public *rows(after?: WalkKey): Generator<AttentionRow, void, undefined> {
    const parts = this.kinds.map((kind) => this.partsOf(kind));
    const priorities = new Set(
      parts.flatMap(({ streams, held }) => [...streams, ...held]).map((part) => part.priority),
    );
    for (const priority of [...priorities].sort((a, b) => a - b)) {
      if (after && priority < after[0]) continue;
      yield* mergedInKeyOrder(
        parts.flatMap(({ streams, held, without }) => [
          ...streams
            .filter((stream) => stream.priority === priority)
            .map((stream) => this.read(stream, without, after)),
          ...held
            .filter((part) => part.priority === priority)
            .map(({ rows }) => rows.filter(({ key }) => !after || compareWalkKeys(key, after) > 0).values()),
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

  /** How many rows `rows()` has of the kind. Cost: the kind's index ranges, and a seek per row where one is checked. */
  public count(kind: AttentionKind): number {
    return readingKind(kind, () => {
      const { streams, held, without } = this.partsOf(kind);
      const { projectId } = this.scope;
      const given: SQLInputValue[] = projectId === undefined ? [] : [projectId];
      const list = idListJson(without);
      let count = held.reduce((sum, { rows }) => sum + rows.length, 0);
      for (const stream of streams) {
        const row = this.db.prepare(streamCountSql(stream, projectId !== undefined)).get(...given) as { count: number };
        count += row.count;
        if (without.size > 0) count -= this.db.prepare(streamByIdSql(stream)).all(list).length;
      }
      return count;
    });
  }

  private inScope(projectId: string | null): boolean {
    return this.scope.projectId === undefined || projectId === this.scope.projectId;
  }

  private *read(
    stream: AttentionStream,
    without: ReadonlySet<string>,
    after: WalkKey | undefined,
  ): Generator<AttentionRow, void, undefined> {
    const { projectId } = this.scope;
    const start = after ? placeAfter(stream, after) : startOf(stream);
    const resumed = after?.[0] === stream.priority ? after : undefined;
    let previous = resumed;
    const source = readingKind(stream.kind, () =>
      this.db
        .prepare(streamSql(stream, projectId !== undefined))
        .iterate(...start, ...(projectId === undefined ? [] : [projectId])),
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
      return { pending: false, streams, held: [], without: NONE };
    });
    this.parts.set(kind, parts);
    return parts;
  }

  /**
   * Forks are computed from the replacements and stored nowhere. An item both forked and in doubt is listed for the
   * fork: the two would share one id and one stored choice. While what is stored of doubts may be behind, the
   * contradictions are read from the reports, and what is only stale is listed as far as it may be told.
   */
  private knowledgeParts(streams: readonly AttentionStream[]): KindParts {
    const { projectId } = this.scope;
    const state = readStalenessAsKept(this.db, projectId === undefined ? "tracked" : [projectId], (found) => found);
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
    if (readable) return { pending, streams, held: [], without: NONE };
    const requested = this.db
      .prepare(
        `SELECT k.id, k.project_id AS projectId, k.update_requested_at AS at, k.walk_seq AS seq
         FROM ${perTrackedProject("idx_knowledge_pages_update_requested", "k", projectId !== undefined)}
         WHERE k.update_requested_at IS NOT NULL`,
      )
      .all(...(projectId === undefined ? [] : [projectId])) as DoubtedKnowledge[];
    return { pending, streams: [], held: [heldRows("knowledge_page", "requested", 0, requested)], without: NONE };
  }
}
