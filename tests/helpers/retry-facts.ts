import { copyFileSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { vi } from "vitest";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { DERIVED_TABLES } from "../../packages/storage/src/projector/derived-tables.js";
import { buildProjections } from "./build-projections.js";
import { fingerprintConnection, type DatabaseFingerprint } from "./database-fingerprint.js";
import { expectProjectionsMatchFacts } from "./projection-truth.js";
import { sequentialIds } from "./sequential-ids.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

const QUEUE = "record_changes";
const RECORD_ID = /\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/g;
const INSTANT = /\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g;
/** A time in milliseconds, as a stored receipt holds the instant it was judged at. */
const EPOCH_MS = /\b1\d{12}\b/g;

/** Every table of the facts and the bookkeeping, and the change queue unless a sweep may have drained it. */
export function factsOf(store: WorkIntelligenceStore, { queue = true } = {}): DatabaseFingerprint {
  const excludeTables = DERIVED_TABLES.filter((table) => !queue || table !== QUEUE);
  return fingerprintConnection(store.databaseHandle, { excludeTables });
}

/** The rows of `factsOf` with every record id and time blanked, to compare what two processes wrote. */
export function factsWithoutIdsAndTimes(store: WorkIntelligenceStore): Record<string, string[]> {
  const tables = Object.keys(factsOf(store, { queue: false }));
  return Object.fromEntries(
    tables.map((table) => [
      table,
      store.databaseHandle
        .prepare(`SELECT * FROM "${table}"`)
        .all()
        .map((row) =>
          JSON.stringify(row).replace(RECORD_ID, "<id>").replace(INSTANT, "<time>").replace(EPOCH_MS, "<ms>"),
        )
        .sort(),
    ]),
  );
}

/** Runs `call` at `time`, with record ids counted from the start, so two calls that write the same leave the same rows. */
export async function atFixedTime<T>(time: number, call: () => T | Promise<T>): Promise<T> {
  vi.setSystemTime(time);
  const restore = sequentialIds();
  try {
    return await call();
  } finally {
    restore();
  }
}

export function expectCaughtUpProjections(store: WorkIntelligenceStore): void {
  buildProjections(store);
  expectProjectionsMatchFacts(store.databaseHandle);
}

/** Runs `failAt` for the steps 1, 2, ... until it answers that a call had no such step; answers how many it had. */
export async function sweepSteps(failAt: (step: number) => Promise<boolean>): Promise<number> {
  let failed = 0;
  while (await failAt(failed + 1)) failed += 1;
  return failed;
}

/** One database, copied for each attempt, so that every attempt starts from the same bytes. */
export class TemplateDatabase {
  protected readonly directory: string;
  protected readonly template: string;
  private copies = 0;

  public constructor(prefix: string) {
    this.directory = makeTemporaryDirectory(prefix);
    this.template = join(this.directory, "template.sqlite");
  }

  /** The path of a fresh copy. */
  public copy(): string {
    this.copies += 1;
    const path = join(this.directory, `copy-${this.copies}.sqlite`);
    copyFileSync(this.template, path);
    return path;
  }

  /**
   * Removes a copy that is closed, and what was made beside it. A file that is gone is not written to the disk: a sweep
   * makes a copy for every write step, and a disk that has to take them all stalls the tests that run beside it.
   */
  public discard(path: string): void {
    const name = basename(path);
    for (const file of readdirSync(this.directory)) {
      if (file.startsWith(name)) rmSync(join(this.directory, file), { recursive: true, force: true });
    }
  }

  public remove(): void {
    rmSync(this.directory, { recursive: true, force: true });
  }
}
