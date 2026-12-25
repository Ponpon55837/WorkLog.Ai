import type { ThreadFold, ThreadMember, ThreadRow } from "@work-intelligence/core";
import { foldKey, type FoldMembers } from "../stores/threads";

type ThreadEntry =
  | { kind: "day"; key: string; at: string }
  /** The work moved to another folder from here; `name` is the worktree, empty for the project's main folder. */
  | { kind: "move"; key: string; name: string }
  | { kind: "member"; key: string; member: ThreadMember; worktree: boolean }
  | { kind: "fold"; key: string; fold: ThreadFold; open: boolean }
  | { kind: "fold-more"; key: string; foldKey: string };

export interface ThreadTimeline {
  entries: ThreadEntry[];
  /** The one worktree every member was recorded in; said once, above the line. */
  wholeWorktree: string;
}

/** Position: "" the main folder, a name a linked worktree, undefined when nothing was recorded. */
function position(member: ThreadMember): string | undefined {
  if (member.workspace.kind === "unrecorded") return undefined;
  return member.workspace.kind === "main" ? "" : member.workspace.name;
}

function dayKey(at: string): string {
  return new Date(at).toDateString();
}

/**
 * The rows of a thread as the line shows them. A day is printed where it changes. A move is written where a recorded
 * position differs from the recorded position before it (the main folder before the first): a member with nothing
 * recorded neither moves the work nor is counted as part of the stretch before it.
 */
export function threadTimeline(
  rows: readonly ThreadRow[],
  folds: ReadonlyMap<string, FoldMembers>,
  atLeast: boolean,
): ThreadTimeline {
  const members: ThreadMember[] = [];
  let hidden = atLeast;
  for (const row of rows) {
    if (row.kind === "session") {
      members.push(row);
      continue;
    }
    const open = folds.get(foldKey({ after: row.afterSessionId, before: row.beforeSessionId }));
    if (!open || open.hasMore) hidden = true;
    members.push(...(open?.items ?? []));
  }
  const first = members[0] ? position(members[0]) : undefined;
  const wholeWorktree = !hidden && first && members.every((member) => position(member) === first) ? first : "";

  const entries: ThreadEntry[] = [];
  let day = "";
  let current = wholeWorktree;
  function add(member: ThreadMember): void {
    if (dayKey(member.completedAt) !== day) {
      day = dayKey(member.completedAt);
      entries.push({ kind: "day", key: `day:${member.sessionId}`, at: member.completedAt });
    }
    const here = position(member);
    if (here !== undefined && here !== current) {
      entries.push({ kind: "move", key: `move:${member.sessionId}`, name: here });
      current = here;
    }
    entries.push({ kind: "member", key: member.sessionId, member, worktree: Boolean(here) });
  }
  for (const row of rows) {
    if (row.kind === "session") {
      add(row);
      continue;
    }
    const key = foldKey({ after: row.afterSessionId, before: row.beforeSessionId });
    const open = folds.get(key);
    entries.push({ kind: "fold", key, fold: row, open: Boolean(open) });
    for (const member of open?.items ?? []) add(member);
    if (open?.hasMore) entries.push({ kind: "fold-more", key: `more:${key}`, foldKey: key });
  }
  return { entries, wholeWorktree };
}
