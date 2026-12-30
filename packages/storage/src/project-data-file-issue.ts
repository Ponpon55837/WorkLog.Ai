import { MAX_PROJECT_DATA_ROW_BYTES, type ProjectDataTable } from "@work-intelligence/core";
import { projectDataValueTooLong, validationIssueMessage, type ProjectDataIssueWords } from "@work-intelligence/schema";
import { inEachLanguage, type LanguageText } from "@work-intelligence/shared/language-error";
import { TRANSFER_REFUSAL, TRANSFER_REFUSAL_OF } from "./import-refusal-text.js";
import { ProjectDataTransferError } from "./project-data-export.js";

/** What a check of the file found: Zod's issue, or one of ours, which has a code only once Zod took it. */
interface FileIssue {
  path: PropertyKey[];
  message: string;
  english?: string;
  code?: string;
  keys?: string[];
}

/** `["bundle", "tables", table, index, column]`: the only text of a file with a length limit of its own. */
const VALUE_PATH_LENGTH = 5;

/** What an issue says in each language. Zod's own sentences are in English, and stay so in both. */
export function issueText(issue: FileIssue | undefined): LanguageText {
  const message = issue && validationIssueMessage({ code: "custom", ...issue });
  if (!issue || message === undefined) return TRANSFER_REFUSAL.fieldFailed;
  // Zod asks for one sentence only of a value that is too long; its path words the other.
  const tooLong =
    issue.code === "too_big" && issue.path.length === VALUE_PATH_LENGTH && issue.path[1] === "tables"
      ? projectDataValueTooLong(issue.path)
      : undefined;
  return { "zh-TW": message, "en-US": issue.english ?? tooLong?.english ?? message };
}

/** A sentence in each language as an issue carries it. */
export const issueWords = (text: LanguageText): ProjectDataIssueWords => ({
  message: text["zh-TW"],
  english: text["en-US"],
});

export function invalidFileText(issue: LanguageText): LanguageText {
  return inEachLanguage((language) => TRANSFER_REFUSAL_OF.invalidFile[language](issue));
}

/**
 * The one refusal of a file whose content is not valid, for both import paths. `inFull` words an issue that is a summary
 * of a longer list with the whole list; it is called only by a reader that shows it.
 */
export function invalidFile(issue: FileIssue | undefined, inFull?: () => string): ProjectDataTransferError {
  const wholeText = inFull && (() => invalidFileText({ "zh-TW": inFull(), "en-US": inFull() }));
  return new ProjectDataTransferError("invalid_input", invalidFileText(issueText(issue)), undefined, { wholeText });
}

/** The one wording of a row over the row limit, for both import paths. */
export function projectDataRowTooLarge(table: ProjectDataTable, index: number): LanguageText {
  return inEachLanguage((language) =>
    TRANSFER_REFUSAL_OF.rowTooLarge[language](`tables.${table}[${index}]`, MAX_PROJECT_DATA_ROW_BYTES / (1024 * 1024)),
  );
}
