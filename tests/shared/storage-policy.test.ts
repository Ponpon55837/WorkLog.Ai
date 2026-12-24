import { describe, expect, it } from "vitest";
import {
  allowMigrationFor,
  isPositiveRisk,
  needsStorageConsent,
  settleVerdict,
  storageBlocksUse,
  storagePolicy,
  storageRiskFact,
} from "../../packages/shared/src/storage-policy.js";
import type { StorageRisk } from "../../packages/shared/src/storage-risk.js";

const POSITIVE: StorageRisk[] = ["removable", "cloud-sync", "hard-link"];

describe("storage policy table", () => {
  it("refuses a network drive and nothing else", () => {
    expect(storagePolicy("network").refused).toBe(true);
    for (const risk of [...POSITIVE, "unknown", "none"] as StorageRisk[])
      expect(storagePolicy(risk).refused).toBe(false);
    expect(storagePolicy(undefined)).toEqual(storagePolicy("none"));
  });

  it("asks for consent on a positive risk, and on unknown only for a source nobody chose", () => {
    for (const risk of POSITIVE) {
      expect(needsStorageConsent(risk, true)).toBe(true);
      expect(isPositiveRisk(risk)).toBe(true);
    }
    expect(needsStorageConsent("unknown", false)).toBe(true);
    expect(needsStorageConsent("unknown", true)).toBe(false);
    expect(needsStorageConsent("none", false)).toBe(false);
    expect(isPositiveRisk("unknown")).toBe(false);
  });

  it("forces the schema update off on a positive risk and never on unknown", () => {
    for (const risk of [...POSITIVE, "network"] as StorageRisk[]) expect(allowMigrationFor(true, risk)).toBe(false);
    expect(allowMigrationFor(true, "unknown")).toBe(true);
    expect(allowMigrationFor(true, "none")).toBe(true);
    expect(allowMigrationFor(false, "none")).toBe(false);
  });

  it("hides use for refused storage or a forbidden update only", () => {
    expect(storageBlocksUse("network", false)).toBe(true);
    expect(storageBlocksUse("removable", true)).toBe(true);
    expect(storageBlocksUse("removable", false)).toBe(false);
    expect(storageBlocksUse("unknown", true)).toBe(false);
  });

  it("reports a fact for every verdict but none", () => {
    expect(storageRiskFact(undefined)).toBeUndefined();
    expect(storageRiskFact({ risk: "none" })).toBeUndefined();
    expect(storageRiskFact({ risk: "cloud-sync" })).toEqual({ risk: "cloud-sync", migrationBlocked: true });
    expect(storageRiskFact({ risk: "unknown" })).toEqual({ risk: "unknown", migrationBlocked: false });
  });
});

// issue 677: whether the App may let SQLite undo a hot journal; the one predicate every such path asks.
describe("settleVerdict", () => {
  it.each([
    ["none", 0, "allowed"],
    ["none", 4096, "wal"],
    ["unknown", 0, "allowed"],
    ["unknown", 4096, "wal"],
    ["removable", 0, "allowed"],
    ["removable", 4096, "wal"],
    ["hard-link", 0, "allowed"],
    ["hard-link", 4096, "wal"],
    ["network", 0, "location"],
    ["network", 4096, "location"],
    ["cloud-sync", 0, "location"],
    ["cloud-sync", 4096, "location"],
  ] as const)("%s storage with a %i-byte -wal: %s", (risk, walBytes, verdict) => {
    expect(settleVerdict(risk, walBytes)).toBe(verdict);
  });

  it("treats a file not yet classified as local storage", () => {
    expect(settleVerdict(undefined, 0)).toBe("allowed");
  });
});
