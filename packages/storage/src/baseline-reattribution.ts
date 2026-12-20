import type { DatabaseSync } from "node:sqlite";
import { parseInstant, type ChangedFileChange } from "@work-intelligence/core";
import {
  MAX_BASELINE_FINGERPRINT_PATHS,
  type BaselineFingerprint,
  type BaselineFingerprintPath,
} from "./baseline-fingerprint.js";
import { changedFileIdentity } from "./session-record-codecs.js";

type BaselineSlots = "index" | "worktree" | "both";

type ReattributedBaselinePath = {
  path: string;
  slots: BaselineSlots;
  status: ChangedFileChange["status"];
};

export type BaselineReattribution = {
  reattributed: Map<string, ReattributedBaselinePath>;
  vetoed: string[];
};

export type BaselineEvent = {
  type: "note";
  summary: string;
  details: Record<string, unknown>;
  occurredAt?: string;
};

export const BASELINE_FINGERPRINT_FIELD = "baselineFingerprint";
const BASELINE_OUTCOME_FIELD = "baselineChangedFiles";
const MAX_FINGERPRINT_STRING = 200;

function isBoundedString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_FINGERPRINT_STRING;
}

function parseFingerprintPaths(value: unknown): BaselineFingerprintPath[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_BASELINE_FINGERPRINT_PATHS) return undefined;
  const paths: BaselineFingerprintPath[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return undefined;
    const { path, index, worktree } = entry as Record<string, unknown>;
    if (typeof path !== "string" || path.length === 0 || path.length > 1_000) return undefined;
    if (!isBoundedString(index) || !isBoundedString(worktree)) return undefined;
    paths.push({ path, index, worktree });
  }
  return paths;
}

/** Context and stored values cross a process or database boundary, so both go through the same check. */
export function sanitizeBaselineFingerprint(
  value: unknown,
  allowedIdentities?: Set<string>,
): BaselineFingerprint | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { capturedAt: capturedText, worktree, paths } = value as Record<string, unknown>;
  // Compared with stored instants and stored as the note's occurred_at, so it is read like every stored time.
  const capturedAt = isBoundedString(capturedText) ? parseInstant(capturedText) : undefined;
  if (capturedAt === undefined || !isBoundedString(worktree)) return undefined;
  const parsed = parseFingerprintPaths(paths);
  if (!parsed) return undefined;
  const kept = allowedIdentities
    ? parsed.filter((entry) => allowedIdentities.has(changedFileIdentity(entry.path)))
    : parsed;
  return kept.length > 0 ? { capturedAt, worktree, paths: kept } : undefined;
}

export function readBaselineFingerprint(db: DatabaseSync, sessionId: string): BaselineFingerprint | undefined {
  const rows = db
    .prepare(
      `SELECT details_json FROM work_events
       WHERE session_id = ? AND json_valid(details_json) AND json_extract(details_json, '$.field') = ?
       ORDER BY occurred_at ASC LIMIT 1`,
    )
    .all(sessionId, BASELINE_FINGERPRINT_FIELD) as Array<{ details_json: string }>;
  const [row] = rows;
  if (!row) return undefined;
  try {
    return sanitizeBaselineFingerprint(JSON.parse(row.details_json));
  } catch {
    return undefined;
  }
}

export function deleteBaselineFingerprint(db: DatabaseSync, sessionId: string): void {
  db.prepare(
    `DELETE FROM work_events
     WHERE session_id = ? AND json_valid(details_json) AND json_extract(details_json, '$.field') = ?`,
  ).run(sessionId, BASELINE_FINGERPRINT_FIELD);
}

export function baselineFingerprintNote(fingerprint: BaselineFingerprint): BaselineEvent {
  return {
    type: "note",
    summary: `已記錄工作開始時的基準檔案狀態（${fingerprint.paths.length} 個路徑）；完成時移除。`,
    details: {
      field: BASELINE_FINGERPRINT_FIELD,
      source: "server_observed_git",
      capturedAt: fingerprint.capturedAt,
      worktree: fingerprint.worktree,
      paths: fingerprint.paths,
    },
    occurredAt: fingerprint.capturedAt,
  };
}

