/** A metadata update's changed files: what the Session holds after it, and the write that stores it. */

import type { DatabaseSync } from "node:sqlite";
import type {
  ChangedFileChange,
  ChangedFileProvenance,
  PartlyWrittenField,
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
import type { TextSource } from "./replaced-text.js";
import { redactStoredChangedFilesProvenance } from "./stored-json-shapes.js";
import { unreadableTexts } from "./stored-fields.js";
import { keepUnreadable } from "./unreadable-cells.js";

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

/** What each column of the files holds after an update; one it leaves as it is has none. */
interface ChangedFilesLists {
  readonly changedFiles: string[];
  readonly changedFilesProvenance?: ChangedFileProvenance[];
  readonly changedFileChanges?: ChangedFileChange[];
}

export const sendsChangedFiles = (input: ChangedFilesInput): boolean =>
  input.changedFiles !== undefined ||
  input.changedFilesProvenance !== undefined ||
  input.changedFileChanges !== undefined;

/** Statuses or sources without a list are of files the Session has: only a list can take the place of the stored one. */
const mergesFiles = (input: ChangedFilesInput): boolean =>
  input.changedFiles === undefined || input.changedFilesMode === "merge";

/**
 * The column a merge needs whole and nobody can read: the list and its sources are merged entry by entry, and the
 * statuses where some are sent. A replacing list needs none.
 */
export function unreadableChangedFiles(
  held: SessionRow,
  input: ChangedFilesInput,
): Exclude<PartlyWrittenField, "workSummary" | "sections"> | undefined {
  if (!mergesFiles(input)) return undefined;
  const merged = ["changedFiles", "changedFilesProvenance", "changedFileChanges"] as const;
  const [first] = unreadableTexts(
    "sessions",
    held,
    input.changedFileChanges === undefined ? merged.slice(0, 2) : merged,
  ).keys();
  return first;
}

const pathsOf = ({ input, changes }: SentChangedFiles): string[] => [
  ...(input.changedFiles ?? []),
  ...changedFilePathsFromChanges(changes),
];

function mergedLists(current: WorkSessionRecord, sent: SentChangedFiles): ChangedFilesLists {
  const { input, root, pathResolver } = sent;
  const { files, provenance } = mergeChangedFiles(root, current, pathsOf(sent), sent.provenance, pathResolver);
  return {
    changedFiles: files,
    changedFilesProvenance: provenance,
    ...(input.changedFileChanges === undefined
      ? {}
      : { changedFileChanges: mergeChangedFileChanges(root, current, sent.changes, pathResolver) }),
  };
}

/**
 * A replacing list without statuses or sources keeps the stored ones of the files it lists, as a completion does; a
 * column of them nobody can read stays as it is.
 */
function replacingLists(current: WorkSessionRecord, sent: SentChangedFiles, held: SessionRow): ChangedFilesLists {
  const { input, root, pathResolver } = sent;
  const listed = normalizeChangedFiles(root, pathsOf(sent), sent.provenance, pathResolver);
  const carried =
    input.changedFileChanges === undefined
      ? carryStoredChanges(root, listed, current.changedFileChanges, {}, pathResolver)
      : undefined;
  const { files, provenance } = withStoredProvenance(
    carried?.changedFiles ?? listed,
    input.changedFilesProvenance === undefined ? current.changedFilesProvenance : [],
  );
  const unreadable = unreadableTexts("sessions", held, ["changedFilesProvenance", "changedFileChanges"]);
  const leaves = (field: "changedFilesProvenance" | "changedFileChanges") =>
    input[field] === undefined && unreadable.has(field);
  return {
    changedFiles: files,
    ...(leaves("changedFilesProvenance") ? {} : { changedFilesProvenance: provenance }),
    ...(leaves("changedFileChanges") ? {} : { changedFileChanges: carried?.changes ?? sent.changes }),
  };
}

/** Inside the write transaction, over `held` as it is now: stores what was sent, and answers what was masked of it. */
export function writeChangedFiles(
  db: DatabaseSync,
  held: SessionRow,
  sent: SentChangedFiles,
  source: TextSource,
  at: string,
): RedactionSummary {
  const merges = mergesFiles(sent.input);
  const next = (merges ? mergedLists : replacingLists)(toSession(held), sent, held);
  const confirmed =
    next.changedFiles.length > 0 ||
    !merges ||
    sent.changes.length > 0 ||
    isChangedFilesMetadataConfirmed(held.changed_files_json, held.changed_files_confirmed);
  // Normalizing and merging change the document, so what is stored is masked as well; an untouched list is not.
  const provenance = next.changedFilesProvenance && redactStoredChangedFilesProvenance(next.changedFilesProvenance);
  const redactions = provenance ? combineRedactionSummaries(sent.redactions, provenance.redactions) : sent.redactions;
  keepUnreadable(db, held.id, Object.keys(next) as Array<keyof ChangedFilesLists>, source, at);
  const textOf = (list: unknown[] | undefined) => (list ? JSON.stringify(list) : null);
  db.prepare(
    `UPDATE sessions
     SET changed_files_json = @changedFiles,
         changed_files_confirmed = @changedFilesConfirmed,
         changed_files_provenance_json = coalesce(@changedFilesProvenance, changed_files_provenance_json),
         changed_file_changes_json = coalesce(@changedFileChanges, changed_file_changes_json),
         redaction_count = redaction_count + @redactionCount,
         ${receiptRevisionAssignment(`voided_at IS NULL AND ${sessionNotInProgressSql("")}`, "completed_at", {
           json: "@changedFiles",
           confirmed: "@changedFilesConfirmed",
         })}
     WHERE id = @id`,
  ).run({
    id: held.id,
    changedFiles: JSON.stringify(next.changedFiles),
    changedFilesConfirmed: confirmed ? 1 : 0,
    changedFilesProvenance: textOf(provenance?.value),
    changedFileChanges: textOf(next.changedFileChanges),
    redactionCount: redactions.total,
  });
  return redactions;
}
