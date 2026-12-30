/** On an API answer: the change position read before the answer was, so the answer holds every change up to it. */
export const CHANGE_POSITION_HEADER = "x-work-intelligence-position";

/** One database, and a number that grows with each change of it; `/api/events` opens with the one it tells changes after. */
export type ChangePosition = `${string}:${number}`;

export function changePosition(token: {
  databaseId: string;
  dataRevision: number;
  auditRevision: number;
}): ChangePosition {
  // Neither revision ever falls, so their sum tells any two moments of one database apart, and which came first.
  return `${token.databaseId}:${token.dataRevision + token.auditRevision}`;
}

/** Whether something can have changed from one position to the other: a later one, or another database. */
export function changedSince(from: ChangePosition, to: ChangePosition): boolean {
  const [[database, revision], [otherDatabase, otherRevision]] = [from.split(":"), to.split(":")];
  return database !== otherDatabase || Number(revision) < Number(otherRevision);
}
