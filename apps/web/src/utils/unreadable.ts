import { ownEntry } from "./own-entry";
import { t, translatedRecord } from "../i18n";

/** The names of stored parts as the pages call them. */
const partNames: Record<string, string> = translatedRecord({
  appliesTo: "knowledge.appliesToPaths",
  changedFileChanges: "labels.changedFiles",
  changedFiles: "labels.changedFiles",
  changedFilesProvenance: "labels.changedFiles",
  conventionWithdrawal: "unreadable.conventionWithdrawal",
  overlaps: "knowledge.overlapList",
  references: "knowledge.references",
  review: "unreadable.review",
  sourceSessionIds: "unreadable.sourceSessionIds",
  sources: "unreadable.sourceSessionIds",
  state: "unreadable.reportEdits",
  tags: "knowledge.tags",
  verification: "common.verification",
  works: "unreadable.reportWorks",
});

/** What to say beside a record of which some stored parts cannot be read; undefined when all can. */
export function unreadableNote(parts: readonly string[] | undefined): string | undefined {
  if (!parts?.length) return undefined;
  const names = new Set(parts.map((part) => ownEntry(partNames, part, t("unreadable.reportText"))));
  return t("unreadable.parts", { names: [...names].join(t("common.listSeparator")) });
}
