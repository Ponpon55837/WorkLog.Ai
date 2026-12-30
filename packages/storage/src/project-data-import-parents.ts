import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow, ProjectDataTable, ProjectDataValue } from "@work-intelligence/core";
import { IMPORT_REASON_ZH } from "./import-reason-text.js";
import {
  parentTableOf,
  PROJECT_DATA_REFERENCES,
  referencesOf,
  type ProjectDataReference,
} from "./project-data-references.js";

const REFERENCED_TABLES: ReadonlySet<ProjectDataTable> = new Set(PROJECT_DATA_REFERENCES.map(({ parent }) => parent));

const PARENT_COLUMNS = new Map(
  [...REFERENCED_TABLES].map((parent) => [parent, [...new Set(["id", ...columnsReadOf(parent)])]] as const),
);

/** What a row says wrong by itself, whatever its parents are. */
const OWN_ROW_RULES: Partial<Record<ProjectDataTable, (row: ProjectDataRow) => string | undefined>> = {
  session_links: (row) => (row.session_id === row.related_session_id ? IMPORT_REASON_ZH.linkToItself : undefined),
  outstanding_item_events: (row) => {
    const cited = [row.cleanup_request_id, row.cleanup_proposal_id].filter((id) => typeof id === "string").length;
    if (cited === 1) return IMPORT_REASON_ZH.cleanupEventHalf;
    return cited === 2 && row.source !== "web" && row.source !== "agent"
      ? IMPORT_REASON_ZH.cleanupEventStatus
      : undefined;
  },
};

/** The columns the reference list reads of a table's rows as parents. */
function columnsReadOf(parent: ProjectDataTable): string[] {
  return PROJECT_DATA_REFERENCES.flatMap((reference) => [
    ...(reference.parent === parent && reference.owner ? ["project_id"] : []),
    ...reference.agree.flatMap((rule) => {
      if (rule.through === undefined) return reference.parent === parent ? [rule.parent] : [];
      if (reference.parent === parent) return [rule.through];
      return parentTableOf(reference.parent, rule.through) === parent ? [rule.parent] : [];
    }),
  ]);
}

/**
 * A parent row as the import leaves it: the file's row where it is written, else the row here, else the file's row. The
 * rows here are read in one statement per table for the parents the file cites, and by id for the rest.
 */
export class ImportParents {
  private readonly written = new Map<string, ProjectDataRow>();
  private readonly stored = new Map<ProjectDataTable, Map<string, ProjectDataRow | undefined>>();
  private readonly inFile = new Map<ProjectDataTable, Map<string, ProjectDataRow>>();

  public constructor(
    private readonly db: DatabaseSync,
    private readonly tables: Readonly<Record<ProjectDataTable, ProjectDataRow[]>>,
    private readonly projectIds: ReadonlyMap<string, string>,
  ) {}

  public write(table: ProjectDataTable, row: ProjectDataRow): void {
    if (REFERENCED_TABLES.has(table)) this.written.set(`${table} ${String(row.id)}`, row);
  }

  public find(table: ProjectDataTable, id: string): ProjectDataRow | undefined {
    return this.written.get(`${table} ${id}`) ?? this.storedRow(table, id) ?? this.fileRow(table, id);
  }

  public isStored(table: ProjectDataTable, id: string): boolean {
    return this.storedRow(table, id) !== undefined;
  }

  /** The file's own row, with its project as it is here. */
  public fileRow(table: ProjectDataTable, id: string): ProjectDataRow | undefined {
    let rows = this.inFile.get(table);
    if (!rows) {
      rows = new Map(this.tables[table].map((row) => [String(row.id), row]));
      this.inFile.set(table, rows);
    }
    const row = rows.get(id);
    if (typeof row?.project_id !== "string") return row;
    return { ...row, project_id: this.projectIds.get(row.project_id) ?? row.project_id };
  }

