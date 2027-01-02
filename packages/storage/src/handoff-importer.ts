import { readdirSync } from "node:fs";
import { basename, relative } from "node:path";
import {
  readInstant,
  type HandoffImportChangedFilesStatus,
  type HandoffImportDecision,
  type HandoffImportReason,
  type VerificationSummary,
} from "@work-intelligence/core";
import { createProjectPathResolver, safeProjectPath } from "@work-intelligence/project-policy";
import { MAX_HANDOFF_CONTENT_LENGTH, parseHandoffContent } from "./handoff-parser.js";
import { RefusalError } from "./refusal-error.js";
import { readRegularFileUtf8 } from "./regular-file-read.js";
import { redactText } from "./secret-redaction.js";
import { sliceWholeCharacters } from "@work-intelligence/shared";

export const DEFAULT_HANDOFF_DIRECTORY = ".openspec/handoffs";
// Private blocks are removed before the content cut, so the whole file is read; reading only its head could end
// inside a private block and keep the unclosed tag's text, so a larger file is not read at all.
export const MAX_HANDOFF_FILE_BYTES = 4 * 1024 * 1024;

export interface HandoffImportCandidate {
  sourcePath: string;
  title: string;
  summary: string;
  content: string;
  completedAt?: string;
  recordedDate?: string;
  decision: HandoffImportDecision;
  reason?: HandoffImportReason;
  detail?: string;
  verification?: VerificationSummary;
  changedFiles: string[];
  changedFilesStatus: HandoffImportChangedFilesStatus;
}

export interface HandoffDiscoveryResult {
  handoffDirectory: string;
  directoryFound: boolean;
  truncated: boolean;
  candidates: HandoffImportCandidate[];
}

export interface HandoffDiscoveryOptions {
  handoffDirectory?: string;
  excludePaths?: string[];
  maxFiles?: number;
  /** The registered project root, whose folder name a path in a handoff may begin with; the folder read by default. */
  registeredRoot?: string;
}

function normalizeRelativePath(projectRoot: string, value: string, label: string): string {
  const absolutePath = safeProjectPath(projectRoot, value);
  if (!absolutePath) {
    throw new RefusalError("invalid_input", `${label} must remain inside the tracked project root: ${value}`);
  }
  const normalized = relative(projectRoot, absolutePath).replaceAll("\\", "/");
  if (!normalized || normalized === ".") {
    throw new RefusalError("invalid_input", `${label} must identify a path inside the tracked project root: ${value}`);
  }
  return normalized;
}

function normalizeSelectionPath(projectRoot: string, value: string): string {
  return normalizeRelativePath(projectRoot, value.trim(), "Handoff path");
}

function isExcluded(sourcePath: string, excludePaths: string[]): boolean {
  return excludePaths.some((excludePath) => {
    const left = sourcePath.toLowerCase();
    const right = excludePath.toLowerCase().replace(/\/$/, "");
    return left === right || left.startsWith(`${right}/`);
  });
}

function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}

function isNotFolder(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOTDIR");
}

/**
 * The imported Session's time: noon UTC of the recorded date, or else the file's modified time, read through
 * `readInstant` like every stored time. A date that is not on the calendar, or a modified time outside UTC years
 * 0000–9999, skips the file with a reason that quotes it, so nothing writes a time the triggers would refuse.
 * @internal exported for tests
 */
export function handoffCompletedAt(
  modifiedAt: Date,
  recordedDate?: string,
): { completedAt: string } | { reason: "invalid_date"; detail: string } {
  const text = recordedDate ? `${recordedDate}T12:00:00.000Z` : modifiedAt.toISOString();
  const read = readInstant(text);
  if (read.kind === "instant") return { completedAt: read.value };
  return {
    reason: "invalid_date",
    detail: recordedDate
      ? `The recorded date ${JSON.stringify(recordedDate)} is not a calendar date; the handoff was not imported.`
      : `The file's modified time ${text} is outside UTC years 0000–9999; the handoff was not imported.`,
  };
}

function skippedCandidate(
  sourcePath: string,
  decision: HandoffImportDecision,
  reason: HandoffImportReason,
  detail: string,
): HandoffImportCandidate {
  return {
    sourcePath,
    title: basename(sourcePath).replace(/\.md$/i, ""),
    summary: "",
    content: "",
    decision,
    reason,
    detail,
    changedFiles: [],
    changedFilesStatus: "not_read",
  };
}

const MASKED_WHOLE_DETAIL =
  "The content is too long and repeats what looks like credentials, so all of it was masked; the handoff was not imported.";

// The file-system message names the absolute path, so the preview answers with fixed text and the relative path.
function unreadableCandidate(sourcePath: string): HandoffImportCandidate {
  return skippedCandidate(sourcePath, "error", "unreadable", "The handoff file could not be read.");
}

function notRegularFileCandidate(sourcePath: string): HandoffImportCandidate {
  return skippedCandidate(
    sourcePath,
    "excluded",
    "not_regular_file",
    "Not a regular file (for example a named pipe); source content was not read.",
  );
}

function excludedCandidate(sourcePath: string): HandoffImportCandidate {
  return skippedCandidate(
    sourcePath,
    "excluded",
    "excluded_by_user",
    "Excluded by the user; source content was not read.",
  );
}

