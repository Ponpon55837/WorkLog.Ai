/**
 * What a listed reminder shows, what a stored choice about it is compared by, and what the revision a client sends back
 * is made of: each read for the rows asked about and no other.
 */
import type { DatabaseSync } from "node:sqlite";
import type { AttentionItem, AttentionKind } from "@work-intelligence/core";
import { sliceWholeCharacters } from "@work-intelligence/shared";
import type { ReminderFacts } from "./attention-facts.js";
import { readingKind, type AttentionSources } from "./attention-sources.js";
import type { AttentionRow } from "./attention-streams.js";
import { throughIndex } from "./database-schema.js";
import type { InDoubtKnowledge, KnowledgeDoubtReader } from "./knowledge-doubt.js";
import type { UndecidedFork } from "./knowledge-forks.js";
import type { PageReminders } from "./knowledge-page-reminders.js";
import type { StalenessOnce } from "./knowledge-staleness.js";
import { MISSING_DETAILS_SQL } from "./query/attention-index-sql.js";
import { byIdList, idListJson, idProjectListJson } from "./query/single-candidate.js";
import { storedCountSql } from "./stored-cell-sql.js";
import { CELLS } from "./stored-cells.js";

const TITLE_LENGTH = 500;
const FORK_NAMED_LIMIT = 3;

/** What a kind adds to the parts every item has. */
type Shown = Pick<AttentionItem, "title"> &
  Partial<Pick<AttentionItem, "count" | "unreadable" | "forked" | "sourceVoided">> & {
    target?: Partial<AttentionItem["target"]>;
  };
type BySource<T> = ReadonlyMap<string, T>;
/** At most how many records of a reminder can matter to the choice made about it. */
type RecordLimit = (row: AttentionRow) => number;

/** Each answers by source id. One that was gone by the time it was read is in none. */
interface KindReader {
  shown(rows: readonly AttentionRow[]): BySource<Shown>;
  facts(rows: readonly AttentionRow[], limit?: RecordLimit): BySource<ReminderFacts>;
  states(rows: readonly AttentionRow[]): BySource<unknown>;
}

const idsOf = (rows: readonly AttentionRow[]) => rows.map(({ sourceId }) => sourceId);

function mapRows<T>(rows: readonly AttentionRow[], of: (row: AttentionRow) => T | undefined): Map<string, T> {
  const found = new Map<string, T>();
  for (const row of rows) {
    const value = of(row);
    if (value !== undefined) found.set(row.sourceId, value);
  }
  return found;
}

/** A request is compared by its status, a decision by nothing of its own. */
class PointedRecords implements KindReader {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly kind: "synthesis" | "backfill" | "decision",
  ) {}

  public shown(rows: readonly AttentionRow[]): BySource<Shown> {
    const ids = idListJson(idsOf(rows));
    if (this.kind === "decision") {
      const found = this.db
        .prepare(
          `SELECT d.id, substr(d.text, 1, ${TITLE_LENGTH}) AS title
           FROM ${byIdList("sqlite_autoindex_session_decisions_1", "d")} ON d.id = ids.value`,
        )
        .all(ids) as Array<{ id: string; title: string }>;
      return new Map(found.map(({ id, title }) => [id, { title, count: 1 }]));
    }
    const synthesis = this.kind === "synthesis";
    const table = synthesis ? "report_synthesis_requests" : "metadata_backfill_requests";
    const found = this.db
      .prepare(
        `SELECT r.id, ${storedCountSql("r.source_session_ids_json", CELLS[table].source_session_ids_json)} AS count
           ${synthesis ? ', r.period, r.range_from AS "from", r.range_to AS "to"' : ""}
         FROM ${byIdList(`sqlite_autoindex_${table}_1`, "r")}
           ON r.id = ids.value`,
      )
      .all(ids) as Array<
      { id: string; count: number | null } & Pick<AttentionItem["target"], "period" | "from" | "to">
    >;
    return new Map(
      found.map(({ id, count, ...target }) => [
        id,
        { title: "", ...(count === null ? { unreadable: ["sourceSessionIds" as const] } : { count }), target },
      ]),
    );
  }

  public facts(rows: readonly AttentionRow[]): BySource<ReminderFacts> {
    return mapRows(rows, (row) => ({ own: this.ownOf(row), related: [] }));
  }

  public states(rows: readonly AttentionRow[]): BySource<unknown> {
    return mapRows(rows, (row) => this.ownOf(row));
  }

  private ownOf({ reason }: AttentionRow): string[] {
    return this.kind === "decision" ? [] : [reason];
  }
}

