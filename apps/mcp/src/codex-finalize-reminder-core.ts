import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { resolve, sep } from "node:path";
import { readInstant } from "@work-intelligence/core/instant";
import { processLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import {
  compactedSessionReminder,
  findTrackedRoot,
  isFileInTrackedRoots,
  isFinalizedPayload,
  lacksChangeStatuses,
  missingStartedAtReason,
  readTrackedRoots,
  reminderWithStart,
} from "./finalize-reminder-core.js";
import { REMINDER_TEXT } from "./reminder-text.js";

export interface CodexHookInput {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: unknown;
  tool_response?: unknown;
  stop_hook_active?: boolean;
  source?: string;
}

export interface ReminderMarkers {
  dirty: string;
  reminded: string;
  segment: string;
  preDenied: string;
}

export interface CodexReminderDeps {
  isTrackedWorkspace: (cwd: string) => Promise<boolean>;
  hasTrackedFiles: (cwd: string, filePaths: readonly string[]) => Promise<boolean>;
  markerPaths: (sessionId: string) => ReminderMarkers;
  markerExists: (path: string) => boolean;
  createMarker: (path: string) => boolean;
  writeMarker: (path: string, content: string) => boolean;
  readMarker: (path: string) => string | undefined;
  removeMarker: (path: string) => void;
  now: () => Date;
}

function markerDirectory(): string {
  const user = createHash("sha256").update(userInfo().username).digest("hex").slice(0, 12);
  const directory = resolve(tmpdir(), `work-intelligence-codex-reminder-${user}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (info.isSymbolicLink() || (process.platform !== "win32" && info.uid !== process.getuid?.())) {
    throw new Error("Unsafe Work Intelligence reminder marker directory.");
  }
  return directory;
}

function markerPaths(sessionId: string): ReminderMarkers {
  const directory = markerDirectory();
  const key = createHash("sha256").update(sessionId).digest("hex");
  return {
    dirty: `${directory}${sep}${key}.dirty`,
    reminded: `${directory}${sep}${key}.reminded`,
    segment: `${directory}${sep}${key}.segment`,
    preDenied: `${directory}${sep}${key}.pre-denied`,
  };
}

/** Atomically create a private marker. A pre-existing or unsafe path fails open. */
function createMarker(path: string): boolean {
  let descriptor: number;
  try {
    descriptor = openSync(path, "wx", 0o600);
  } catch {
    return false;
  }
  closeSync(descriptor);
  return true;
}

function writeMarker(path: string, content: string): boolean {
  let descriptor: number;
  try {
    descriptor = openSync(path, "wx", 0o600);
  } catch {
    return false;
  }
  try {
    writeSync(descriptor, content);
  } finally {
    closeSync(descriptor);
  }
  return true;
}

function readMarker(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

function removeMarker(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Missing or unreadable markers should never stop the Agent.
  }
}

async function isTrackedWorkspace(cwd: string): Promise<boolean> {
  try {
    const real = realpathSync(cwd);
    return Boolean(findTrackedRoot(real, await readTrackedRoots(real)));
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isFinalizeToolCall(name: string, input: unknown): boolean {
  if (name.endsWith("work_finalize_session")) return true;
  return name.endsWith("work_write_idempotent") && isRecord(input) && input.operation === "work_finalize_session";
}

export function parseApplyPatchFilePaths(toolInput: unknown): string[] | null {
  if (!isRecord(toolInput) || typeof toolInput.command !== "string") {
    return null;
  }
  const lines = toolInput.command.split(/\r?\n/);
  const start = lines.indexOf("*** Begin Patch");
  const end = lines.lastIndexOf("*** End Patch");
  if (start < 0 || end <= start) {
    return null;
  }

  const paths: string[] = [];
  let activeOperation: "add" | "update" | "delete" | null = null;
  for (const line of lines.slice(start + 1, end)) {
    const fileHeader = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (fileHeader) {
      const operation = fileHeader[1];
      const path = fileHeader[2]?.trim();
      if (!operation || !path) {
        return null;
      }
      activeOperation = operation.toLowerCase() as "add" | "update" | "delete";
      paths.push(path);
      continue;
    }
    if (
      line.startsWith("*** Add File:") ||
      line.startsWith("*** Update File:") ||
      line.startsWith("*** Delete File:")
    ) {
      return null;
    }
    if (line.startsWith("*** Move to:")) {
      const path = line.slice("*** Move to:".length).trim();
      if (activeOperation !== "update" || !path) {
        return null;
      }
      paths.push(path);
    }
  }
  return paths.length ? paths : null;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function finalizedSuccessfully(response: unknown): boolean {
  const root = parseJson(response);
  if (!isRecord(root) || root.isError === true) {
    return false;
  }
  const structured = parseJson(root.structuredContent);
  if (isRecord(structured) && structured.outcome === "finalized") {
    return true;
  }
  const content = Array.isArray(root.content) ? root.content : [];
  return content.some((item) => isRecord(item) && item.type === "text" && isFinalizedPayload(item.text));
}

export async function trackPostToolUse(input: CodexHookInput, deps: CodexReminderDeps): Promise<void> {
  if (!input.session_id || !input.cwd || !input.tool_name || !(await deps.isTrackedWorkspace(input.cwd))) {
    return;
  }

  const markers = deps.markerPaths(input.session_id);
  if (input.tool_name === "apply_patch") {
    const response = parseJson(input.tool_response);
    if (isRecord(response) && response.isError === true) {
      return;
    }
    const paths = parseApplyPatchFilePaths(input.tool_input);
    if (!paths || !(await deps.hasTrackedFiles(input.cwd, paths))) {
      return;
    }
    if (!deps.markerExists(markers.dirty) && deps.createMarker(markers.dirty)) {
      deps.removeMarker(markers.reminded);
    }
    return;
  }

  if (isFinalizeToolCall(input.tool_name, input.tool_input) && finalizedSuccessfully(input.tool_response)) {
    deps.removeMarker(markers.dirty);
    deps.removeMarker(markers.reminded);
    deps.removeMarker(markers.segment);
    deps.removeMarker(markers.preDenied);
  }
}

/** The first prompt after the last save starts a segment. Codex's transcript format is not a stable hook interface, so the time is taken when UserPromptSubmit fires. */
export async function trackUserPrompt(input: CodexHookInput, deps: CodexReminderDeps): Promise<string | null> {
  if (!input.session_id || !input.cwd || !(await deps.isTrackedWorkspace(input.cwd))) {
    return null;
  }
  const markers = deps.markerPaths(input.session_id);
  if (deps.markerExists(markers.segment)) {
    return null;
  }
  // The first prompt starts the segment whatever the clock says; its time is stated only when the server stores it,
  // so a clock outside UTC years 0000–9999 leaves the segment without a start instead of taking a later prompt's.
  const clock = deps.now().toISOString();
  const startedAt = segmentStart(clock);
  return deps.writeMarker(markers.segment, clock) && startedAt ? segmentStartNotice(startedAt) : null;
}

function segmentStartNotice(startedAt: string): string {
  return REMINDER_TEXT.segmentStart[processLanguage()]({ startedAt });
}

export async function denialForFinalize(input: CodexHookInput, deps: CodexReminderDeps): Promise<string | null> {
  if (
    !input.session_id ||
    !input.cwd ||
    !input.tool_name ||
    !isFinalizeToolCall(input.tool_name, input.tool_input) ||
    !isRecord(input.tool_input)
  ) {
    return null;
  }
  const args = input.tool_name.endsWith("work_write_idempotent") ? input.tool_input.arguments : input.tool_input;
  if (isRecord(args) && (args.startedAt !== undefined || args.completedAt !== undefined)) {
    return null;
  }
  if (!(await deps.isTrackedWorkspace(input.cwd))) {
    return null;
  }
  const markers = deps.markerPaths(input.session_id);
  const startedAt = segmentStart(deps.readMarker(markers.segment));
  if (!startedAt || deps.markerExists(markers.preDenied) || !deps.createMarker(markers.preDenied)) {
    return null;
  }
  return missingStartedAtReason(startedAt, isRecord(args) && lacksChangeStatuses(args));
}

function segmentStart(value: string | undefined): string | undefined {
  const read = value === undefined ? undefined : readInstant(value);
  return read?.kind === "instant" ? read.value : undefined;
}

export async function reminderForStop(input: CodexHookInput, deps: CodexReminderDeps): Promise<string | null> {
  if (input.stop_hook_active || !input.session_id || !input.cwd || !(await deps.isTrackedWorkspace(input.cwd))) {
    return null;
  }

  const markers = deps.markerPaths(input.session_id);
  if (!deps.markerExists(markers.dirty) || deps.markerExists(markers.reminded)) {
    return null;
  }
  return deps.createMarker(markers.reminded) ? reminderWithStart(segmentStart(deps.readMarker(markers.segment))) : null;
}

export async function contextAfterCompaction(input: CodexHookInput, deps: CodexReminderDeps): Promise<string | null> {
  if (input.source !== "compact" || !input.session_id || !input.cwd || !(await deps.isTrackedWorkspace(input.cwd))) {
    return null;
  }
  const markers = deps.markerPaths(input.session_id);
  if (!deps.markerExists(markers.dirty)) {
    return null;
  }
  return compactedSessionReminder(segmentStart(deps.readMarker(markers.segment)));
}

const defaultDeps: CodexReminderDeps = {
  isTrackedWorkspace,
  hasTrackedFiles: async (cwd, filePaths) => {
    try {
      const roots = await readTrackedRoots(cwd);
      return filePaths.some((filePath) => isFileInTrackedRoots(filePath, cwd, roots, realpathSync));
    } catch {
      return false;
    }
  },
  markerPaths,
  markerExists: existsSync,
  createMarker,
  writeMarker,
  readMarker,
  removeMarker,
  now: () => new Date(),
};

export async function responseForCodexHook(raw: string, deps: CodexReminderDeps = defaultDeps): Promise<string | null> {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(value)) {
    return null;
  }

  const input = value as CodexHookInput;
  if (input.hook_event_name === "PostToolUse") {
    await trackPostToolUse(input, deps);
    return null;
  }
  if (input.hook_event_name === "UserPromptSubmit") {
    const additionalContext = await trackUserPrompt(input, deps);
    return additionalContext
      ? JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } })
      : null;
  }
  if (input.hook_event_name === "PreToolUse") {
    const permissionDecisionReason = await denialForFinalize(input, deps);
    return permissionDecisionReason
      ? JSON.stringify({
          hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason },
        })
      : null;
  }
  if (input.hook_event_name === "SessionStart") {
    const additionalContext = await contextAfterCompaction(input, deps);
    return additionalContext
      ? JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } })
      : null;
  }
  if (input.hook_event_name === "Stop") {
    const reason = await reminderForStop(input, deps);
    return reason ? JSON.stringify({ decision: "block", reason }) : null;
  }
  return null;
}

/** What `codex-finalize-reminder.ts` runs: the Codex hook, JSON on stdin, the response on stdout. */
export async function runCodexFinalizeReminderProcess(): Promise<void> {
  let raw = "";
  for await (const chunk of process.stdin) {
    raw += String(chunk);
  }

  try {
    const response = await responseForCodexHook(raw);
    if (response) {
      process.stdout.write(response);
    }
  } catch {
    // The reminder is best-effort: never stop Codex because the check failed.
  }
}
