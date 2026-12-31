/*
 * The lists a work summary decides: its outstanding items and its decisions (#659).
 *
 *   list(side) = the summary's list, where the summary can be read
 *              = the rows on the list of that side, by (position, id), where it cannot
 *
 * So a summary nobody can read takes no row off its list. An import and an upgrade ask it of the side whose summary
 * stays; a save does not, since its list is the one that was sent.
 */

import { decode } from "@work-intelligence/core";
import { byPlace, listItems, type PlacedRow } from "./outstanding-item-membership.js";
import { CELLS } from "./stored-cells.js";

export type ListSection = "nextSteps" | "decisions";

const readSummary = (json: unknown) => decode(CELLS.sessions.work_summary_json, typeof json === "string" ? json : null);

/** Whether something is stored as the summary, and nobody can read it. */
export const isUnreadableSummary = (json: unknown): boolean => readSummary(json).kind === "unreadable";

/** The list a stored summary holds, none where there is no summary; undefined where nobody can read it. */
export function summaryList(json: unknown, section: ListSection): string[] | undefined {
  const read = readSummary(json);
  if (read.kind === "unreadable") return undefined;
  return read.kind === "value" ? listItems(read.value[section]) : [];
}

/** The words of the rows on a list, in its order. */
export const listedWords = (rows: readonly PlacedRow[]): string[] =>
  rows
    .filter((row) => row.retiredAt === null)
    .sort(byPlace)
    .map((row) => row.text);