export function baselineOutcomeNote(reattribution: BaselineReattribution, excludedCount: number): BaselineEvent {
  const reattributed = [...reattribution.reattributed.values()];
  return {
    type: "note",
    summary: `基準檔案：${reattributed.length} 個因本次重新修改而保留，${excludedCount} 個排除${
      reattribution.vetoed.length > 0 ? `，${reattribution.vetoed.length} 個因同時段其他 Session 也列出而排除` : ""
    }。`,
    details: {
      field: BASELINE_OUTCOME_FIELD,
      source: "server_observed_git",
      reattributed: reattributed.map(({ path, slots }) => ({ path, slots })),
      excludedCount,
      ...(reattribution.vetoed.length > 0
        ? { vetoed: reattribution.vetoed.map((path) => ({ path, reason: "concurrent_session" })) }
        : {}),
    },
  };
}

function changedSlots(start: BaselineFingerprintPath, current: BaselineFingerprintPath): BaselineSlots | undefined {
  const index = start.index !== current.index;
  const worktree = start.worktree !== current.worktree;
  if (index && worktree) return "both";
  return index ? "index" : worktree ? "worktree" : undefined;
}

function changeStatus(start: BaselineFingerprintPath, current: BaselineFingerprintPath): ChangedFileChange["status"] {
  if (start.worktree === "absent" && current.worktree !== "absent") return "added";
  if (start.worktree !== "absent" && current.worktree === "absent") return "deleted";
  return "modified";
}

function concurrentSessionPaths(
  db: DatabaseSync,
  projectId: string,
  sessionId: string | undefined,
  windowStart: string,
  windowEnd: string,
  checkout: string | null,
): Set<string> {
  const rows = db
    .prepare(
      `SELECT changed_files_json FROM sessions
       WHERE project_id = ? AND id <> ? AND voided_at IS NULL
         AND completed_at >= ? AND COALESCE(started_at, completed_at) <= ?
         AND (checkout IS NULL OR ? IS NULL OR checkout = ?)`,
    )
    .all(projectId, sessionId ?? "", windowStart, windowEnd, checkout, checkout) as Array<{
    changed_files_json: string;
  }>;
  const paths = new Set<string>();
  for (const row of rows) {
    try {
      const files: unknown = JSON.parse(row.changed_files_json);
      if (Array.isArray(files)) {
        for (const file of files) if (typeof file === "string") paths.add(changedFileIdentity(file));
      }
    } catch {
      continue;
    }
  }
  return paths;
}

/** A baseline path is kept only with evidence of this session's own edit; every other path stays excluded. */
export function resolveBaselineReattribution(
  db: DatabaseSync,
  args: {
    projectId: string;
    sessionId: string | undefined;
    baselineIdentities: Set<string>;
    claimedIdentities: Set<string>;
    start: BaselineFingerprint | undefined;
    current: BaselineFingerprint | undefined;
    now: string;
    /** Where this session's own facts were observed; a session stored as made in another checkout did not edit these files. */
    checkout?: string | null;
  },
): BaselineReattribution {
  const reattributed = new Map<string, ReattributedBaselinePath>();
  const vetoed: string[] = [];
  const { start, current } = args;
  if (!start || !current || start.worktree !== current.worktree || args.claimedIdentities.size === 0) {
    return { reattributed, vetoed };
  }

  const startByIdentity = new Map(start.paths.map((entry) => [changedFileIdentity(entry.path), entry]));
  const candidates: Array<{
    identity: string;
    path: string;
    slots: BaselineSlots;
    start: BaselineFingerprintPath;
    current: BaselineFingerprintPath;
  }> = [];
  for (const entry of current.paths) {
    const identity = changedFileIdentity(entry.path);
    const startEntry = startByIdentity.get(identity);
    if (!startEntry || !args.baselineIdentities.has(identity) || !args.claimedIdentities.has(identity)) continue;
    const slots = changedSlots(startEntry, entry);
    if (slots) candidates.push({ identity, path: entry.path, slots, start: startEntry, current: entry });
  }
  if (candidates.length === 0) return { reattributed, vetoed };

  const concurrent = concurrentSessionPaths(
    db,
    args.projectId,
    args.sessionId,
    start.capturedAt,
    args.now,
    args.checkout ?? null,
  );
  for (const candidate of candidates) {
    if (concurrent.has(candidate.identity)) {
      vetoed.push(candidate.path);
      continue;
    }
    reattributed.set(candidate.identity, {
      path: candidate.path,
      slots: candidate.slots,
      status: changeStatus(candidate.start, candidate.current),
    });
  }
  return { reattributed, vetoed };
}
