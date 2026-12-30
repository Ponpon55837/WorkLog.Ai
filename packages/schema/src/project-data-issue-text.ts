import {
  boundedText,
  listedIds,
  MAX_PROJECT_DATA_VALUE_LENGTH,
  MAX_STORED_JSON_DEPTH,
  type ProjectDataTable,
} from "@work-intelligence/core";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";

/** Why a file is refused: `message` is the zh-TW sentence, `english` the other. An issue without it is in English. */
export interface ProjectDataIssueWords {
  message: string;
  english: string;
}

type IssueTextTable = Record<string, Record<DisplayLanguage, (...facts: never[]) => string>>;

/** The sentences by name; `projectDataIssueWords` writes one with its facts. */
export const PROJECT_DATA_ISSUE_TEXT = {
  valueTooLong: {
    "zh-TW": (value: string, max: string) => `${value} 超過每個值 ${max} 字元的大小上限。`,
    "en-US": (value: string, max: string) => `${value} exceeds the limit of ${max} characters for one value.`,
  },
  valueTooDeep: {
    "zh-TW": (value: string, max: number) => `${value} 的巢狀層數不可超過 ${max} 層。`,
    "en-US": (value: string, max: number) => `${value} cannot be nested more than ${max} levels deep.`,
  },
  sessionIdList: {
    "zh-TW": (value: string) => `${value} 必須是 Session ID 的 JSON 陣列。`,
    "en-US": (value: string) => `${value} must be a JSON array of Session IDs.`,
  },
  overlaps: {
    "zh-TW": (value: string) => `${value} 不是有效的重複提示。`,
    "en-US": (value: string) => `${value} is not a valid list of possible duplicates.`,
  },
  version: {
    "zh-TW": (value: string) => `${value} 不是有效的版本。`,
    "en-US": (value: string) => `${value} is not a valid version.`,
  },
  integer: {
    "zh-TW": (value: string) => `${value} 必須是有效的整數。`,
    "en-US": (value: string) => `${value} must be a valid whole number.`,
  },
  textOrNull: {
    "zh-TW": (value: string) => `${value} 必須是文字或允許的空值。`,
    "en-US": (value: string) => `${value} must be text, or empty where that is allowed.`,
  },
  json: {
    "zh-TW": (value: string) => `${value} 必須包含有效的 JSON。`,
    "en-US": (value: string) => `${value} must contain valid JSON.`,
  },
  absoluteRoot: {
    "zh-TW": () => "專案根路徑必須是絕對路徑。",
    "en-US": () => "The project root path must be an absolute path.",
  },
  projectsAbsent: {
    "zh-TW": (ids: readonly string[]) => `檔頭列出的專案不在檔案內：${listedIds(ids)}。`,
    "en-US": (ids: readonly string[]) =>
      `The file does not hold these projects its header lists: ${listedIds(ids, "en-US")}.`,
  },
  projectsUnnamed: {
    "zh-TW": (ids: readonly string[]) => `檔案內的專案沒有列在檔頭：${listedIds(ids)}。`,
    "en-US": (ids: readonly string[]) =>
      `The file's header does not list these projects the file holds: ${listedIds(ids, "en-US")}.`,
  },
} satisfies IssueTextTable;

export function projectDataIssueWords<Facts extends unknown[]>(
  text: Record<DisplayLanguage, (...facts: Facts) => string>,
  ...facts: Facts
): ProjectDataIssueWords {
  return { message: text["zh-TW"](...facts), english: text["en-US"](...facts) };
}

/**
 * Names the value by table, row and column, as `tables.sessions[0].summary`, from a bundle path or a row path. The
 * column is a key of the uploaded row, so it enters the message only through `boundedText` (the table too: this takes
 * any path, and the cost of bounding it is 13 units).
 */
export function projectDataValueTooLong(path: readonly PropertyKey[]): ProjectDataIssueWords {
  const at = path.indexOf("tables");
  const [table, index, column] = at >= 0 ? path.slice(at + 1) : [undefined, undefined, path.at(-1)];
  const name =
    table === undefined
      ? boundedText(String(column))
      : `tables.${boundedText(String(table))}[${String(index)}].${boundedText(String(column))}`;
  return projectDataIssueWords(
    PROJECT_DATA_ISSUE_TEXT.valueTooLong,
    name,
    MAX_PROJECT_DATA_VALUE_LENGTH.toLocaleString("en-US"),
  );
}

export function projectDataValueTooDeep(
  table: ProjectDataTable,
  index: number,
  column: string,
  max = MAX_STORED_JSON_DEPTH,
): ProjectDataIssueWords {
  return projectDataIssueWords(
    PROJECT_DATA_ISSUE_TEXT.valueTooDeep,
    `tables.${table}[${index}].${boundedText(column)}`,
    max,
  );
}