/**
 * A kind that waits again when a person overturns an Agent's verdict: how often that has happened is part of what the
 * reminder is about, so one put away comes back after each.
 */
class Overturnable implements KindReader {
  /** By source id. */
  private readonly overturned = new Map<string, number>();

  public constructor(
    private readonly db: DatabaseSync,
    private readonly kind: "decision" | "knowledge",
    private readonly reader: KindReader,
  ) {}

  public shown(rows: readonly AttentionRow[]): BySource<Shown> {
    return this.reader.shown(rows);
  }

  public facts(rows: readonly AttentionRow[]): BySource<ReminderFacts> {
    return this.counting(rows, this.reader.facts(rows), (facts, count) => ({
      ...facts,
      related: [...facts.related, `overturned:${count}`],
    }));
  }

  public states(rows: readonly AttentionRow[]): BySource<unknown> {
    return this.counting(rows, this.reader.states(rows), (state, count) => [state, count]);
  }

  /** `answers` as they were for what was never overturned. */
  private counting<T>(rows: readonly AttentionRow[], answers: BySource<T>, add: (answer: T, count: number) => T) {
    this.count(rows.filter(({ sourceId }) => !this.overturned.has(sourceId)));
    const counted = new Map(answers);
    for (const [id, answer] of answers) {
      const count = this.overturned.get(id);
      if (count) counted.set(id, add(answer, count));
    }
    return counted;
  }

  private count(unread: readonly AttentionRow[]): void {
    if (unread.length === 0) return;
    const found = this.db
      .prepare(
        `SELECT i.item_id AS id, COUNT(*) AS count
         FROM ${byIdList("idx_agent_review_items_overturned", "i")}
           ON i.project_id = json_extract(ids.value, '$[1]') AND i.item_kind = ?
             AND i.item_id = json_extract(ids.value, '$[0]')
         WHERE i.overturned_at IS NOT NULL
         GROUP BY i.item_id`,
      )
      .all(idProjectListJson(unread.map((row) => [row.sourceId, row.projectId!])), this.kind) as Array<{
      id: string;
      count: number;
    }>;
    for (const { sourceId } of unread) this.overturned.set(sourceId, 0);
    for (const { id, count } of found) this.overturned.set(id, count);
  }
}

/**
 * The records each project's reminder is about: how many with their newest write, and which. An item that was reopened is
 * a new record: its id and how many times it has gone back to pending.
 */
const COUNTED = {
  outstanding: {
    counts: `SELECT ids.value AS id, COUNT(*) AS count, MAX(o.joined_revision) AS newest
      FROM ${byIdList("idx_open_sessions_order", "o")} ON o.kind = 'outstanding' AND o.project_id = ids.value
      CROSS JOIN ${throughIndex("idx_outstanding_items_project_status", "i")}
        ON i.project_id = o.project_id AND i.status = 'pending' AND i.source_session_id = o.session_id
      GROUP BY ids.value`,
    records: `SELECT i.id || '@' || COALESCE((SELECT NULLIF(COUNT(*), 0)
        FROM ${throughIndex("idx_outstanding_item_events_item", "e")}
        WHERE e.item_id = i.id AND e.to_status = 'pending' AND e.from_status IS NOT NULL), '') AS record
      FROM ${throughIndex("idx_open_sessions_order", "o")}
      CROSS JOIN ${throughIndex("idx_outstanding_items_project_status", "i")}
        ON i.project_id = o.project_id AND i.status = 'pending' AND i.source_session_id = o.session_id
      WHERE o.kind = 'outstanding' AND o.project_id = ? LIMIT ?`,
  },
  metadata: {
    counts: `SELECT ids.value AS id, COUNT(*) AS count, MAX(s.change_seq) AS newest
      FROM ${byIdList("idx_sessions_missing_details", "s")} ON s.project_id = ids.value AND ${MISSING_DETAILS_SQL("s.")}
      GROUP BY ids.value`,
    records: `SELECT s.id AS record FROM ${throughIndex("idx_sessions_missing_details", "s")}
      WHERE s.project_id = ? AND ${MISSING_DETAILS_SQL("s.")} LIMIT ?`,
  },
} as const;

