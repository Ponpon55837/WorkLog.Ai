/*
 * No public method of the store goes without a place in the write retry contract: a resend row sends it, a call of
 * `store-read-calls.ts` shows it leaves every source table as it was, or a reason there excuses it. The methods are
 * listed from the store itself, so a new one fails here until it is placed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { DERIVED_TABLES } from "../../packages/storage/src/projector/derived-tables.js";
import { fingerprintConnection } from "../helpers/database-fingerprint.js";
import { holdClock } from "../helpers/held-clock.js";
import { EXCUSED, READS, seedReadWorld } from "../helpers/store-read-calls.js";
import { FlowBase } from "../helpers/write-retry-contract.js";
import { DELETION_FLOWS, PROJECT_DELETION_FLOWS, WRITE_FLOWS, type Flow } from "../helpers/write-retry-flows.js";
import { PROJECT_FLOWS } from "../helpers/write-retry-flows-projects.js";
import { RECORD_FLOWS } from "../helpers/write-retry-flows-records.js";
import { REQUEST_FLOWS } from "../helpers/write-retry-flows-requests.js";
import { REVIEW_FLOWS } from "../helpers/write-retry-flows-reviews.js";

const FLOWS: readonly Flow[] = [
  ...WRITE_FLOWS,
  ...DELETION_FLOWS,
  ...PROJECT_DELETION_FLOWS,
  ...PROJECT_FLOWS,
  ...RECORD_FLOWS,
  ...REQUEST_FLOWS,
  ...REVIEW_FLOWS,
];

/** Every method the store has, its parent classes' included; accessors are not calls. */
function publicMethods(): Map<string, (...args: unknown[]) => unknown> {
  const methods = new Map<string, (...args: unknown[]) => unknown>();
  for (let proto = WorkIntelligenceStore.prototype as object; proto !== Object.prototype;) {
    for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(proto))) {
      if (name !== "constructor" && typeof value === "function" && !methods.has(name)) methods.set(name, value);
    }
    proto = Object.getPrototypeOf(proto) as object;
  }
  return methods;
}

/** TypeScript-private methods are on the prototype too. Only what the source marks so is left out. */
const PRIVATE = new Set(
  Array.from(
    readFileSync(new URL("../../packages/storage/src/store.ts", import.meta.url), "utf8").matchAll(
      /^ {2}(?:private|protected) (?:async )?(\w+)[<(]/gm,
    ),
    ([, name]) => name!,
  ),
);

/** The methods the flows' own sends call on the store, not those the store calls on itself. */
async function methodsSent(): Promise<Set<string>> {
  const sent = new Set<string>();
  for (const flow of FLOWS) {
    holdClock();
    const base = new FlowBase(flow);
    try {
      const store = base.open();
      let depth = 0;
      let sending = true;
      for (const [name, method] of publicMethods()) {
        Object.assign(store, {
          [name]: (...args: unknown[]) => {
            if (sending && depth === 0) sent.add(name);
            depth += 1;
            try {
              return method.apply(store, args);
            } finally {
              depth -= 1;
            }
          },
        });
      }
      await base.calls.send(store);
      sending = false;
    } finally {
      vi.useRealTimers();
      base.closeCopies();
      base.remove();
    }
  }
  return sent;
}

/** A refusal would leave the tables as they were without having read anything. */
const REFUSED = /not_found|rejected|skipped|invalid|unavailable|index_behind/;

describe("the resend contract has a place for every store method", () => {
  it("lists each exactly once: sent by a row, called as a read, or excused", { timeout: 300_000 }, async () => {
    const sent = await methodsSent();
    const methods = [...publicMethods().keys()].filter((name) => !PRIVATE.has(name));
    const places = (name: string) => [sent.has(name), name in READS, name in EXCUSED].filter(Boolean).length;

    expect(
      methods.filter((name) => places(name) === 0),
      "no place",
    ).toEqual([]);
    expect(
      methods.filter((name) => places(name) > 1),
      "two places",
    ).toEqual([]);
    expect([...Object.keys(READS), ...Object.keys(EXCUSED)].filter((name) => !methods.includes(name))).toEqual([]);
    console.log(
      `methods ${methods.length}: sent ${methods.filter((name) => sent.has(name)).length},`,
      `read ${Object.keys(READS).length}, excused ${Object.keys(EXCUSED).length}`,
    );
  });

  it("leaves every source table as it was on each call listed as a read", { timeout: 300_000 }, async () => {
    holdClock();
    const written: Record<string, string[]> = {};
    const refused: Record<string, string> = {};
    const base = new FlowBase({
      name: "reads",
      prepare: (world) => {
        const seeded = seedReadWorld(world);
        return { send: () => seeded, stored: {}, again: {} };
      },
    });
    try {
      const store = base.open();
      const world = base.calls.send(store) as ReturnType<typeof seedReadWorld>;
      // Long enough for every waiting request to count as stalled.
      vi.setSystemTime(Date.now() + 7 * 24 * 3_600_000);
      const sources = () =>
        Object.entries(fingerprintConnection(store.databaseHandle)).filter(
          ([table]) => !(DERIVED_TABLES as readonly string[]).includes(table),
        );
      let before = sources();
      for (const [name, call] of Object.entries(READS)) {
        const answer = (await call(store, world)) as { outcome?: string } | undefined;
        if (REFUSED.test(answer?.outcome ?? "")) refused[name] = answer!.outcome!;
        const after = sources();
        const changed = after.filter(([, rows], at) => before[at]![1].hash !== rows.hash).map(([table]) => table);
        if (changed.length > 0) written[name] = changed;
        before = after;
      }
    } finally {
      vi.useRealTimers();
      base.closeCopies();
      base.remove();
    }
    expect(written).toEqual({});
    expect(refused).toEqual({});
  });
});
