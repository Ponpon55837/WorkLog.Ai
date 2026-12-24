import type { DisplayLanguage } from "../../../../plugins/work-intelligence/scripts/display-language.mjs";
import { RUNTIME_TEXT, type LocalizedText } from "./runtime-text.js";

export const RUNTIME_ERROR_CODES = [
  "RUNTIME_POINTER_MISSING",
  "RUNTIME_POINTER_INVALID",
  "RUNTIME_MANIFEST_INVALID",
  "RUNTIME_FILE_MISSING",
  "RUNTIME_FILE_UNEXPECTED",
  "RUNTIME_FILE_TAMPERED",
  "RUNTIME_SYMLINK_REJECTED",
  "RUNTIME_ACTION_NOT_ALLOWED",
  "RUNTIME_KIND_NOT_ALLOWED",
  "RUNTIME_UNSAFE_PERMISSIONS",
  "RUNTIME_ACL_UNREADABLE",
  "RUNTIME_ALREADY_INSTALLED",
  "RUNTIME_BUNDLE_INVALID",
  "RUNTIME_INSTALL_FAILED",
  "RUNTIME_IN_USE",
] as const;

export type RuntimeErrorCode = (typeof RUNTIME_ERROR_CODES)[number];

export const REINSTALLABLE_CODES: ReadonlySet<string> = new Set<RuntimeErrorCode>([
  "RUNTIME_FILE_TAMPERED",
  "RUNTIME_MANIFEST_INVALID",
  "RUNTIME_FILE_MISSING",
  "RUNTIME_FILE_UNEXPECTED",
  "RUNTIME_SYMLINK_REJECTED",
]);

export interface RuntimeErrorDetail {
  readonly file?: string;
  readonly expected?: string;
  readonly actual?: string;
}

/** Plain strings are values that no language changes: paths, ids, system error text. */
export interface RuntimeErrorInput {
  readonly file?: string;
  readonly expected?: string | LocalizedText;
  readonly actual?: string | LocalizedText;
}

/** What logs and `message` carry; a screen or a terminal asks `textIn` for its own language. */
const RECORD_LANGUAGE = "zh-TW";

export class RuntimeError extends Error {
  readonly code: RuntimeErrorCode;
  readonly detail: RuntimeErrorDetail;
  readonly textIn: LocalizedText;

  constructor(
    code: RuntimeErrorCode,
    summary: string | LocalizedText,
    detail: RuntimeErrorInput = {},
    options?: { cause?: unknown },
  ) {
    const textIn: LocalizedText = (language) => formatMessage(code, summary, detail, language);
    super(textIn(RECORD_LANGUAGE), options);
    this.name = "RuntimeError";
    this.code = code;
    this.detail = detailIn(detail, RECORD_LANGUAGE);
    this.textIn = textIn;
  }
}

function resolve(value: string | LocalizedText, language: DisplayLanguage): string {
  return typeof value === "string" ? value : value(language);
}

function detailIn(detail: RuntimeErrorInput, language: DisplayLanguage): RuntimeErrorDetail {
  return {
    ...(detail.file === undefined ? {} : { file: detail.file }),
    ...(detail.expected === undefined ? {} : { expected: resolve(detail.expected, language) }),
    ...(detail.actual === undefined ? {} : { actual: resolve(detail.actual, language) }),
  };
}

function formatMessage(
  code: RuntimeErrorCode,
  summary: string | LocalizedText,
  input: RuntimeErrorInput,
  language: DisplayLanguage,
): string {
  const detail = detailIn(input, language);
  const parts = [`${code}: ${resolve(summary, language)}`];
  if (detail.file !== undefined) parts.push(RUNTIME_TEXT.errorFile[language](detail.file));
  if (detail.expected !== undefined) parts.push(RUNTIME_TEXT.errorExpected[language](detail.expected));
  if (detail.actual !== undefined) parts.push(RUNTIME_TEXT.errorActual[language](detail.actual));
  parts.push(RUNTIME_TEXT.repairHint[language]());
  return parts.join(RUNTIME_TEXT.errorSeparator[language]());
}

export function errorText(error: unknown, language: DisplayLanguage): string {
  if (error instanceof RuntimeError) return error.textIn(language);
  return error instanceof Error ? error.message : String(error);
}

export function runtimeErrorCode(error: unknown): RuntimeErrorCode | undefined {
  return error instanceof RuntimeError ? error.code : undefined;
}
