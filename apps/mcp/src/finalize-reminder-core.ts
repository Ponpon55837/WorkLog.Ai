import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readInstant } from "@work-intelligence/core/instant";
import { truncateText, sliceWholeCharacters } from "@work-intelligence/shared";
import { openAttached } from "@work-intelligence/storage/database-open";
import { processLanguage, type DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { databasePathFor } from "./database-location.js";
import { readRegularTextFile } from "./regular-file-read.js";
import { REMINDER_TEXT } from "./reminder-text.js";

export interface StopHookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  stop_hook_active?: boolean;
  hook_event_name?: string;
  source?: string;
  tool_name?: string;
  tool_input?: unknown;
}

export interface UnsavedWork {
  lastFinalize: number;
  segmentStartedAt?: string;
  files: string[];
}

export interface TranscriptSummary {
  lastEdit: number;
  lastFinalize: number;
  segmentStartedAt?: string;
  editedFiles: string[];
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const MAX_LISTED_FILES = 30;
const MAX_PATH_LENGTH = 200;
/** Claude Code cuts PreCompact stdout at 10,000 characters; stay well below it. */
const MAX_COMPACTION_TEXT = 8_000;
// C0/C1 controls and bidirectional overrides: a file name must not reshape the text around it.
// eslint-disable-next-line no-control-regex
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** @internal test-only */
export const REMINDER = REMINDER_TEXT.reminder["zh-TW"]();

function startHint(language: DisplayLanguage, startedAt: string | undefined): string {
  return startedAt ? REMINDER_TEXT.startHint[language]({ startedAt }) : "";
}

export function missingStartedAtReason(segmentStartedAt: string, missingChangeStatuses = false): string {
  const language = processLanguage();
  const base = REMINDER_TEXT.missingStartedAt[language]({ startedAt: segmentStartedAt });
  return missingChangeStatuses ? `${base}${REMINDER_TEXT.changeStatusHint[language]()}` : base;
}

export function lacksChangeStatuses(args: Record<string, unknown>): boolean {
  const files = args.changedFiles;
  const changes = args.changedFileChanges;
  return Array.isArray(files) && files.length > 0 && (!Array.isArray(changes) || changes.length === 0);
}

export function reminderWithStart(segmentStartedAt: string | undefined): string {
  const language = processLanguage();
  return `${REMINDER_TEXT.reminder[language]()}${startHint(language, segmentStartedAt)}`;
}

/** Tool results are also `user` entries, as is the summary Claude Code writes after a compact boundary. */
function isHumanMessage(entry: {
  type?: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  message?: { content?: unknown };
}): boolean {
  if (entry.type !== "user" || entry.isMeta || entry.isCompactSummary) {
    return false;
  }
  const content = entry.message?.content;
  if (typeof content === "string") {
    return content.trim().length > 0;
  }
  return (
    Array.isArray(content) &&
    content.some((item) => (item as { type?: string }).type === "text") &&
    !content.some((item) => (item as { type?: string }).type === "tool_result")
  );
}

interface TranscriptPathScope {
  cwd: string;
  roots: readonly string[];
  realpath: (path: string) => string;
  platform?: NodeJS.Platform;
}

function editedPath(name: string, input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }
  const key = name === "NotebookEdit" ? "notebook_path" : "file_path";
  const path = (input as Record<string, unknown>)[key];
  return typeof path === "string" && path.trim() ? path : null;
}

function relativeDisplayPath(location: { root: string; target: string }): string | null {
  const base = location.root.replace(/[\\/]+$/, "");
  const relative = location.target
    .slice(base.length + 1)
    .replaceAll("\\", "/")
    .replace(UNSAFE_TEXT, "");
  if (!relative || relative.split("/").some((part) => part === "" || part === "." || part === "..")) {
    return null;
  }
  return relative.length > MAX_PATH_LENGTH
    ? `…${sliceWholeCharacters(relative, relative.length - (MAX_PATH_LENGTH - 1))}`
    : relative;
}

function trackedLocation(
  filePath: string,
  cwd: string,
  roots: readonly string[],
  realpath: (path: string) => string,
  platform: NodeJS.Platform = process.platform,
): { root: string; target: string } | null {
  if (!filePath.trim()) {
    return null;
  }

  let target = resolve(cwd, filePath);
  let current = target;
  const missingParts: string[] = [];
  while (true) {
    try {
      target = resolve(realpath(current), ...missingParts);
      break;
    } catch {
      const parent = dirname(current);
      if (parent === current) {
        target = resolve(cwd, filePath);
        break;
      }
      missingParts.unshift(basename(current));
      current = parent;
    }
  }
  const root = findTrackedRoot(target, roots, platform);
  return root ? { root, target } : null;
}