/** One reminder per project, about all its records of the kind. */
class CountedRecords implements KindReader {
  private readonly counts = new Map<string, { count: number; newest: number }>();

  public constructor(
    private readonly db: DatabaseSync,
    private readonly sql: (typeof COUNTED)[keyof typeof COUNTED],
  ) {}

  public shown(rows: readonly AttentionRow[]): BySource<Shown> {
    this.count(rows);
    return mapRows(rows, ({ sourceId }) => ({ title: "", count: this.counts.get(sourceId)!.count }));
  }

  public facts(rows: readonly AttentionRow[], limit?: RecordLimit): BySource<ReminderFacts> {
    const read = this.db.prepare(this.sql.records);
    return mapRows(rows, (row) => {
      const records = read.all(row.sourceId, limit?.(row) ?? -1) as Array<{ record: string }>;
      return { own: [], related: records.map(({ record }) => record) };
    });
  }

  public states(rows: readonly AttentionRow[]): BySource<unknown> {
    this.count(rows);
    return mapRows(rows, ({ sourceId }) => {
      const { count, newest } = this.counts.get(sourceId)!;
      return [count, newest];
    });
  }

  private count(rows: readonly AttentionRow[]): void {
    const unread = idsOf(rows).filter((id) => !this.counts.has(id));
    if (unread.length === 0) return;
    const found = this.db.prepare(this.sql.counts).all(idListJson(unread)) as Array<{
      id: string;
      count: number;
      newest: number;
    }>;
    for (const { id, count, newest } of found) this.counts.set(id, { count, newest });
  }
}

/** An item both forked and in doubt shows the fork. */
class KnowledgeReminders implements KindReader {
  private readonly items = new Map<string, InDoubtKnowledge>();
  private rulesFound?: ReadonlySet<string>;

  public constructor(
    private readonly doubt: KnowledgeDoubtReader,
    private readonly staleness: StalenessOnce,
    private readonly forks: () => BySource<UndecidedFork>,
  ) {}

  public shown(rows: readonly AttentionRow[]): BySource<Shown> {
    this.rulesFound ??= new Set([...this.forks().values()].flatMap(({ ruleIds }) => ruleIds));
    const rules = this.rulesFound;
    return this.either<Shown>(
      rows,
      ({ title, ruleIds }) => ({
        title,
        count: ruleIds.length,
        target: { knowledgeIds: ruleIds.slice(0, FORK_NAMED_LIMIT) },
      }),
      (items) =>
        new Map(
          items.map(({ id, title, review }) => [
            id,
            {
              title,
              ...(rules.has(id) ? { forked: true } : {}),
              ...(review?.reason === "source_voided" ? { sourceVoided: true } : {}),
            },
          ]),
        ),
    );
  }

  /** A fork is about its active rules and nothing else: a new one brings the reminder back, whatever its branch. */
  public facts(rows: readonly AttentionRow[]): BySource<ReminderFacts> {
    return this.either<ReminderFacts>(
      rows,
      ({ ruleIds }) => ({ own: ["forked"], related: ruleIds }),
      (items) => this.doubt.reminderFacts(items),
    );
  }

  public states(rows: readonly AttentionRow[]): BySource<unknown> {
    return this.either<unknown>(
      rows,
      ({ ruleIds }) => ruleIds,
      (items) => this.doubt.reminderStates(items),
    );
  }

  private either<T>(
    rows: readonly AttentionRow[],
    ofFork: (fork: UndecidedFork) => T,
    ofItems: (items: InDoubtKnowledge[]) => BySource<T>,
  ): BySource<T> {
    const unread = rows.filter(({ sourceId, reason }) => reason !== "forked" && !this.items.has(sourceId));
    for (const item of this.doubt.itemsOf(idsOf(unread), this.staleness)) this.items.set(item.id, item);
    const found = ofItems(
      rows.flatMap(({ sourceId, reason }) => (reason === "forked" ? [] : (this.items.get(sourceId) ?? []))),
    );
    return mapRows(rows, ({ sourceId, reason }) =>
      reason === "forked" ? ofFork(this.forks().get(sourceId)!) : found.get(sourceId),
    );
  }
}

class PageRecords implements KindReader {
  public constructor(private readonly pages: PageReminders) {}

