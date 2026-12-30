import type {
  ImportChoices,
  ImportDifferenceGroup,
  ImportDifferenceRow,
  ImportDifferences,
  ImportSide,
  ImportTake,
  ImportTakenCounts,
} from "@work-intelligence/core";

type Cell = Pick<ImportDifferenceGroup, "projectId" | "table">;

/** What a choice needs to know of a row, so that it still counts when the row is no longer listed. */
export type DifferenceRecord = Pick<ImportDifferenceRow, "projectId" | "table" | "id" | "newer">;

interface DifferencePick {
  record: DifferenceRecord;
  side: ImportSide;
}

/** The rows a list or a bulk choice covers; an empty value covers all of them. */
export interface DifferenceScope {
  projectId: string;
  table: ImportDifferenceGroup["table"] | "";
}

/** What the user changed: rules by `cellKey`, picks by `differenceKey`. */
export interface DifferenceChoices {
  rules: ReadonlyMap<string, ImportTake>;
  picks: ReadonlyMap<string, DifferencePick>;
}

export const NO_DIFFERENCE_CHOICES: DifferenceChoices = { rules: new Map(), picks: new Map() };

const cellKey = ({ projectId, table }: Cell): string => JSON.stringify([projectId, table]);

export const differenceKey = ({ table, id }: Pick<DifferenceRecord, "table" | "id">): string =>
  JSON.stringify([table, id]);

const covers = (scope: DifferenceScope, { projectId, table }: Cell): boolean =>
  (!scope.projectId || scope.projectId === projectId) && (!scope.table || scope.table === table);

const ruleOf = (differences: ImportDifferences, choices: DifferenceChoices, cell: Cell): ImportTake =>
  choices.rules.get(cellKey(cell)) ?? differences.preselected;

function sideOf(take: ImportTake, newer: ImportSide | null): ImportSide | "undecided" {
  return take === "newer" ? (newer ?? "undecided") : take;
}

/** side(r) = pick(r) ?? side(rule(project(r), table(r)), newer(r)) */
export function takenSide(
  differences: ImportDifferences,
  choices: DifferenceChoices,
  record: DifferenceRecord,
): ImportSide | "undecided" {
  const pick = choices.picks.get(differenceKey(record));
  return pick?.side ?? sideOf(ruleOf(differences, choices, record), record.newer);
}

export function countDifferences(
  differences: ImportDifferences,
  scope: DifferenceScope = { projectId: "", table: "" },
): number {
  return differences.groups.reduce((total, group) => total + (covers(scope, group) ? group.count : 0), 0);
}

/** taken(s) = Σ_groups count·[side(rule) = s] + Σ_picks ([side(pick) = s] − [side(rule) = s]) */
export function takenCounts(differences: ImportDifferences, choices: DifferenceChoices): ImportTakenCounts {
  const taken: ImportTakenCounts = { file: 0, local: 0, undecided: 0 };
  for (const group of differences.groups) {
    taken[sideOf(ruleOf(differences, choices, group), group.newer)] += group.count;
  }
  for (const { record, side } of choices.picks.values()) {
    taken[sideOf(ruleOf(differences, choices, record), record.newer)] -= 1;
    taken[side] += 1;
  }
  return taken;
}

/** The rule every row in the scope follows, or `null` when they follow different ones. */
export function sharedRule(
  differences: ImportDifferences,
  choices: DifferenceChoices,
  scope: DifferenceScope,
): ImportTake | null {
  const rules = new Set(
    differences.groups.filter((group) => covers(scope, group)).map((group) => ruleOf(differences, choices, group)),
  );
  const [first] = rules;
  return first !== undefined && rules.size === 1 ? first : null;
}

/** A bulk choice sets the rule of each project and table in the scope, listed or not; picks stand above it. */
export function withRule(
  differences: ImportDifferences,
  choices: DifferenceChoices,
  scope: DifferenceScope,
  take: ImportTake,
): DifferenceChoices {
  const rules = new Map(choices.rules);
  for (const group of differences.groups) if (covers(scope, group)) rules.set(cellKey(group), take);
  return { ...choices, rules };
}

export function withPick(choices: DifferenceChoices, record: DifferenceRecord, side: ImportSide): DifferenceChoices {
  return { ...choices, picks: new Map(choices.picks).set(differenceKey(record), { record, side }) };
}

export function pickedIn(choices: DifferenceChoices, scope: DifferenceScope): number {
  return [...choices.picks.values()].filter(({ record }) => covers(scope, record)).length;
}

export function withoutPicks(choices: DifferenceChoices, scope: DifferenceScope): DifferenceChoices {
  return { ...choices, picks: new Map([...choices.picks].filter(([, { record }]) => !covers(scope, record))) };
}

/** Every rule is written out, also the ones the user left alone, so the import never fills one in by itself. */
export function sentChoices(differences: ImportDifferences, choices: DifferenceChoices): ImportChoices {
  const cells = new Map(differences.groups.map((group) => [cellKey(group), group]));
  return {
    digest: differences.digest,
    rules: [...cells.values()].map(({ projectId, table }) => ({
      projectId,
      table,
      take: ruleOf(differences, choices, { projectId, table }),
    })),
    picks: [...choices.picks.values()].map(({ record: { table, id }, side }) => ({ table, id, side })),
  };
}
