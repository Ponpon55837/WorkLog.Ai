// Write bounds (#735) where a write keeps an old value in a new row: a title, Git facts, a voided evidence summary or a
// Knowledge record an import took at the value limit must stay editable, and the copy must not stop an export.
// Synthetic data only.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  boundedText,
  type KnowledgeHistoryQueryResult,
  type ProjectDataExport,
} from "../../packages/core/src/index.js";
import { finalizeSessionInputSchema } from "../../packages/schema/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import type { KnowledgeService } from "../../packages/storage/src/knowledge-service.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { type Fixture, fixture } from "../helpers/repro-fixture.js";
import { finalizeInput, oracle, textOf, V } from "../helpers/write-bounds.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** The file of the whole database, taken back by both import paths. */
function roundTrip(f: Fixture): void {
  const directory = makeTemporaryDirectory("bounds-kept-");
  directories.push(directory);
  const target = join(directory, "export.json");
  f.store.writeProjectDataExport(everyProject(f.store), target);
  const written = JSON.parse(readFileSync(target, "utf8")) as ProjectDataExport;
  expect(oracle(written)).toEqual([]);
  for (const path of IMPORT_PATHS) {
    const destination = new WorkIntelligenceStore(":memory:");
    try {
      importThrough(path, destination, written);
      const { tables } = destination.exportProjectData(everyProject(destination));
      expect(tables.work_events, path).toEqual(written.tables.work_events);
      expect(tables.knowledge_audit, path).toEqual(written.tables.knowledge_audit);
    } finally {
      destination.close();
    }
  }
}

function session(f: Fixture, root: string, more: object = {}) {
  const result = f.store.finalizeSession(finalizeSessionInputSchema.parse(finalizeInput(root, "k", more)) as never);
  return (result as unknown as { session: { id: string } }).session.id;
}

const notes = (f: Fixture, field: string) =>
  (
    f.db.prepare("SELECT details_json AS details FROM work_events WHERE details_json IS NOT NULL").all() as Array<{
      details: string;
    }>
  )
    .map(({ details }) => JSON.parse(details) as Record<string, unknown>)
    .filter((details) => details.field === field);

describe("write bounds: an old value kept in a new row", () => {
  it.each([
    ["at the limit", "t".repeat(V)],
    ["that JSON escapes", '"'.repeat(1_100_000)],
    ["past the limit", "t".repeat(V + 5)],
  ])("renames a Session whose title is %s, and the note keeps its start", (_, old) => {
    const f = fixture();
    const { root } = f.project("title");
    const sessionId = session(f, root);
    f.db.prepare("UPDATE sessions SET title = ?").run(old);
    f.store.updateSessionTitle({ sessionId, idempotencyKey: "t", title: "Short" } as never);
    expect(notes(f, "title")).toEqual([{ field: "title", previous: boundedText(old), next: "Short", source: "agent" }]);
    roundTrip(f);
  });

  it("keeps a long title whole while the note fits", () => {
    const f = fixture();
    const { root } = f.project("whole");
    const sessionId = session(f, root);
    const old = "t".repeat(100_000);
    f.db.prepare("UPDATE sessions SET title = ?").run(old);
    f.store.updateSessionTitle({ sessionId, idempotencyKey: "t", title: "Short" } as never);
    expect(notes(f, "title")).toEqual([{ field: "title", previous: old, next: "Short", source: "agent" }]);
  });

  it("corrects or completes a record whose branch is at the limit", () => {
    const f = fixture();
    const { root } = f.project("git");
    const sessionId = session(f, root, { verification: { status: "in_progress" } });
    const long = "b".repeat(V);
    const hold = () => f.db.prepare("UPDATE sessions SET git_branch = ?").run(long);
    hold();
    session(f, root);
    hold();
    f.store.updateSessionMetadata({ sessionId, git: { branch: "topic" } });
    const kept = notes(f, "git").map(({ previous }) => (previous as { branch: string }).branch);
    expect(kept).toEqual([boundedText(long), boundedText(long)]);
    roundTrip(f);
  });

  it("corrects a voided evidence whose summary is at the limit", () => {
    const f = fixture();
    const { root } = f.project("evidence");
    const sessionId = session(f, root);
    const request = { sessionId, kind: "test", reference: "suite" };
    const { evidence } = f.store.attachEvidence({ ...request, summary: "1 failed" } as never) as unknown as {
      evidence: { id: string };
    };
    f.store.setEvidenceVoid({ evidenceId: evidence.id, voided: true, reason: "Wrong count." });
    f.db.prepare("UPDATE evidence SET summary = ?").run("e".repeat(V));
    const { at } = f.db.prepare("SELECT voided_at AS at FROM evidence").get() as { at: string };
    f.store.attachEvidence({ ...request, summary: "2 failed", correctsVoidedAt: at } as never);
    expect(notes(f, "evidence.summary")).toMatchObject([{ previous: boundedText("e".repeat(V)), next: "2 failed" }]);
    roundTrip(f);
  });

  const LONG_RECORDS: ReadonlyArray<readonly [string, Record<string, string>]> = [
    ["quotes", { body: '"'.repeat(1_900_000) }],
    ["many tags", { tags_json: JSON.stringify(Array.from({ length: 60_000 }, (_, i) => `"${textOf("g", 20)}${i}`)) }],
  ];
  it.each(LONG_RECORDS.flatMap(([name, columns]) => IMPORT_PATHS.map((path) => ({ name, columns, path }))))(
    "edits, confirms and withdraws a Knowledge record of $name imported by $path",
    ({ columns, path }) => {
      const source = fixture();
      const { root } = source.project("knowledge");
      source.store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: "rule",
          kind: "gotcha",
          title: "Rule",
          body: "Body.",
          appliesTo: ["src/a.ts"],
        },
        "agent",
      );
      const bundle = source.store.exportProjectData(everyProject(source.store));
      Object.assign(bundle.tables.knowledge[0]!, columns);
      const store = new WorkIntelligenceStore(":memory:");
      const f = { store, db: (store as unknown as { db: Fixture["db"] }).db } as Fixture;
      try {
        importThrough(path, store, bundle);
        const { id: projectId } = f.db.prepare("SELECT id FROM projects").get() as { id: string };
        const { id: knowledgeId } = f.db.prepare("SELECT id FROM knowledge").get() as { id: string };
        store.updateProject(projectId, { status: "tracked" });
        roundTrip(f);
        const edited = store.updateKnowledge({ projectRoot: root, knowledgeId, title: "Renamed rule" }, "agent");
        expect(edited.outcome).toBe("knowledge_updated");
        expect(oracle(store.exportProjectData(everyProject(store))), path).toEqual([]);
        const stored = f.db.prepare("SELECT title, body, tags_json FROM knowledge").get();
        expect(stored).toMatchObject({ title: "Renamed rule", ...columns });
        const read = store.getKnowledgeHistory({ knowledgeId, projectRoot: root }) as KnowledgeHistoryQueryResult;
        const [change] = read.history.items;
        expect([change!.before!.title, change!.after?.title]).toEqual(["Rule", "Renamed rule"]);
        const since = new Date(Date.now() - 1_000).toISOString();
        store.updateKnowledge({ projectRoot: root, knowledgeId, confirm: true } as never, "agent");
        const { knowledgeService } = store as unknown as { knowledgeService: KnowledgeService };
        expect(knowledgeService.withdrawConfirmation(projectId, knowledgeId, since)).toMatchObject({ withdrawn: true });
        roundTrip(f);
      } finally {
        store.close();
      }
    },
    // About 11 s alone and 33 s on half of a core: this only catches a hang.
    90_000,
  );
});