  public shown(rows: readonly AttentionRow[]): BySource<Shown> {
    return new Map(
      this.pages
        .itemsOf(idsOf(rows))
        .map(({ id, title, slug, newSessionCount }) => [id, { title, count: newSessionCount, target: { slug } }]),
    );
  }

  public facts(rows: readonly AttentionRow[]): BySource<ReminderFacts> {
    return this.pages.factsOf(idsOf(rows));
  }

  public states(rows: readonly AttentionRow[]): BySource<unknown> {
    return this.pages.revisionsOf(idsOf(rows));
  }
}

export const attentionItemId = ({ kind, projectId, sourceId }: Pick<AttentionRow, "kind" | "projectId" | "sourceId">) =>
  JSON.stringify([kind, projectId, sourceId]);

/** The three answers over rows of any kinds, by item id. One per snapshot. */
export class AttentionItems {
  private readonly readers: Record<AttentionKind, KindReader>;

  public constructor(
    private readonly db: DatabaseSync,
    readers: { doubt: KnowledgeDoubtReader; sources: AttentionSources; pages: PageReminders },
  ) {
    const { sources } = readers;
    this.readers = {
      synthesis: new PointedRecords(db, "synthesis"),
      backfill: new PointedRecords(db, "backfill"),
      decision: new Overturnable(db, "decision", new PointedRecords(db, "decision")),
      knowledge: new Overturnable(
        db,
        "knowledge",
        new KnowledgeReminders(readers.doubt, sources.staleness, () => sources.forks()),
      ),
      knowledge_page: new PageRecords(readers.pages),
      outstanding: new CountedRecords(db, COUNTED.outstanding),
      metadata: new CountedRecords(db, COUNTED.metadata),
    };
  }

  /** Without the revision and the choice. */
  public shown(rows: readonly AttentionRow[]): Map<string, Omit<AttentionItem, "sourceRevision">> {
    const names = this.projectNames(rows);
    const shown = this.byKind(rows, (reader, own) => reader.shown(own));
    const items = new Map<string, Omit<AttentionItem, "sourceRevision">>();
    for (const row of rows) {
      const id = attentionItemId(row);
      const found = shown.get(id);
      if (!found) continue;
      const { kind, sourceId, reason, sessionId } = row;
      const project = row.projectId === null ? {} : { projectId: row.projectId };
      items.set(id, {
        id,
        kind,
        sourceId,
        ...project,
        ...(row.projectId === null ? {} : { projectName: names.get(row.projectId) }),
        title: sliceWholeCharacters(found.title, 0, TITLE_LENGTH),
        ...(sessionId === undefined ? {} : { sessionId }),
        reason,
        ...(found.count ? { count: found.count } : {}),
        ...(found.unreadable ? { unreadable: found.unreadable } : {}),
        ...(found.forked ? { forked: true } : {}),
        ...(found.sourceVoided ? { sourceVoided: true } : {}),
        updatedAt: row.key[1],
        target: { kind, sourceId, ...project, ...found.target },
      });
    }
    return items;
  }

  public facts(rows: readonly AttentionRow[], limit?: RecordLimit): Map<string, ReminderFacts> {
    return this.byKind(rows, (reader, own) => reader.facts(own, limit));
  }

  public states(rows: readonly AttentionRow[]): Map<string, unknown> {
    return this.byKind(rows, (reader, own) => reader.states(own));
  }

  private byKind<T>(
    rows: readonly AttentionRow[],
    read: (reader: KindReader, rows: readonly AttentionRow[]) => BySource<T>,
  ): Map<string, T> {
    const answers = new Map<string, T>();
    for (const kind of new Set(rows.map((row) => row.kind))) {
      const own = rows.filter((row) => row.kind === kind);
      const found = readingKind(kind, () => read(this.readers[kind], own));
      for (const row of own) if (found.has(row.sourceId)) answers.set(attentionItemId(row), found.get(row.sourceId)!);
    }
    return answers;
  }

  private projectNames(rows: readonly AttentionRow[]): Map<string, string> {
    const ids = idListJson(rows.flatMap(({ projectId }) => projectId ?? []));
    const found = this.db
      .prepare(`SELECT p.id, p.name FROM ${byIdList("sqlite_autoindex_projects_1", "p")} ON p.id = ids.value`)
      .all(ids) as Array<{ id: string; name: string }>;
    return new Map(found.map(({ id, name }) => [id, name]));
  }
}