function parseCandidate(registeredRoot: string, filePath: string, sourcePath: string): HandoffImportCandidate {
  try {
    // Remove private blocks before the length cut (and before parsing the title and summary, which are cut again)
    // so a block straddling a cut cannot lose its closing tag.
    const file = readRegularFileUtf8(filePath, MAX_HANDOFF_FILE_BYTES);
    if (file.kind === "skipped") {
      return file.reason === "too_large"
        ? { ...unreadableCandidate(sourcePath), detail: "The handoff file is too large to read." }
        : notRegularFileCandidate(sourcePath);
    }
    const masked = redactText(file.text);
    // Nothing of the file is left to read a status from, so the reason is this and not a missing one.
    if (masked.maskedWhole) return skippedCandidate(sourcePath, "excluded", "unreadable", MASKED_WHOLE_DETAIL);
    const content = sliceWholeCharacters(masked.value, 0, MAX_HANDOFF_CONTENT_LENGTH);
    const parsed = parseHandoffContent(content, registeredRoot, sourcePath);
    const time = handoffCompletedAt(file.modifiedAt, parsed.recordedDate);
    const dated = "completedAt" in time;
    return {
      sourcePath,
      title: parsed.title,
      summary: parsed.summary,
      content,
      ...(dated ? { completedAt: time.completedAt } : {}),
      recordedDate: parsed.recordedDate,
      ...(dated || parsed.classification.decision !== "eligible"
        ? {
            decision: parsed.classification.decision,
            reason: parsed.classification.reason,
            detail: parsed.classification.detail,
          }
        : { decision: "excluded" as const, reason: time.reason, detail: time.detail }),
      verification: parsed.verification,
      changedFiles: parsed.changedFiles,
      changedFilesStatus: parsed.changedFiles.length > 0 ? "detected" : "not_found",
    };
  } catch {
    return unreadableCandidate(sourcePath);
  }
}

/** @internal test-only */
export function discoverHandoffCandidates(
  projectRoot: string,
  options: HandoffDiscoveryOptions = {},
): HandoffDiscoveryResult {
  const pathResolver = createProjectPathResolver(projectRoot);
  const askedDirectory = options.handoffDirectory?.trim() || DEFAULT_HANDOFF_DIRECTORY;
  if (askedDirectory.includes("\0")) {
    throw new RefusalError("invalid_input", "Handoff directory must not contain U+0000.");
  }
  const handoffDirectory = normalizeRelativePath(projectRoot, askedDirectory, "Handoff directory");
  const absoluteDirectory = pathResolver.safeExistingPath(handoffDirectory) ?? pathResolver.safePath(handoffDirectory);
  if (!absoluteDirectory) {
    throw new RefusalError("invalid_input", "Handoff directory must remain inside the tracked project root.");
  }

  const excludePaths = (options.excludePaths ?? []).map((value) => normalizeSelectionPath(projectRoot, value));
  const maxFiles = Math.min(Math.max(options.maxFiles ?? 100, 1), 500);
  const candidates: HandoffImportCandidate[] = [];
  let truncated = false;

  const walk = (directoryPath: string, directoryRelativePath: string): void => {
    let entries;
    try {
      entries = readdirSync(directoryPath, { withFileTypes: true }).sort((left, right) =>
        left.name.localeCompare(right.name),
      );
    } catch (error) {
      if (directoryPath === absoluteDirectory && isNotFound(error)) {
        return;
      }
      if (directoryPath === absoluteDirectory && isNotFolder(error)) {
        throw new RefusalError("invalid_input", `Handoff directory must be a folder: ${handoffDirectory}`);
      }
      throw error;
    }

    for (const entry of entries) {
      if (candidates.length >= maxFiles) {
        truncated = true;
        return;
      }
      if (entry.isSymbolicLink()) {
        continue;
      }
      const sourcePath = `${directoryRelativePath}/${entry.name}`.replaceAll("\\", "/");
      if (entry.isDirectory()) {
        if (!isExcluded(sourcePath, excludePaths)) {
          walk(`${directoryPath}/${entry.name}`, sourcePath);
        }
        if (truncated) {
          return;
        }
        continue;
      }
      if (!entry.name.toLowerCase().endsWith(".md")) {
        continue;
      }
      if (isExcluded(sourcePath, excludePaths)) {
        candidates.push(excludedCandidate(sourcePath));
        continue;
      }
      // A named pipe, socket or device would block or never end when read. An entry whose type the file system did
      // not report is checked again on its open descriptor before any read.
      if (entry.isFIFO() || entry.isSocket() || entry.isCharacterDevice() || entry.isBlockDevice()) {
        candidates.push(notRegularFileCandidate(sourcePath));
        continue;
      }
      const filePath = pathResolver.safeExistingPath(sourcePath);
      if (!filePath) {
        candidates.push({
          ...excludedCandidate(sourcePath),
          decision: "error",
          reason: "invalid_path",
          detail: "The discovered handoff path is outside the tracked project root.",
        });
        continue;
      }
      candidates.push(parseCandidate(options.registeredRoot ?? projectRoot, filePath, sourcePath));
    }
  };

  walk(absoluteDirectory, handoffDirectory);
  candidates.sort((left, right) => left.sourcePath.localeCompare(right.sourcePath));
  return {
    handoffDirectory,
    directoryFound:
      candidates.length > 0 ||
      (() => {
        try {
          readdirSync(absoluteDirectory);
          return true;
        } catch {
          return false;
        }
      })(),
    truncated,
    candidates,
  };
}

export class HandoffImportService {
  public discover(projectRoot: string, options: HandoffDiscoveryOptions = {}): HandoffDiscoveryResult {
    return discoverHandoffCandidates(projectRoot, options);
  }
}
