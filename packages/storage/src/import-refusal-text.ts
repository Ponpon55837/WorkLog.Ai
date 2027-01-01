import { listedIds } from "@work-intelligence/core";
import type { LanguageText } from "@work-intelligence/shared/language-error";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";

// Nothing here may import `@work-intelligence/schema` (zod): project-data-export.ts words its refusals here.
type TextTable = Record<string, Record<DisplayLanguage, (...facts: never[]) => string>>;

/** Why an import or an export did nothing, where it says the same whatever it met. */
export const TRANSFER_REFUSAL = {
  noProjectChosen: {
    "zh-TW": "請至少選擇一個要匯出的專案。",
    "en-US": "Select at least one project to export.",
  },
  planChanged: {
    "zh-TW": "確認前資料已變動，匯入計畫與你看到的預覽不同，資料沒有變更。請重新檢視預覽後再確認。",
    "en-US":
      "The data changed before you confirmed, so the import plan differs from the preview you saw. Nothing was changed. Review the new preview, then confirm.",
  },
  choicesRequired: {
    "zh-TW": "匯入檔有兩邊內容不同、無法判斷先後的紀錄，匯入前要先選擇各用哪一邊；沒有寫入任何資料。",
    "en-US":
      "The import file has records that differ on the two sides, and it cannot be told which is later. Choose which side to use for each before importing. Nothing was written.",
  },
  tooComplex: {
    "zh-TW": "匯入檔無法處理：內容結構異常或過於複雜。",
    "en-US": "The import file cannot be processed: its structure is malformed or too complex.",
  },
  noProjectInFile: {
    "zh-TW": "匯入檔中沒有可匯入的專案。",
    "en-US": "The import file has no project to import.",
  },
  projectNotInFile: {
    "zh-TW": "所選專案不在匯入檔中。",
    "en-US": "The selected project is not in the import file.",
  },
  backupFailed: {
    "zh-TW": "匯入前無法建立並檢查安全備份，資料沒有變更。",
    "en-US": "A safety backup could not be made and checked before the import. Nothing was changed.",
  },
  fieldFailed: {
    "zh-TW": "欄位驗證失敗。",
    "en-US": "A field failed validation.",
  },
  structureTooLarge: {
    "zh-TW": "內容結構異常或過於龐大。",
    "en-US": "Its structure is malformed or too large.",
  },
} satisfies Record<string, LanguageText>;

/** The same with what it met, from the facts each sentence names. */
export const TRANSFER_REFUSAL_OF = {
  maskedTooLong: {
    "zh-TW": (value: string) => `${value} 遮蔽憑證之後超過這一欄的長度上限。`,
    "en-US": (value: string) => `${value} is over the length limit of its field once credentials in it are masked.`,
  },
  tooManyProjects: {
    "zh-TW": (max: string) => `一次最多匯出 ${max} 個專案。`,
    "en-US": (max: string) => `At most ${max} projects can be exported at once.`,
  },
  projectsNotFound: {
    "zh-TW": (ids: readonly string[]) => `找不到要匯出的專案：${listedIds(ids)}。`,
    "en-US": (ids: readonly string[]) => `Projects to export not found: ${listedIds(ids, "en-US")}.`,
  },
  newerSchema: {
    "zh-TW": (version: number, latest: number) =>
      `匯入檔使用較新的 schema 版本 ${version}，此程式最高支援 ${latest}。請先更新 Work Intelligence 再匯入。`,
    "en-US": (version: number, latest: number) =>
      `The import file uses the newer schema version ${version}; this version supports up to ${latest}. Update Work Intelligence before importing.`,
  },
  olderSchema: {
    "zh-TW": (version: number, oldest: number, latest: number) =>
      `匯入檔使用 schema 版本 ${version}，此程式可匯入 ${oldest} 至 ${latest} 的匯出檔。`,
    "en-US": (version: number, oldest: number, latest: number) =>
      `The import file uses schema version ${version}; this version can import exports from ${oldest} to ${latest}.`,
  },
  invalidFile: {
    "zh-TW": (issue: LanguageText) => `匯入檔格式錯誤：${issue["zh-TW"]}`,
    "en-US": (issue: LanguageText) => `The import file is not valid: ${issue["en-US"]}`,
  },
  invalidOptions: {
    "zh-TW": (issue: LanguageText) => `匯入選項格式錯誤：${issue["zh-TW"]}`,
    "en-US": (issue: LanguageText) => `The import options are not valid: ${issue["en-US"]}`,
  },
  tooManyRows: {
    "zh-TW": (table: string, max: string) => `${table} 超過 ${max} 列的上限。`,
    "en-US": (table: string, max: string) => `${table} exceeds the limit of ${max} rows.`,
  },
  rowTooLarge: {
    "zh-TW": (row: string, mib: number) => `${row} 超過單筆資料 ${mib} MiB 的大小上限。`,
    "en-US": (row: string, mib: number) => `${row} exceeds the ${mib} MiB limit for one record.`,
  },
  columnMissing: {
    "zh-TW": (table: string, column: string) => `匯入的 ${table} 資料缺少 ${column} 欄位。`,
    "en-US": (table: string, column: string) => `The imported ${table} data has no ${column} field.`,
  },
  ruleMissing: {
    "zh-TW": (projectId: string, table: string) => `choices.rules 沒有涵蓋專案 ${projectId} 的 ${table}。`,
    "en-US": (projectId: string, table: string) => `choices.rules does not cover ${table} of project ${projectId}.`,
  },
  pickNotListed: {
    "zh-TW": (key: string) => `choices.picks 的 ${key} 不在內容不同的紀錄裡。`,
    "en-US": (key: string) => `${key} in choices.picks is not one of the records that differ.`,
  },
} satisfies TextTable;
