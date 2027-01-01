import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectDataRow } from "../../packages/core/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { readProjectDataImportBytes } from "../../packages/storage/src/project-data-import-stream.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { applyMigrationsThrough, undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { everyProject } from "../helpers/every-project.js";
import { importChoosing } from "../helpers/import-choices.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Strategy = "merge" | "newer-wins";
type Read = (
  bundle: ProjectDataExport,
  strategy: Strategy,
  root: string,
) =>
  | ReturnType<typeof readProjectDataImportBytes>
  | {
      bundle: ProjectDataExport;
      strategy: Strategy;
    };

const T0 = "2031-03-01T00:00:00.000Z";
const T1 = "2031-03-01T01:00:00.000Z";
const T2 = "2031-03-01T02:00:00.000Z";
const T3 = "2031-03-01T03:00:00.000Z";
const T4 = "2031-03-01T04:00:00.000Z";
const reads: ReadonlyArray<readonly [string, Read]> = [
  ["a parsed bundle", (bundle, strategy) => ({ bundle, strategy })],
  [
    "a streamed file",
    (bundle, strategy, root) =>
      readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle, strategy })), {
        envelope: "request",
        spillPath: join(root, `import-${randomUUID()}.spill`),
      }),
  ],
];
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

interface Fixture {
  root: string;
  projectRoot: string;
  source: WorkIntelligenceStore;
  projectId: string;
  sessionId: string;
  controlId: string;
  evidenceId: string;
  diagramId: string;
  siblingId: string;
}

function at(iso: string): void {
  vi.setSystemTime(new Date(iso));
}