export function isFileInTrackedRoots(
  filePath: string,
  cwd: string,
  roots: readonly string[],
  realpath: (path: string) => string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return trackedLocation(filePath, cwd, roots, realpath, platform) !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFinalizeToolCall(name: string, input: unknown): boolean {
  if (name.endsWith("work_finalize_session")) return true;
  return name.endsWith("work_write_idempotent") && isRecord(input) && input.operation === "work_finalize_session";
}

function finalizeArguments(name: string, input: unknown): Record<string, unknown> {
  if (!isRecord(input)) return {};
  if (name.endsWith("work_write_idempotent")) {
    return isRecord(input.arguments) ? input.arguments : {};
  }
  return input;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

export function isFinalizedPayload(payload: unknown): boolean {
  const value = parseJson(payload);
  // A receipt may leave the id out (idOmitted: over 64 characters); the outcome alone says the Session was written.
  return isRecord(value) && value.outcome === "finalized";
}

function finalizeResultSucceeded(result: { content?: unknown; is_error?: unknown }): boolean {
  if (result.is_error === true) {
    return false;
  }
  if (typeof result.content === "string") {
    return isFinalizedPayload(result.content);
  }
  return (Array.isArray(result.content) ? result.content : []).some(
    (item) => isRecord(item) && item.type === "text" && isFinalizedPayload(item.text),
  );
}

export function summarizeTranscript(text: string, scope?: TranscriptPathScope): TranscriptSummary {
  let lastEdit = -1;
  let lastFinalize = -1;
  let segmentStartedAt: string | undefined;
  let segmentStartRead = false;
  let index = 0;
  const editedFiles = new Map<string, number>();
  const closeSegment = (finalizeIndex: number) => {
    lastFinalize = finalizeIndex;
    segmentStartedAt = undefined;
    segmentStartRead = false;
    for (const [file, editIndex] of editedFiles) {
      if (editIndex < finalizeIndex) editedFiles.delete(file);
    }
  };
  // An edit counts at its tool_use index, but only once its result is not an error (a failed edit changed nothing);
  // one whose result is missing at the end of the transcript still counts.
  const countEdit = (editIndex: number, display: string | null) => {
    lastEdit = Math.max(lastEdit, editIndex);
    if (display && editIndex > lastFinalize) editedFiles.set(display, editIndex);
  };
  const pendingEdits = new Map<string, { index: number; display: string | null }>();
  const pendingFinalize = new Map<string, number>();
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    let entry: { type?: string; isMeta?: boolean; timestamp?: unknown; message?: { content?: unknown } };
    try {
      entry = JSON.parse(line) as typeof entry;
    } catch {
      continue;
    }
    // The segment's first human message is its start. Its time is stated only when the server stores it as written;
    // otherwise the segment states no start (a later message would state a start that is too late).
    if (!segmentStartRead && isHumanMessage(entry)) {
      segmentStartRead = true;
      const read = typeof entry.timestamp === "string" ? readInstant(entry.timestamp) : undefined;
      segmentStartedAt = read?.kind === "instant" ? read.value : undefined;
    }
    if (entry.type === "user" && Array.isArray(entry.message?.content)) {
      for (const item of entry.message.content as unknown[]) {
        const result = item as { type?: string; tool_use_id?: unknown; content?: unknown; is_error?: unknown };
        if (result.type !== "tool_result" || typeof result.tool_use_id !== "string") {
          continue;
        }
        const pendingEdit = pendingEdits.get(result.tool_use_id);
        if (pendingEdit) {
          pendingEdits.delete(result.tool_use_id);
          if (result.is_error !== true) countEdit(pendingEdit.index, pendingEdit.display);
          continue;
        }
        const finalizeIndex = pendingFinalize.get(result.tool_use_id);
        if (finalizeIndex === undefined) {
          continue;
        }
        pendingFinalize.delete(result.tool_use_id);
        if (finalizeResultSucceeded(result)) {
          closeSegment(finalizeIndex);
        }
      }
    }
    const content = entry.type === "assistant" ? entry.message?.content : undefined;
    for (const item of Array.isArray(content) ? content : []) {
      const tool = item as { type?: string; id?: unknown; name?: string; input?: unknown };
      const name = tool.type === "tool_use" ? tool.name : "";
      index += 1;
      if (name && EDIT_TOOLS.has(name)) {
        let display: string | null = null;
        if (scope) {
          const path = editedPath(name, tool.input);
          const location = path && trackedLocation(path, scope.cwd, scope.roots, scope.realpath, scope.platform);
          if (!location) {
            continue;
          }
          display = relativeDisplayPath(location);
        }
        if (typeof tool.id === "string") {
          pendingEdits.set(tool.id, { index, display });
        } else {
          countEdit(index, display);
        }
      } else if (name && isFinalizeToolCall(name, tool.input)) {
        if (typeof tool.id === "string") {
          pendingFinalize.set(tool.id, index);
        } else {
          // Without an id the result cannot be matched; keep the older behavior of trusting the call.
          closeSegment(index);
        }
      }
    }
  }
  for (const { index: editIndex, display } of pendingEdits.values()) {
    countEdit(editIndex, display);
  }
  return {
    lastEdit,
    lastFinalize,
    ...(segmentStartedAt ? { segmentStartedAt } : {}),
    editedFiles: [...editedFiles.keys()],
  };
}

/** Compares whole path segments, case-insensitive on Windows. */
export function findTrackedRoot(
  cwd: string,
  roots: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string | null {
  const fold = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
  const target = fold(cwd);
  let best: { root: string; length: number } | null = null;
  for (const root of roots) {
    const base = fold(root.replace(/[\\/]+$/, ""));
    const matches = target === base || target.startsWith(`${base}/`) || target.startsWith(`${base}\\`);
    if (matches && (!best || base.length > best.length)) best = { root, length: base.length };
  }
  return best ? best.root : null;
}

export interface ReminderDeps {
  readTranscript: (path: string) => string;
  /** The registered roots of tracked projects, and the checkout `cwd` is in when a followed project takes it. */
  trackedRoots: (cwd?: string) => Promise<string[]>;
  realpath: (path: string) => string;
  markOnce: (key: string) => boolean;
}

/** Null whenever the check itself fails: the hook stays silent when it cannot tell. */
export async function unsavedWorkFor(
  input: StopHookInput,
  deps: Omit<ReminderDeps, "markOnce">,
): Promise<UnsavedWork | null> {
  if (!input.cwd || !input.transcript_path || !input.session_id) {
    return null;
  }
  try {
    const cwd = deps.realpath(input.cwd);
    const roots = await deps.trackedRoots(cwd);
    if (!findTrackedRoot(cwd, roots)) {
      return null;
    }
    const { lastEdit, lastFinalize, segmentStartedAt, editedFiles } = summarizeTranscript(
      deps.readTranscript(input.transcript_path),
      { cwd, roots, realpath: deps.realpath },
    );
    if (lastEdit < 0 || lastEdit < lastFinalize) {
      return null;
    }
    return { lastFinalize, files: editedFiles, ...(segmentStartedAt ? { segmentStartedAt } : {}) };
  } catch {
    return null;
  }
}

export async function reminderFor(input: StopHookInput, deps: ReminderDeps): Promise<string | null> {
  if (input.stop_hook_active) {
    return null;
  }
  const work = await unsavedWorkFor(input, deps);
  if (!work) {
    return null;
  }
  return deps.markOnce(`${input.session_id}:${work.lastFinalize}`) ? reminderWithStart(work.segmentStartedAt) : null;
}

export async function preToolUseDenial(input: StopHookInput, deps: ReminderDeps): Promise<string | null> {
  const name = input.tool_name;
  if (
    !name ||
    !input.cwd ||
    !input.transcript_path ||
    !input.session_id ||
    !isFinalizeToolCall(name, input.tool_input)
  ) {
    return null;
  }
  const args = finalizeArguments(name, input.tool_input);
  if (args.startedAt !== undefined || args.completedAt !== undefined) {
    return null;
  }
  try {
    const cwd = deps.realpath(input.cwd);
    if (!findTrackedRoot(cwd, await deps.trackedRoots(cwd))) {
      return null;
    }
    const { lastFinalize, segmentStartedAt } = summarizeTranscript(deps.readTranscript(input.transcript_path));
    if (!segmentStartedAt || !deps.markOnce(`pre:${input.session_id}:${lastFinalize}`)) {
      return null;
    }
    return missingStartedAtReason(segmentStartedAt, lacksChangeStatuses(args));
  } catch {
    return null;
  }
}

function fileList(language: DisplayLanguage, files: readonly string[]): string {
  return REMINDER_TEXT.fileList[language]({ listed: files.slice(0, MAX_LISTED_FILES), total: files.length });
}

function boundedText(text: string): string {
  return truncateText(text, MAX_COMPACTION_TEXT);
}

export function compactionSummaryInstructions(work: UnsavedWork): string {
  const language = processLanguage();
  const parts = [REMINDER_TEXT.compactionUnsaved[language]()];
  if (work.segmentStartedAt) {
    parts.push(REMINDER_TEXT.compactionStartedAt[language]({ startedAt: work.segmentStartedAt }));
  }
  if (work.files.length) {
    parts.push(REMINDER_TEXT.compactionFiles[language]({ files: fileList(language, work.files) }));
  }
  return boundedText(REMINDER_TEXT.compactionSummary[language]({ parts }));
}

export function compactedSessionReminder(segmentStartedAt: string | undefined, files: readonly string[] = []): string {
  const language = processLanguage();
  const changed = files.length ? REMINDER_TEXT.changedSinceSave[language]({ files: fileList(language, files) }) : "";
  return boundedText(REMINDER_TEXT.compacted[language]({ startHint: startHint(language, segmentStartedAt), changed }));
}

export async function responseForClaudeHook(raw: string, deps: ReminderDeps): Promise<string | null> {
  let input: StopHookInput;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!isRecord(value)) return null;
    input = value as StopHookInput;
  } catch {
    return null;
  }
  if (input.hook_event_name === "PreToolUse") {
    const permissionDecisionReason = await preToolUseDenial(input, deps);
    return permissionDecisionReason
      ? JSON.stringify({
          hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason },
        })
      : null;
  }
  if (input.hook_event_name === "PreCompact") {
    // Plain stdout becomes summary instructions. Never block: that would skip or fail the compaction.
    const work = await unsavedWorkFor(input, deps);
    return work ? compactionSummaryInstructions(work) : null;
  }
  if (input.hook_event_name === "SessionStart") {
    if (input.source !== "compact") return null;
    const work = await unsavedWorkFor(input, deps);
    if (!work) return null;
    const additionalContext = compactedSessionReminder(work.segmentStartedAt, work.files);
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } });
  }
  if (input.hook_event_name !== undefined && input.hook_event_name !== "Stop") {
    return null;
  }
  const reason = await reminderFor(input, deps);
  // Newer Claude Code reads hookSpecificOutput; older versions read the top-level fields.
  return reason
    ? JSON.stringify({
        decision: "block",
        reason,
        hookSpecificOutput: { hookEventName: "Stop", decision: "block", reason },
      })
    : null;
}

