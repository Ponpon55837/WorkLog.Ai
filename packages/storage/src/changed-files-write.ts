/** A metadata update's changed files: what the Session holds after it, and the write that stores it. */

import type { DatabaseSync } from "node:sqlite";
import type {
  ChangedFileChange,
  ChangedFileProvenance,
  RedactionSummary,
  UpdateSessionMetadataInput,
  WorkSessionRecord,
} from "@work-intelligence/core";
import type { ProjectPathResolver } from "@work-intelligence/project-policy";
import { isChangedFilesMetadataConfirmed } from "./changed-files-confirmation.js";
import { sessionNotInProgressSql } from "./query/session-index-sql.js";
import { combineRedactionSummaries } from "./secret-redaction.js";
import { receiptRevisionAssignment } from "./session-receipt.js";
import {
  carryStoredChanges,
  changedFilePathsFromChanges,
  mergeChangedFileChanges,
  mergeChangedFiles,
  normalizeChangedFiles,
  toSession,
  withStoredProvenance,
} from "./session-record-codecs.js";
import type { SessionRow } from "./session-repository.js";
import { redactStoredChangedFilesProvenance } from "./stored-json-shapes.js";

type ChangedFilesInput = Pick<
  UpdateSessionMetadataInput,
  "changedFiles" | "changedFilesProvenance" | "changedFileChanges" | "changedFilesMode"
>;

/** What an update sends of the changed files, its paths read in `root` and its provenance masked. */
export interface SentChangedFiles {
  readonly input: ChangedFilesInput;
  readonly root: string;
  readonly pathResolver: ProjectPathResolver;
  readonly changes: ChangedFileChange[];
  readonly provenance: ChangedFileProvenance[] | undefined;
  readonly redactions: RedactionSummary;
}

interface ChangedFilesLists {
  readonly files: string[];
  readonly provenance: ChangedFileProvenance[];
  readonly changes: ChangedFileChange[];
}

export const sendsChangedFiles = (input: ChangedFilesInput): boolean =>
  input.changedFiles !== undefined ||
  input.changedFilesProvenance !== undefined ||
  input.changedFileChanges !== undefined;

/** Statuses or sources without a list are of files the Session has: only a list can take the place of the stored one. */
const mergesFiles = (input: ChangedFilesInput): boolean =>
  input.changedFiles === undefined || input.changedFilesMode === "merge";

const pathsOf = ({ input, changes }: SentChangedFiles): string[] => [
  ...(input.changedFiles ?? []),
  ...changedFilePathsFromChanges(changes),
];

function mergedLists(current: WorkSessionRecord, sent: SentChangedFiles): ChangedFilesLists {
  const { root, pathResolver } = sent;
  return {
    ...mergeChangedFiles(root, current, pathsOf(sent), sent.provenance, pathResolver),
    changes: mergeChangedFileChanges(root, current, sent.changes, pathResolver),
  };
}

function replacingLists(current: WorkSessionRecord, sent: SentChangedFiles): ChangedFilesLists {
  const { input, root, pathResolver } = sent;
  const listed = normalizeChangedFiles(root, pathsOf(sent), sent.provenance, pathResolver);
  // A replacing list without statuses keeps the stored ones, as a completion does.
  const carried =
    input.changedFileChanges === undefined
      ? carryStoredChanges(root, listed, current.changedFileChanges, {}, pathResolver)
      : undefined;
  return {
    ...withStoredProvenance(
      carried?.changedFiles ?? listed,
      input.changedFilesProvenance === undefined ? current.changedFilesProvenance : [],
    ),
    changes: carried?.changes ?? sent.changes,
  };
}

/** Inside the write transaction, over `held` as it is now: stores what was sent, and answers what was masked of it. */
export function writeChangedFiles(db: DatabaseSync, held: SessionRow, sent: SentChangedFiles): RedactionSummary {
  const merges = mergesFiles(sent.input);
  const next = (merges ? mergedLists : replacingLists)(toSession(held), sent);
  const confirmed =
    next.files.length > 0 ||
    !merges ||
    sent.changes.length > 0 ||
    isChangedFilesMetadataConfirmed(held.changed_files_json, held.changed_files_confirmed);
  // Normalizing and merging change the document, so what is stored is masked as well; an untouched list is not.
  const provenance = redactStoredChangedFilesProvenance(next.provenance);
  const redactions = combineRedactionSummaries(sent.redactions, provenance.redactions);
  db.prepare(
    `UPDATE sessions
     SET changed_files_json = @changedFiles,
         changed_files_confirmed = @changedFilesConfirmed,
         changed_files_provenance_json = @changedFilesProvenance,
         changed_file_changes_json = @changedFileChanges,
         redaction_count = redaction_count + @redactionCount,
         ${receiptRevisionAssignment(`voided_at IS NULL AND ${sessionNotInProgressSql("")}`, "completed_at", {
           json: "@changedFiles",
           confirmed: "@changedFilesConfirmed",
         })}
     WHERE id = @id`,
  ).run({
    id: held.id,
    changedFiles: JSON.stringify(next.files),
    changedFilesConfirmed: confirmed ? 1 : 0,
    changedFilesProvenance: JSON.stringify(provenance.value),
    changedFileChanges: JSON.stringify(next.changes),
    redactionCount: redactions.total,
  });
  return redactions;
}