function machine(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

function seed(): Fixture {
  const root = makeTemporaryDirectory("work-intelligence-void-order-");
  tempDirs.push(root);
  const projectRoot = join(root, "project");
  mkdirSync(projectRoot);
  const source = machine();
  const project = source.addProject("Void order", projectRoot);
  source.updateProject(project.id, { status: "tracked" });
  at(T0);
  const diagram = (title: string) =>
    ({
      title,
      kind: "architecture",
      formatVersion: 1,
      source: JSON.stringify({ version: 1, nodes: [{ id: "hive", label: title }] }),
    }) as const;
  const finalized = source.finalizeSession({
    projectRoot,
    idempotencyKey: "void-order-main",
    title: "Main",
    summary: "Main Session.",
    changedFiles: [],
    verification: { status: "passed" },
    diagrams: [diagram("First"), diagram("Sibling")],
  });
  const control = source.finalizeSession({
    projectRoot,
    idempotencyKey: "void-order-control",
    title: "Control",
    summary: "Control Session.",
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (finalized.outcome !== "finalized" || control.outcome !== "finalized") throw new Error("Expected finalized.");
  const attached = source.attachEvidence({ sessionId: finalized.session.id, kind: "test", reference: "vitest:order" });
  if (attached.outcome !== "evidence_attached") throw new Error("Expected evidence.");
  const diagrams = source.getSessionDetail(finalized.session.id)?.diagrams ?? [];
  const first = diagrams.find((entry) => entry.title === "First");
  const sibling = diagrams.find((entry) => entry.title === "Sibling");
  if (!first || !sibling) throw new Error("Expected both diagrams.");
  return {
    root,
    projectRoot,
    source,
    projectId: project.id,
    sessionId: finalized.session.id,
    controlId: control.session.id,
    evidenceId: attached.evidence.id,
    diagramId: first.id,
    siblingId: sibling.id,
  };
}

function exportOf(store: WorkIntelligenceStore): ProjectDataExport {
  return store.exportProjectData(everyProject(store));
}

function find(
  bundle: ProjectDataExport,
  table: "evidence" | "session_diagrams" | "sessions",
  id: string,
): ProjectDataRow {
  const found = bundle.tables[table].find((entry) => entry.id === id);
  if (!found) throw new Error(`Missing ${table} ${id}.`);
  return found;
}

function voidAll(fixture: Fixture, store: WorkIntelligenceStore, voided: boolean): void {
  const reason = voided ? "Superseded." : undefined;
  store.setEvidenceVoid({ evidenceId: fixture.evidenceId, voided, ...(reason ? { reason } : {}) });
  store.setDiagramVoid({ diagramId: fixture.diagramId, voided, ...(reason ? { reason } : {}) });
  store.setSessionVoid({ sessionId: fixture.controlId, voided, ...(reason ? { reason } : {}) });
}

function stateOf(store: WorkIntelligenceStore, fixture: Fixture) {
  const bundle = exportOf(store);
  const summary = (table: "evidence" | "session_diagrams" | "sessions", id: string) => ({
    voided: Boolean(find(bundle, table, id).voided_at),
    changedAt: find(bundle, table, id).state_changed_at,
  });
  return {
    evidence: summary("evidence", fixture.evidenceId),
    diagram: summary("session_diagrams", fixture.diagramId),
    sibling: summary("session_diagrams", fixture.siblingId),
    control: { voided: Boolean(find(bundle, "sessions", fixture.controlId).voided_at) },
  };
}

/** The file as schema 43 wrote it: no time of the last void or restore, and no counts of changes. */
function legacyShape(bundle: ProjectDataExport): ProjectDataExport {
  const copy = structuredClone(bundle);
  for (const rows of Object.values(copy.tables)) for (const row of rows) delete row.vv;
  for (const row of [...copy.tables.evidence, ...copy.tables.session_diagrams]) delete row.state_changed_at;
  return { ...copy, schemaVersion: 43 };
}

function total(values: Record<string, number | undefined>): number {
  return Object.values(values).reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

function countsOf(result: {
  additions: object;
  updates: object;
  skipped: object;
  conflicts: object;
  keptLocal: object;
}) {
  return {
    additions: result.additions,
    updates: result.updates,
    skipped: result.skipped,
    conflicts: result.conflicts,
    keptLocal: result.keptLocal,
  };
}

function apply(
  store: WorkIntelligenceStore,
  fixture: Fixture,
  read: Read,
  bundle: ProjectDataExport,
  strategy: Strategy,
) {
  const preview = store.previewProjectDataImport(read(bundle, strategy, fixture.root));
  const result = importChoosing(store, read(bundle, strategy, fixture.root));
  expect(countsOf(result)).toEqual(countsOf(preview));
  const revision = store.getChangeToken().dataRevision;
  const again = importChoosing(store, read(bundle, strategy, fixture.root));
  expect(total(again.additions)).toBe(0);
  expect(total(again.updates)).toBe(0);
  expect(again.changed).toBe(false);
  expect(store.getChangeToken().dataRevision).toBe(revision);
  return result;
}

function history(fixture: Fixture) {
  voidAll(fixture, fixture.source, true);
  const voided = exportOf(fixture.source);
  at(T2);
  voidAll(fixture, fixture.source, false);
  const restored = exportOf(fixture.source);
  return { voided, restored };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("void and restore ordering on import", () => {
  describe.each(reads)("from %s", (_, read) => {
    it("restores on the machine that still has it voided and keeps the restore on the other", () => {
      const fixture = seed();
      at(T1);
      voidAll(fixture, fixture.source, true);
      const voided = exportOf(fixture.source);
      const peer = machine();
      peer.importProjectData({ bundle: voided });
      at(T2);
      voidAll(fixture, fixture.source, false);
      const restored = exportOf(fixture.source);
      at(T3);

      const toPeer = apply(peer, fixture, read, restored, "newer-wins");
      const toSource = apply(fixture.source, fixture, read, voided, "newer-wins");

      for (const store of [peer, fixture.source]) {
        expect(stateOf(store, fixture)).toMatchObject({
          evidence: { voided: false },
          diagram: { voided: false },
          control: { voided: false },
        });
      }
      expect(toPeer.updates).toMatchObject({ evidence: 1, session_diagrams: 1 });
      // The diagrams of one Session stay together, also the one nobody changed.
      expect(toSource.keptLocal).toMatchObject({ evidence: 1, session_diagrams: 2 });
      expect(total(toSource.conflicts) + total(toPeer.conflicts)).toBe(0);
    });

    it("tells of every row a schema 43 file voids or restores, and keeps the state here", () => {
      const fixture = seed();
      at(T1);
      voidAll(fixture, fixture.source, true);
      const voided = legacyShape(exportOf(fixture.source));
      const peer = machine();
      peer.importProjectData({ bundle: voided });
      at(T2);
      voidAll(fixture, fixture.source, false);
      const restored = legacyShape(exportOf(fixture.source));

      for (const [store, file, here, newer] of [
        [peer, restored, true, "file"],
        [fixture.source, voided, false, "local"],
      ] as const) {
        const { asked, updates } = apply(store, fixture, read, file, "newer-wins");
        expect(asked.map(({ table, id, origin }) => [table, id, origin]).sort()).toEqual(
          [
            ["evidence", fixture.evidenceId, "order_unknown"],
            ["sessions", fixture.controlId, "order_unknown"],
            ["sessions", fixture.sessionId, "order_unknown"],
          ].sort(),
        );
        // The audit the file carries says when its evidence was last voided or restored.
        expect(asked.find(({ table }) => table === "evidence")).toMatchObject({ newer });
        expect(total(updates)).toBe(0);
        expect(stateOf(store, fixture)).toMatchObject({
          evidence: { voided: here },
          diagram: { voided: here },
          control: { voided: here },
        });
      }
    });

    it("lets a later void win in both directions after a restore", () => {
      const fixture = seed();
      at(T1);
      const { restored } = history(fixture);
      at(T3);
      voidAll(fixture, fixture.source, true);
      const voidedAgain = exportOf(fixture.source);

      const behind = machine();
      behind.importProjectData({ bundle: restored });
      apply(behind, fixture, read, voidedAgain, "newer-wins");
      const ahead = machine();
      ahead.importProjectData({ bundle: voidedAgain });
      const result = apply(ahead, fixture, read, restored, "newer-wins");

      for (const store of [behind, ahead]) {
        expect(stateOf(store, fixture)).toMatchObject({
          evidence: { voided: true, changedAt: T3 },
          diagram: { voided: true, changedAt: T3 },
        });
      }
      expect(result.keptLocal).toMatchObject({ evidence: 1, session_diagrams: 2 });
    });

    it("does not let a later void of a sibling diagram change the decision of the first", () => {
      const fixture = seed();
      at(T1);
      const { voided } = history(fixture);
      at(T3);
      fixture.source.setDiagramVoid({ diagramId: fixture.siblingId, voided: true, reason: "Old." });
      const latest = exportOf(fixture.source);

      const stale = machine();
      stale.importProjectData({ bundle: voided });
      apply(stale, fixture, read, latest, "newer-wins");
      const current = machine();
      current.importProjectData({ bundle: latest });
      const result = apply(current, fixture, read, voided, "newer-wins");

      expect(stateOf(stale, fixture)).toMatchObject({ diagram: { voided: false }, sibling: { voided: true } });
      expect(stateOf(current, fixture)).toMatchObject({ diagram: { voided: false }, sibling: { voided: true } });
      expect(result.keptLocal).toMatchObject({ session_diagrams: 2 });
    });

    it("tells of a void and a restore made apart and keeps the state here, also at one time", () => {
      const fixture = seed();
      const base = exportOf(fixture.source);
      const withState = (voided: boolean): ProjectDataExport => {
        const copy = structuredClone(base);
        for (const table of ["evidence", "session_diagrams"] as const) {
          const entry = find(copy, table, table === "evidence" ? fixture.evidenceId : fixture.diagramId);
          entry.state_changed_at = T1;
          entry.voided_at = voided ? T1 : null;
          entry.void_reason = voided ? "Same time." : null;
        }
        return copy;
      };
      const active = withState(false);
      const voided = withState(true);

      for (const [local, incoming, expected] of [
        [active, voided, false],
        [voided, active, true],
      ] as const) {
        const store = machine();
        store.importProjectData({ bundle: local });
        const result = apply(store, fixture, read, incoming, "newer-wins");
        expect(result.asked.map(({ table }) => table).sort()).toEqual(["evidence", "sessions"]);
        expect(result.asked).toContainEqual(
          expect.objectContaining({ table: "evidence", origin: "both_changed", newer: null }),
        );
        expect(stateOf(store, fixture)).toMatchObject({
          evidence: { voided: expected },
          diagram: { voided: expected },
        });
      }
    });

    it("takes a void made knowing an active diagram without a time, and tells of one whose file has no counts", () => {
      const fixture = seed();
      const active = exportOf(fixture.source);
      for (const row of active.tables.session_diagrams) row.state_changed_at = null;
      at(T1);
      fixture.source.setDiagramVoid({ diagramId: fixture.diagramId, voided: true, reason: "Old." });
      const voided = exportOf(fixture.source);
      const peerOf = () => {
        const peer = machine();
        peer.importProjectData({ bundle: active });
        peer.updateProject(fixture.projectId, { status: "tracked" });
        at(T2);
        return peer;
      };

      const follower = peerOf();
      const taken = apply(follower, fixture, read, voided, "newer-wins");
      // The sibling says the same in both and takes the time the file has.
      expect([taken.updates.session_diagrams, total(taken.conflicts)]).toEqual([2, 0]);
      expect(stateOf(follower, fixture).diagram).toEqual({ voided: true, changedAt: T1 });

      const peer = peerOf();
      const listed = { table: "sessions", id: fixture.sessionId, origin: "order_unknown" };
      const { asked } = apply(peer, fixture, read, legacyShape(voided), "newer-wins");
      expect(asked).toMatchObject([listed]);
      expect(stateOf(peer, fixture).diagram).toEqual({ voided: false, changedAt: null });
      // A void with another reason is another decision, whichever came later.
      at(T3);
      peer.setDiagramVoid({ diagramId: fixture.diagramId, voided: true, reason: "Local." });
      expect(apply(peer, fixture, read, legacyShape(voided), "newer-wins").asked).toMatchObject([listed]);
      expect(stateOf(peer, fixture).diagram).toEqual({ voided: true, changedAt: T3 });
    });

    it("reports the newer side under merge and writes nothing", () => {
      const fixture = seed();
      at(T1);
      const { voided, restored } = history(fixture);
      const peer = machine();
      peer.importProjectData({ bundle: voided });
      const result = peer.importProjectData(read(restored, "merge", fixture.root));

      expect(result.conflicts).toMatchObject({ evidence: 1, sessions: 2, session_diagrams: 0 });
      expect(result.conflictDetails).toContainEqual(
        expect.objectContaining({ table: "evidence", category: "newer_content" }),
      );
      expect(total(result.updates)).toBe(0);
      expect(result.additions).toMatchObject({ evidence: 0, session_diagrams: 0 });
      expect(stateOf(peer, fixture)).toMatchObject({ evidence: { voided: true }, diagram: { voided: true } });

      const older = fixture.source.importProjectData(read(voided, "merge", fixture.root));
      expect(older.keptLocal).toMatchObject({ evidence: 1, session_diagrams: 2 });
      expect(total(older.conflicts)).toBe(0);
    });
  });

  it("stamps creation and every real change, and leaves the stamp alone on a duplicate", () => {
    const fixture = seed();
    expect(stateOf(fixture.source, fixture)).toMatchObject({
      evidence: { voided: false, changedAt: T0 },
      diagram: { voided: false, changedAt: T0 },
    });
    at(T1);
    voidAll(fixture, fixture.source, true);
    at(T2);
    voidAll(fixture, fixture.source, true);
    expect(stateOf(fixture.source, fixture)).toMatchObject({
      evidence: { voided: true, changedAt: T1 },
      diagram: { voided: true, changedAt: T1 },
    });
    at(T3);
    voidAll(fixture, fixture.source, false);
    at(T4);
    voidAll(fixture, fixture.source, false);
    expect(stateOf(fixture.source, fixture)).toMatchObject({
      evidence: { voided: false, changedAt: T3 },
      diagram: { voided: false, changedAt: T3 },
    });
  });
});

describe("schema 44 backfill", () => {
  it("dates evidence by its latest void event, leaves active legacy diagrams unstamped and is not a data change", () => {
    const fixture = seed();
    const path = join(fixture.root, "upgrade.sqlite");
    const store = new WorkIntelligenceStore(path);
    const project = store.addProject("Upgrade", fixture.projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    at(T0);
    const finalized = store.finalizeSession({
      projectRoot: fixture.projectRoot,
      idempotencyKey: "upgrade-main",
      title: "Upgrade",
      summary: "Upgrade Session.",
      changedFiles: [],
      verification: { status: "passed" },
      diagrams: ["One", "Two"].map((title) => ({
        title,
        kind: "architecture" as const,
        formatVersion: 1 as const,
        source: JSON.stringify({ version: 1, nodes: [{ id: "n", label: title }] }),
      })),
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected finalized.");
    const evidence = ["never", "restored", "voided"].map((reference) => {
      const result = store.attachEvidence({ sessionId: finalized.session.id, kind: "test", reference });
      if (result.outcome !== "evidence_attached") throw new Error("Expected evidence.");
      return result.evidence.id;
    });
    at(T1);
    store.setEvidenceVoid({ evidenceId: evidence[1]!, voided: true, reason: "Old." });
    store.setEvidenceVoid({ evidenceId: evidence[2]!, voided: true, reason: "Old." });
    at(T2);
    store.setEvidenceVoid({ evidenceId: evidence[1]!, voided: false });
    const diagrams = store.getSessionDetail(finalized.session.id)?.diagrams ?? [];
    store.setDiagramVoid({ diagramId: diagrams[1]!.id, voided: true, reason: "Old." });
    store.close();

    const db = new DatabaseSync(path);
    try {
      initializeWorkIntelligenceDatabase(db, path);
      const before = db.prepare("SELECT data_revision FROM change_revisions").get();
      undoMigrationsAfter(db, 43);
      const revisionBefore = db.prepare("SELECT data_revision FROM change_revisions").get();
      const relatedBefore = db.prepare("SELECT COUNT(*) AS total FROM related_work_dirty").get();
      const updatedBefore = db.prepare("SELECT id, updated_at FROM sessions ORDER BY id").all();
      // Through 44 only: migration 55 numbers every stamped row and moves the counter by design.
      applyMigrationsThrough(db, 44);

      expect(before).toEqual(revisionBefore);
      expect(db.prepare("SELECT data_revision FROM change_revisions").get()).toEqual(revisionBefore);
      expect(db.prepare("SELECT COUNT(*) AS total FROM related_work_dirty").get()).toEqual(relatedBefore);
      expect(db.prepare("SELECT id, updated_at FROM sessions ORDER BY id").all()).toEqual(updatedBefore);
      expect(
        Object.fromEntries(
          (
            db.prepare("SELECT reference, state_changed_at FROM evidence").all() as Array<{
              reference: string;
              state_changed_at: string | null;
            }>
          ).map((entry) => [entry.reference, entry.state_changed_at]),
        ),
      ).toEqual({ never: T0, restored: T2, voided: T1 });
      expect(
        Object.fromEntries(
          (
            db.prepare("SELECT title, state_changed_at FROM session_diagrams").all() as Array<{
              title: string;
              state_changed_at: string | null;
            }>
          ).map((entry) => [entry.title, entry.state_changed_at]),
        ),
      ).toEqual({ One: null, Two: T2 });
    } finally {
      db.close();
    }

    const upgraded = new WorkIntelligenceStore(path);
    stores.push(upgraded);
    const exported = exportOf(upgraded);
    const fresh = machine();
    fresh.importProjectData({ bundle: exported });
    const again = exportOf(fresh);
    expect(again.tables.evidence).toEqual(exported.tables.evidence);
    expect(again.tables.session_diagrams).toEqual(exported.tables.session_diagrams);
    expect(again.tables.void_audit).toEqual(exported.tables.void_audit);
  });
});
