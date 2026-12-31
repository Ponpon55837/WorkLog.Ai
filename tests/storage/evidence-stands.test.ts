// What a cleanup review closed rests on every Session it was submitted with:
//
//   stands(verdict) ⟺ |evidence that is stored and not voided| = |evidence it was submitted with| > 0
import { afterEach, describe, expect, it, vi } from "vitest";
import { VERSIONED_TABLES, type ProjectDataExport, type ProjectDataRow } from "../../packages/core/src/index.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { computers, exchange, type Computer } from "../helpers/cleanup-evidence-world.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";

const VOIDED = { state: "unknown", parts: [{ state: "unknown", reason: "voided" }] };
const countOf = ({ db }: Computer) => db.prepare("SELECT evidence_count FROM outstanding_cleanup_proposals").get();

afterEach(() => void vi.useRealTimers());

/** The export of a release from before the column. */
function withoutCount(bundle: ProjectDataExport): ProjectDataExport {
  const rows = bundle.tables.outstanding_cleanup_proposals.map(
    ({ evidence_count: _count, ...row }: ProjectDataRow) => row,
  );
  return { ...bundle, schemaVersion: 98, tables: { ...bundle.tables, outstanding_cleanup_proposals: rows } };
}

describe("a part a cleanup review closed", () => {
  it.each([
    ["completed", "done"],
    ["not_needed", "not_needed"],
  ] as const)(
    "is not known once one of three %s was closed on is voided, and is again once restored",
    (status, state) => {
      const [here] = computers() as [Computer];
      const [, second] = here.closeOn(3, status);
      expect(here.followUp()).toMatchObject({ state, parts: [{ state }] });
      here.void(second!);
      expect(here.followUp()).toMatchObject(VOIDED);
      here.void(second!, false);
      expect(here.followUp()).toMatchObject({ state });
    },
  );

  it("does not turn back to done when the voided one is permanently deleted", () => {
    const [here] = computers() as [Computer];
    const [first] = here.closeOn(2);
    here.purge(first!);
    expect(countOf(here)).toEqual({ evidence_count: 2 });
    expect(here.followUp()).toMatchObject(VOIDED);
  });

  it("is not known once all of them are deleted", () => {
    const [here] = computers() as [Computer];
    for (const session of here.closeOn(2)) here.purge(session);
    expect(here.followUp()).toMatchObject(VOIDED);
  });

  it("needs nothing where it was only acknowledged, but what that was given", () => {
    const [bare] = computers() as [Computer];
    bare.closeOn(0, "acknowledged");
    expect(bare.followUp()).toMatchObject({ state: "not_needed" });
    const [given] = computers() as [Computer];
    const [first] = given.closeOn(1, "acknowledged");
    given.void(first!);
    expect(given.followUp()).toMatchObject(VOIDED);
  });
});

describe("a verdict on a Session whose verification failed", () => {
  it.each(["completed", "not_needed", "acknowledged"] as const)(
    "marks what it closed as %s and leaves its state",
    (status) => {
      const [here] = computers() as [Computer];
      const [first, second] = here.closeOn(2, status);
      const { state } = here.followUp();
      here.store.updateSessionMetadata({ sessionId: second!, verification: { status: "failed" } });
      const mark = { state, sourceState: "verification_failed" };
      expect(here.followUp()).toMatchObject({ ...mark, parts: [mark] });
      here.void(first!);
      expect(here.followUp()).toMatchObject(VOIDED);
      expect(here.followUp()).not.toHaveProperty("sourceState");
      expect(here.followUp().parts[0]).not.toHaveProperty("sourceState");
    },
  );
});

