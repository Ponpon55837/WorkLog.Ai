import { readFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { copySample, type SampleCopy } from "./sample-copy.js";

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

/**
 * A fresh copy of the 1.7.28 database with its project on this machine (`copySample`). No stored hash covers the
 * project's folder.
 */
export function copyOf17Database(): SampleCopy {
  return copySample(join(FIXTURE, "schema-46.sqlite"));
}

/** The 1.7.28 project export, parsed afresh, its project folder replaced by the one `copy` names. */
export function export17(copy: SampleCopy): unknown {
  const text = readFileSync(join(FIXTURE, "export.json"), "utf8");
  const root = copy.roots.get(TIME_HASH_FACTS.rootPath);
  if (!root) throw new Error("The copy does not hold the project the export names.");
  return JSON.parse(text.split(JSON.stringify(TIME_HASH_FACTS.rootPath)).join(JSON.stringify(root)));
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
