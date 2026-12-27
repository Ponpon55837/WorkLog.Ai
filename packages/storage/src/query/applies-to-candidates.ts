import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { combineCompleteness, type KnowledgeStatus, type ScanCompleteness } from "@work-intelligence/core";
import { appliesToLookupKeys } from "../applies-to-keys.js";
import {
  APPLIES_TO_MATCH_UNIT_LIMIT,
  appliesToColumnSql,
  createAppliesToBudget,
  settleAppliesTo,
  storedAppliesTo,
  type AppliesToBudget,
} from "../applies-to-match.js";
import { throughIndex } from "../database-schema.js";
import { rowsOf } from "../prepared-statements.js";
import { projectionReadState, type ProjectionReadState } from "../projector/read-gate.js";
import { APPLIES_TO_PATHS } from "../projector/session-paths.js";
import type { PathContext } from "../search-text.js";
import { PROJECT_NUMBER_SQL } from "./single-candidate.js";
import { windowHit } from "./scan-window.js";

export interface AppliesToCandidateRow {
  /** NULL when the stored text is above MAX_STORED_APPLIES_TO_JSON_BYTES: not loaded, and the projection is not current. */
  applies_to_json: string | null;
}

/**
 * The Knowledge whose `appliesTo` may cover one of `paths` (normalized), newest first: every match is among them, or
 * `completeness()` says why it may not be. One seek per key of `appliesToLookupKeys` and status, then the live row of
 * each candidate, so the cost follows the candidates and not the Knowledge there is. Built in the transaction that reads;
 * the caller has tried `catchUpForRead` before it.
 */
export class AppliesToCandidates {
  public readonly budget: AppliesToBudget = createAppliesToBudget();
  private readonly state: ProjectionReadState;
  private readonly keys: string;
  private readonly paths: { readonly count: number; readonly characters: number };
  private examined = 0;

  public constructor(
    private readonly db: DatabaseSync,
    /** Without one, every project: the caller's join keeps the tracked ones. */
    private readonly projectId: string | undefined,
    contexts: readonly PathContext[],
    paths: readonly string[],
    /** Only keys of Knowledge in these states are sought, so the others cost nothing; `where` checks the live row. */
    private readonly statuses: readonly KnowledgeStatus[],
  ) {
    const projects = projectId === undefined ? "tracked" : [projectId];
    this.state = projectionReadState(db, [APPLIES_TO_PATHS], projects);
    this.keys = JSON.stringify(appliesToLookupKeys(paths, contexts));
    this.paths = { count: paths.length, characters: paths.reduce((total, path) => total + path.length, 0) };
  }

  /** The candidates as `k`, with `columns` of it and of what `join` adds. */
  public *rows<Row extends AppliesToCandidateRow>(
    columns: string,
    where: string,
    parameters: readonly SQLInputValue[],
    join = "",
  ): Generator<Row> {
    if (!this.state.readable) return;
    const given = this.projectId === undefined ? [] : [this.projectId];
    const rows = rowsOf<Row>(
      this.db,
      `SELECT ${columns}, ${appliesToColumnSql("k.applies_to_json")} AS applies_to_json
         FROM (SELECT DISTINCT a.knowledge_id AS id
               FROM json_each(?) wanted CROSS JOIN ${throughIndex("idx_knowledge_applies_key", "a")}
                 ON a.key_hash = wanted.value AND a.status IN (${this.statuses.map(() => "?").join(", ")})
                   ${given.length > 0 ? `AND a.project = ${PROJECT_NUMBER_SQL}` : ""}) candidate
         CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = candidate.id ${join}
         WHERE ${where}
         ORDER BY k.updated_at DESC, k.walk_seq DESC`,
      [this.keys, ...this.statuses, ...given, ...parameters],
    );
    for (const row of rows) {
      this.examined += 1;
      const before = { ...this.budget };
      try {
        yield row;
      } finally {
        settleAppliesTo(this.budget, before);
      }
    }
  }

  /** The row's entries as its project reads them, with a grant of the budget that ends when the next row is read. */
  public entries(row: AppliesToCandidateRow, contexts: PathContext[]): Array<{ raw: string; pattern: string }> {
    return storedAppliesTo(row.applies_to_json, contexts, this.budget, this.paths);
  }

  public completeness(): ScanCompleteness {
    const cut = this.budget.exhausted
      ? [windowHit("knowledge.appliesTo.match", this.examined, APPLIES_TO_MATCH_UNIT_LIMIT, "work_budget")]
      : [];
    return combineCompleteness(this.state.completeness, cut) as ScanCompleteness;
  }
}
