import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataTable, ProjectDataValue } from "@work-intelligence/core";
import { isFoundBy, JSON_IDS, namesItsProject, rowsOfProjects } from "./project-data-export-rows.js";
import { parentTableOf, PROJECT_DATA_REFERENCES, type ProjectDataReference } from "./project-data-references.js";

/** Rows of one table that keep an export from being written: how many, and the first of their ids. */
export interface IncompleteExportTable {
  table: ProjectDataTable;
  count: number;
  ids: string[];
}

interface Condition {
  sql: string;
  values: ProjectDataValue[];
}

const SHOWN_IDS = 20;

/** The rows the reference is of, as conditions on the row `c`. */
function citing({ column, when }: ProjectDataReference): Condition {
  if (!when) return { sql: `c.${column} IS NOT NULL`, values: [] };
  return { sql: `c.${column} IS NOT NULL AND c.${when.column} = ?`, values: [when.value] };
}

/** Whether the row `c` and its parent `p` say different things, by the rules an import asks of the same reference. */
function disagreeing({ parent, agree }: ProjectDataReference): Condition {
  const values: string[] = [];
  const rules = agree.map((rule) => {
    const told =
      rule.through === undefined
        ? `p.${rule.parent}`
        : `(SELECT ${rule.parent} FROM ${parentTableOf(parent, rule.through)} WHERE id = p.${rule.through})`;
    if (rule.own !== undefined) return `c.${rule.own} IS NOT ${told}`;
    if (rule.values === undefined) return `${told} IS NULL`;
    values.push(JSON.stringify(rule.values));
    return `(${told} IS NULL OR ${told} NOT IN ${JSON_IDS})`;
  });
  return { sql: rules.join(" OR ") || "FALSE", values };
}

/** Rows of the projects whose parent is gone where it must be there, or says otherwise. One lookup by id for each row. */
function wrongParent(reference: ProjectDataReference, projectIds: readonly string[]): Condition {
  const { where, values } = rowsOfProjects(reference.table, projectIds);
  const cited = citing(reference);
  const differs = disagreeing(reference);
  const absent = reference.optional ? "FALSE" : "p.id IS NULL";
  return {
    sql: `SELECT c.id FROM (SELECT * FROM ${reference.table} WHERE ${where}) c
          LEFT JOIN ${reference.parent} p ON p.id = c.${reference.column}
          WHERE ${cited.sql}
            AND (${absent} OR (p.id IS NOT NULL AND (${differs.sql})))`,
    values: [...values, ...cited.values, ...differs.values],
  };
}

/** Rows of another project whose parent is of the projects: the file would leave them out without a word. */
function leftBehind(reference: ProjectDataReference, projectIds: readonly string[]): Condition {
  const { where, values } = rowsOfProjects(reference.parent, projectIds);
  const cited = citing(reference);
  return {
    sql: `SELECT c.id FROM (SELECT id FROM ${reference.parent} WHERE ${where}) p
          CROSS JOIN ${reference.table} c ON c.${reference.column} = p.id
          WHERE c.project_id NOT IN ${JSON_IDS} AND ${cited.sql}`,
    values: [...values, JSON.stringify(projectIds), ...cited.values],
  };
}

/** The statements that find what the references of a table say is wrong. @internal test-only */
export function completenessChecks(projectIds: readonly string[]): Array<Condition & { table: ProjectDataTable }> {
  return PROJECT_DATA_REFERENCES.filter(({ table }) => namesItsProject(table)).flatMap((reference) => {
    const ofOneProject = reference.agree.some((rule) => rule.own === "project_id" && rule.parent === "project_id");
    const checks = [wrongParent(reference, projectIds)];
    // Rows found through this very parent are already read from its side.
    if (ofOneProject && !reference.unindexed && !isFoundBy(reference.table, reference.column))
      checks.push(leftBehind(reference, projectIds));
    return checks.map((check) => ({ table: reference.table, ...check }));
  });
}

/**
 * What keeps the rows of the projects from being a whole export. For each reference `x -> parent(x)`, with S the
 * projects:
 *
 *   V(S) = { x : (project(x) in S or project(parent(x)) in S) and (parent(x) must be there and is not, or they differ) }
 *
 * and the export is written only when V(S) is empty. A row that says a project of S while its parent is of no project of S
 * is found where an index leads to it; for the tables of `FOUND_BY` only an export of the parent's project finds it.
 */
export function incompleteTables(db: DatabaseSync, projectIds: readonly string[]): IncompleteExportTable[] {
  const found = new Map<ProjectDataTable, Set<string>>();
  for (const { table, sql, values } of completenessChecks(projectIds)) {
    for (const { id } of db.prepare(sql).iterate(...values) as IterableIterator<{ id: string }>) {
      const ids = found.get(table) ?? new Set();
      found.set(table, ids.add(id));
    }
  }
  return [...found].map(([table, ids]) => ({ table, count: ids.size, ids: [...ids].sort().slice(0, SHOWN_IDS) }));
}