  private storedRow(table: ProjectDataTable, id: string): ProjectDataRow | undefined {
    let rows = this.stored.get(table);
    if (!rows) {
      rows = new Map();
      this.stored.set(table, rows);
      this.load(table, this.citedIds(table), rows);
    }
    if (!rows.has(id)) this.load(table, [id], rows);
    return rows.get(id);
  }

  private citedIds(parent: ProjectDataTable): string[] {
    const ids = new Set<string>();
    for (const reference of PROJECT_DATA_REFERENCES) {
      if (reference.parent !== parent) continue;
      for (const row of this.tables[reference.table]) {
        const id = row[reference.column];
        if (typeof id === "string") ids.add(id);
      }
    }
    return [...ids];
  }

  private load(table: ProjectDataTable, ids: string[], rows: Map<string, ProjectDataRow | undefined>): void {
    for (const id of ids) rows.set(id, undefined);
    for (const row of this.db
      .prepare(
        `SELECT ${PARENT_COLUMNS.get(table)!.join(", ")} FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(ids)) as ProjectDataRow[]) {
      rows.set(String(row.id), row);
    }
  }
}

function citedParent(reference: ProjectDataReference, row: ProjectDataRow): string | undefined {
  const { when } = reference;
  if (when && row[when.column] !== when.value) return undefined;
  const id = row[reference.column];
  return typeof id === "string" ? id : undefined;
}

/** The parent of a row without a project of its own must be in the file, and here in the project the file gives it. */
function ownerIssue(reference: ProjectDataReference, id: string, parents: ImportParents): string | undefined {
  const declared = parents.fileRow(reference.parent, id);
  return declared && declared.project_id === (parents.find(reference.parent, id) ?? declared).project_id
    ? undefined
    : IMPORT_REASON_ZH.otherProject;
}

function disagreement(
  reference: ProjectDataReference,
  row: ProjectDataRow,
  parent: ProjectDataRow,
  parents: ImportParents,
): string | undefined {
  const valueOf = (column: string, through?: string): ProjectDataValue => {
    if (through === undefined) return parent[column] ?? null;
    return parents.find(parentTableOf(reference.parent, through), String(parent[through]))?.[column] ?? null;
  };
  return reference.agree.find((rule) => {
    const value = valueOf(rule.parent, rule.through);
    if (rule.own !== undefined) return value !== (row[rule.own] ?? null);
    return value === null || (rule.values !== undefined && !rule.values.includes(String(value)));
  })?.reason;
}

/** What is wrong with one reference: the parent says otherwise, or it is not here. */
function referenceIssue(
  reference: ProjectDataReference,
  row: ProjectDataRow,
  id: string,
  parents: ImportParents,
  available: (table: ProjectDataTable, id: string) => boolean,
): string | undefined {
  const parent = parents.find(reference.parent, id);
  if (reference.owner) {
    const issue = ownerIssue(reference, id, parents);
    if (issue) return issue;
  }
  if (reference.travels && !parents.fileRow(reference.parent, id)) return reference.travels;
  const expected = reference.unavailable !== undefined && (parent !== undefined || !reference.optional);
  const serves = () =>
    available(reference.parent, id) || (reference.storedServes === true && parents.isStored(reference.parent, id));
  if (expected && !serves()) return reference.unavailable;
  return parent && disagreement(reference, row, parent, parents);
}

/**
 * Why the parents of a file's row refuse it, by `PROJECT_DATA_REFERENCES` in its order.
 * `row` has its project as it is here; `available(table, id)` is whether the import leaves that row.
 */
export function parentIssue(
  table: ProjectDataTable,
  row: ProjectDataRow,
  parents: ImportParents,
  available: (table: ProjectDataTable, id: string) => boolean,
): string | undefined {
  const own = OWN_ROW_RULES[table]?.(row);
  if (own) return own;
  for (const reference of referencesOf(table)) {
    const id = citedParent(reference, row);
    const issue = id === undefined ? undefined : referenceIssue(reference, row, id, parents, available);
    if (issue) return issue;
  }
  return undefined;
}