export function databasePath(): string {
  return databasePathFor(resolve(dirname(fileURLToPath(import.meta.url)), "../../.."));
}

function readDatabase<T>(path: string, read: (db: ReturnType<typeof openAttached>) => T): T {
  const db = openAttached(path, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

export async function readTrackedRoots(cwd?: string): Promise<string[]> {
  const path = databasePath();
  if (!existsSync(path)) {
    return [];
  }
  const roots = readDatabase(path, (db) =>
    (
      db.prepare("SELECT root_path FROM projects WHERE status = 'tracked'").all() as Array<{
        root_path: string;
      }>
    ).map((row) => row.root_path),
  );
  // A worktree is under no registered root: whether it records into a project is the policy gate's answer. The gate is
  // loaded only then, and no connection stays open while it loads.
  if (cwd === undefined || findTrackedRoot(cwd, roots)) return roots;
  const { followedCheckout } = await import("@work-intelligence/storage/followed-checkout");
  const followed = readDatabase(path, (db) => followedCheckout(db, cwd));
  return followed === undefined ? roots : [...roots, followed];
}

// A long session writes tens of megabytes at most; a larger file (or a pipe) is not read, and the reminder stays silent.
const MAX_TRANSCRIPT_BYTES = 256 * 1024 * 1024;

const defaultDeps: ReminderDeps = {
  readTranscript: (path) => readRegularTextFile(path, MAX_TRANSCRIPT_BYTES),
  realpath: (path) => realpathSync(path),
  trackedRoots: readTrackedRoots,
  markOnce: (key) => {
    // One directory per user: /tmp is shared on Linux, and another user must not own our markers.
    const user = createHash("sha256").update(userInfo().username).digest("hex").slice(0, 12);
    const directory = resolve(tmpdir(), `work-intelligence-finalize-reminder-${user}`);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (
      process.platform !== "win32" &&
      (lstatSync(directory).isSymbolicLink() || lstatSync(directory).uid !== process.getuid?.())
    ) {
      return false;
    }
    // Hash the key so a session id never becomes part of a path.
    const marker = `${directory}${sep}${createHash("sha256").update(key).digest("hex")}`;
    if (existsSync(marker)) {
      return false;
    }
    writeFileSync(marker, "", { mode: 0o600 });
    return true;
  },
};

/** What `finalize-reminder.ts` runs: the Claude hook, JSON on stdin, the response on stdout. */
export async function runFinalizeReminderProcess(): Promise<void> {
  let raw = "";
  for await (const chunk of process.stdin) {
    raw += String(chunk);
  }
  let response: string | null = null;
  try {
    response = await responseForClaudeHook(raw, defaultDeps);
  } catch {
    // A reminder is best-effort: never block the Agent or a compaction because the check itself failed.
  }
  if (response) {
    process.stdout.write(response);
  }
}
