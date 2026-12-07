import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

/*
 * Files the released 1.7.28 build wrote (tests/fixtures/time-hashes/generate.mjs): a schema-46 database whose stored
 * hashes 1.7 computed over times it stored with an offset (four Attention items hidden or snoozed, an open cleanup
 * request and an open Agent review), and that database's project export. Each path of B32's item 8 must keep them
 * current: the times are respelled, not changed.
 */
const FIXTURE = join(import.meta.dirname, "..", "fixtures", "time-hashes");

export interface TimeHashFacts {
  /** The instant 1.7.28 read the facts; the metadata item's snooze runs out a week later. */
  readonly readAt: string;
  readonly hiddenKinds: readonly string[];
  readonly cleanupRequestId: string;
  readonly reviewRequestId: string;
  /** The project folder on the machine that wrote the files, a POSIX temporary path. */
  readonly rootPath: string;
}

export const TIME_HASH_FACTS = JSON.parse(readFileSync(join(FIXTURE, "facts.json"), "utf8")) as TimeHashFacts;

/** A project folder that exists on this machine, for the project the files name (the recorded one is a POSIX path). */
function localRoot(directory: string): string {
  const root = join(directory, "orchard");
  mkdirSync(root, { recursive: true });
  return root;
}

/**
 * A fresh copy of the 1.7.28 database, in its own temporary folder, its project pointed at a folder there: a path the
 * project policy accepts on every platform (on Windows the recorded POSIX path is not one, and every read is skipped).
 * No stored hash covers the project's folder.
 */
export function copyOf17Database(): { directory: string; databasePath: string } {
  const directory = mkdtempSync(join(tmpdir(), "wi-time-hashes-"));
  const databasePath = join(directory, "work.sqlite");
  copyFileSync(join(FIXTURE, "schema-46.sqlite"), databasePath);
  const db = new DatabaseSync(databasePath);
  try {
    db.prepare("UPDATE projects SET root_path = ? WHERE root_path = ?").run(
      localRoot(directory),
      TIME_HASH_FACTS.rootPath,
    );
  } finally {
    db.close();
  }
  return { directory, databasePath };
}

/** The 1.7.28 project export, parsed afresh, its project folder replaced by one under `directory` (as above). */
export function export17(directory: string): unknown {
  const text = readFileSync(join(FIXTURE, "export.json"), "utf8");
  return JSON.parse(text.split(JSON.stringify(TIME_HASH_FACTS.rootPath)).join(JSON.stringify(localRoot(directory))));
}

/**
 * What the stored hashes decide, as the user saw it when 1.7.28 read the facts: a snooze it stored runs out on the
 * calendar. A caller that already uses fake timers gets its own clock back afterwards, not the real one; its fake timers
 * must fake `Date`, or the read would run at the real time.
 */
export function hashOutcomes(store: WorkIntelligenceStore) {
  const readAt = Date.parse(TIME_HASH_FACTS.readAt);
  const callerNow = vi.isFakeTimers() ? Date.now() : undefined;
  if (callerNow === undefined) vi.useFakeTimers({ now: readAt, toFake: ["Date"] });
  else vi.setSystemTime(readAt);
  try {
    if (Date.now() !== readAt) throw new Error("hashOutcomes needs the caller's fake timers to fake Date.");
    return readOutcomes(store);
  } finally {
    if (callerNow === undefined) vi.useRealTimers();
    else vi.setSystemTime(callerNow);
  }
}

function readOutcomes(store: WorkIntelligenceStore) {
  const attention = store.getAttention();
  const cleanup = store.getOutstandingCleanupContext({ requestId: TIME_HASH_FACTS.cleanupRequestId });
  const review = store.getAgentReviewContext({ requestId: TIME_HASH_FACTS.reviewRequestId });
  return {
    visibleKinds: "items" in attention ? attention.items.map((item) => item.kind).sort() : attention.outcome,
    cleanupStale: "items" in cleanup ? cleanup.items.map((item) => item.stale) : cleanup.outcome,
    reviewStates:
      "items" in review ? review.items.map((item) => `${item.itemKind}: ${item.state}`).sort() : review.outcome,
  };
}