describe("a part a cleanup review and a Session closed in one instant", () => {
  function closedTwice(status: "passed" | "failed" = "passed") {
    const [here, there] = computers(2) as [Computer, Computer];
    here.leavePart();
    const [evidence, closer] = [here.finalize(), here.finalize({ verification: { status } })];
    there.take(here.file());
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1) });
    here.review([evidence]);
    const closed = there.store.resolveOutstandingItems({
      sessionId: closer,
      resolvedOutstandingItemIds: [there.part],
    });
    expect(closed).toMatchObject({ resolvedOutstandingItemIds: [there.part] });
    here.take(there.file());
    const events = here.db.prepare(
      "SELECT COUNT(*) AS events, COUNT(DISTINCT created_at) AS instants FROM outstanding_item_events WHERE to_status = 'completed'",
    );
    expect(events.get()).toEqual({ events: 2, instants: 1 });
    return { here, closer };
  }

  it("is not known once that Session is voided, and names no closer", () => {
    const { here, closer } = closedTwice();
    expect(here.followUp()).toMatchObject({ state: "done", parts: [{ state: "done" }] });
    expect(here.followUp().parts[0]).not.toHaveProperty("closedBySession");
    here.void(closer);
    expect(here.followUp()).toMatchObject(VOIDED);
    expect(here.followUp().parts[0]).not.toHaveProperty("closedBySession");
  });

  it("is marked with the state of the one less to be relied on", () => {
    const { here } = closedTwice("failed");
    const mark = { state: "done", sourceState: "verification_failed" };
    expect(here.followUp()).toMatchObject({ ...mark, parts: [mark] });
  });
});

describe("the evidence of a verdict on two computers", () => {
  it("says the same on another computer, whatever was voided or deleted before", () => {
    for (const change of ["void", "purge"] as const) {
      const [here, there] = computers(2) as [Computer, Computer];
      const [first] = here.closeOn(2);
      here[change](first!);
      there.take(here.file());
      expect(countOf(there)).toEqual({ evidence_count: 2 });
      expect(there.followUp()).toMatchObject(VOIDED);
    }
  });

  it("agrees through three exchanges after one of them deleted a piece", () => {
    const [here, there] = computers(2) as [Computer, Computer];
    const [first] = here.closeOn(2);
    there.take(here.file());
    here.purge(first!);
    there.void(first!);
    const seen: unknown[] = [];
    for (let round = 0; round < 3; round += 1) {
      exchange(here, there);
      seen.push([here.followUp().state, there.followUp().state, countOf(here), countOf(there)]);
    }
    const agreed = ["unknown", "unknown", { evidence_count: 2 }, { evidence_count: 2 }];
    expect(seen).toEqual([agreed, agreed, agreed]);
  });

  it.each(["here", "there"] as const)(
    "keeps the larger count where the %s copy had lost a piece before the upgrade",
    (side) => {
      const [here, there] = computers(2) as [Computer, Computer];
      const [first] = here.closeOn(2);
      there.take(here.file());
      const lost = side === "here" ? here : there;
      lost.purge(first!);
      undoSchemaMigration(lost.db, 99);
      applySchemaMigrations(lost.db, { timeHashes: null });
      expect(countOf(lost)).toEqual({ evidence_count: 1 });
      for (let round = 0; round < 3; round += 1) {
        exchange(here, there);
        expect([countOf(here), countOf(there)]).toEqual([{ evidence_count: 2 }, { evidence_count: 2 }]);
        expect(lost.followUp()).toMatchObject(VOIDED);
      }
    },
  );

  it("counts the rows of a file from before the column, also those of a Session deleted here", () => {
    const [here, there] = computers(2) as [Computer, Computer];
    const [first] = here.closeOn(2);
    const older = withoutCount(here.file());
    there.take(older);
    expect(countOf(there)).toEqual({ evidence_count: 2 });
    expect(there.followUp()).toMatchObject({ state: "done" });
    here.purge(first!);
    here.take(older);
    expect(countOf(here)).toEqual({ evidence_count: 2 });
    expect(here.followUp()).toMatchObject(VOIDED);
  });
});

describe("migration 99", () => {
  it("counts the evidence that is stored, and moves no revision, no row's version and no trigger", () => {
    const [here] = computers() as [Computer];
    here.closeOn(2);
    undoSchemaMigration(here.db, 99);
    const held = () => ({
      revision: here.db.prepare("SELECT data_revision, author FROM change_revisions").get(),
      versions: VERSIONED_TABLES.map((table) => here.db.prepare(`SELECT id, vv FROM ${table} ORDER BY id`).all()),
      triggers: here.db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all(),
    });
    const before = held();
    expect(before.versions.flat().length).toBeGreaterThan(2);
    applySchemaMigrations(here.db, { timeHashes: null });
    expect(countOf(here)).toEqual({ evidence_count: 2 });
    expect(held()).toEqual(before);
    expect(here.followUp()).toMatchObject({ state: "done" });
  });
});
