import type { AgentSessionRecord, WorkSessionRecord } from "@work-intelligence/core";
import { withSource } from "./session-source.js";

/** The list, or the entries of it that can be read; neither a number nor an empty list stands for one nobody can read. */
export function toldList<Entry>(entries: Entry[], isUnreadable: boolean): { list?: Entry[]; total?: number } {
  if (!isUnreadable) return { list: entries, total: entries.length };
  return entries.length > 0 ? { list: entries } : {};
}

export function toldFiles({
  changedFiles,
  changedFilesProvenance,
  changedFileChanges,
  unreadable = [],
}: Pick<WorkSessionRecord, "changedFiles" | "changedFilesProvenance" | "changedFileChanges" | "unreadable">) {
  const files = toldList(changedFiles, unreadable.includes("changedFiles"));
  const provenance = toldList(changedFilesProvenance, unreadable.includes("changedFilesProvenance"));
  const changes = toldList(changedFileChanges, unreadable.includes("changedFileChanges"));
  return {
    counts: {
      changedFilesCount: files.total,
      changedFilesProvenanceCount: provenance.total,
      changedFileChangesCount: changes.total,
    },
    lists: {
      changedFiles: files.list,
      changedFilesProvenance: provenance.list,
      changedFileChanges: changes.list,
    },
  };
}

export const agentSession = (session: WorkSessionRecord): AgentSessionRecord =>
  withSource({
    ...session,
    executionStatus: session.unreadable?.includes("verification") ? undefined : session.executionStatus,
    ...toldFiles(session).lists,
  });
