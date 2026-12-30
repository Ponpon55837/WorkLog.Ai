import { createHash } from "node:crypto";
import type {
  ImportChoices,
  ImportDifferenceGroup,
  ImportDifferences,
  ImportSide,
  ImportTake,
  ImportTakenCounts,
  ProjectDataImportStrategy,
  ProjectDataRow,
  ProjectDataTable,
  VersionedTable,
} from "@work-intelligence/core";
import { inEachLanguage } from "@work-intelligence/shared/language-error";
import { TRANSFER_REFUSAL_OF } from "./import-refusal-text.js";
import { ProjectDataTransferError } from "./project-data-export.js";
import { versionRank } from "./version-rank.js";

/** What a row that both sides have with another content takes. */
export type RowSide = ImportSide | "undecided";

/** A row whose two copies nothing puts in order. */
export interface ImportDifference extends Omit<ImportDifferenceGroup, "count"> {
  table: VersionedTable;
  /** The row's id in the file; a link stands against its pair's row, whose id is `local.id`. */
  id: string;
  local: ProjectDataRow;
  file: ProjectDataRow;
  side: RowSide;
  /** What the two copies of a Session say beside their columns, where that differs (`sessionParts`). */
  beside?: () => CopiesText<"drawings" | "makers">;
}

/** The text of both copies, by what it tells. */
export type CopiesText<Told extends string = string> = Partial<
  Record<Told, Readonly<Record<ImportSide, string | null>>>
>;

export const differenceKey = (table: ProjectDataTable, id: string): string => `${table} ${id}`;

const cellKey = (projectId: string, table: ProjectDataTable): string => JSON.stringify([projectId, table]);

/** When a copy was last changed; `null` when none of its times is set. */
export function changedAt(table: ProjectDataTable, row: ProjectDataRow): string | null {
  const rank = versionRank(table, row);
  return rank === undefined || !Number.isFinite(rank) ? null : new Date(rank).toISOString();
}

/** The side whose copy has the later time. */
export function newerSide(table: ProjectDataTable, local: ProjectDataRow, file: ProjectDataRow): ImportSide | null {
  const [here, theirs] = [changedAt(table, local), changedAt(table, file)];
  if (here === null || theirs === null || here === theirs) return null;
  return theirs > here ? "file" : "local";
}

/**
 * Names the rows with both copies of each: the file's content, and what every local copy counted. The choice between
 * the strategies is no part of it, so another strategy keeps what was chosen.
 */
function differencesDigest(contentDigest: string, differences: readonly ImportDifference[]): string {
  const rows = differences
    .map(({ table, id, origin, newer, local }) => JSON.stringify([table, id, origin, newer, local.vv ?? null]))
    .sort();
  return createHash("sha256")
    .update(JSON.stringify([contentDigest, rows]))
    .digest("hex");
}

/** The differences as a preview tells them; undefined when there are none. */
export function describeDifferences(
  differences: readonly ImportDifference[],
  contentDigest: string,
  strategy: ProjectDataImportStrategy,
): ImportDifferences | undefined {
  if (differences.length === 0) return undefined;
  const groups = new Map<string, ImportDifferenceGroup>();
  for (const { projectId, table, origin, newer } of differences) {
    const key = JSON.stringify([projectId, table, origin, newer]);
    const group = groups.get(key);
    if (group) group.count += 1;
    else groups.set(key, { projectId, table, origin, newer, count: 1 });
  }
  return {
    digest: differencesDigest(contentDigest, differences),
    preselected: strategy === "newer-wins" ? "newer" : "undecided",
    groups: [...groups.values()],
  };
}

const sideOf = (take: ImportTake, newer: ImportSide | null): RowSide =>
  take === "newer" ? (newer ?? "undecided") : take;

/**
 * side(r) = pick(r) ?? side(rule(project(r), table(r)), newer(r)), by `differenceKey`. Refuses choices that leave a row
 * without a rule or name one that is not listed: they were not made on this list.
 */
export function sidesTaken(differences: readonly ImportDifference[], choices: ImportChoices): Map<string, RowSide> {
  const rules = new Map(choices.rules.map(({ projectId, table, take }) => [cellKey(projectId, table), take]));
  const picks = new Map(choices.picks.map(({ table, id, side }) => [differenceKey(table, id), side]));
  const sides = new Map<string, RowSide>();
  for (const { projectId, table, id, newer } of differences) {
    const key = differenceKey(table, id);
    const rule = rules.get(cellKey(projectId, table));
    const side = picks.get(key) ?? (rule && sideOf(rule, newer));
    if (side === undefined) {
      throw new ProjectDataTransferError(
        "invalid_input",
        inEachLanguage((language) => TRANSFER_REFUSAL_OF.ruleMissing[language](projectId, table)),
      );
    }
    sides.set(key, side);
  }
  const unlisted = [...picks.keys()].find((key) => !sides.has(key));
  if (unlisted !== undefined) {
    throw new ProjectDataTransferError(
      "invalid_input",
      inEachLanguage((language) => TRANSFER_REFUSAL_OF.pickNotListed[language](unlisted)),
    );
  }
  return sides;
}

export function countTaken(differences: readonly ImportDifference[]): ImportTakenCounts {
  const taken: ImportTakenCounts = { file: 0, local: 0, undecided: 0 };
  for (const { side } of differences) taken[side] += 1;
  return taken;
}
