// Reproductions of the Phase 1 trust issues, written only against calls that exist on the base ref (3028c80a), so
// each one fails there on an assertion. They state what the fix promises; scripts/verify-issue-repros.mjs proves it.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Fixture {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  project: (name: string) => { id: string; root: string };
  finalize: (
    owner: { root: string },
    key: string,
    options: { completedAt: string; files: string[]; nextSteps?: string[] },
  ) => string;
}

function fixture(): Fixture {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-repro-"));
  directories.push(directory);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  return {
    store,
    db,
    project: (name) => {
      const root = join(directory, name);
      mkdirSync(root, { recursive: true });
      const record = store.addProject(`Repro ${name}`, root);
      store.updateProject(record.id, { status: "tracked" });
      return { id: record.id, root };
    },
    finalize: (owner, key, { completedAt, files, nextSteps = [] }) => {
      const result = store.finalizeSession({
        projectRoot: owner.root,
        idempotencyKey: key,
        title: `Session ${key}`,
        summary: `${key} summary.`,
        completedAt,
        workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps },
        changedFiles: files,
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(`Could not finalize ${key}.`);
      return result.session.id;
    },
  };
}

function copyRows(db: DatabaseSync, table: string, template: Record<string, unknown>) {
  const columns = Object.keys(template);
  const insert = db.prepare(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  return (change: Record<string, unknown>) => {
    const row = { ...template, ...change };
    insert.run(...(columns.map((column) => row[column]) as never[]));
  };
}

const at = (day: number, hour = 0) => new Date(Date.UTC(2026, 0, 1 + day, hour)).toISOString();

function partialOf(result: unknown): boolean {
  const completeness = (result as { completeness?: { partial?: boolean; unresumable?: unknown } } | undefined)
    ?.completeness;
  return completeness?.partial === true || completeness?.unresumable !== undefined;
}

function seedKnowledge(f: Fixture, total: number, widgetIsOldest: boolean) {
  const owner = f.project("knowledge");
  const session = f.finalize(owner, "k-0", { completedAt: at(10), files: ["src/seed.ts"] });
  const seeded = f.store.recordKnowledge({
    projectRoot: owner.root,
    idempotencyKey: "template",
    kind: "gotcha",
    title: "Template rule",
    body: "Template rule body.",
    appliesTo: ["src/template.ts"],
  });
  if (seeded.outcome !== "knowledge_recorded") throw new Error("Could not seed Knowledge.");
  const template = f.db.prepare("SELECT * FROM knowledge WHERE project_id = ?").get(owner.id) as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "knowledge", template);
  f.db.exec("BEGIN");
  for (let index = 0; index < total; index += 1) {
    const oldest = widgetIsOldest && index === 0;
    const stamp = oldest ? "2020-01-01T00:00:00.000Z" : new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString();
    add({
      id: `rk-${index}`,
      idempotency_key: `rk-${index}`,
      title: oldest ? "Widget registry refresh rule" : `Window rule ${index}`,
      body: oldest ? "Refresh the widget registry whenever the schema changes." : `Window rule body ${index}.`,
      created_at: stamp,
      updated_at: stamp,
      applies_to_json: JSON.stringify([oldest ? "src/special/widget.ts" : `src/other/file-${index}.ts`]),
      session_id: session,
    });
  }
  f.db.exec("COMMIT");
  return { owner, oldest: db0(f, "rk-0") };
}

function db0(f: Fixture, id: string) {
  return f.db.prepare("SELECT id, kind, title, body FROM knowledge WHERE id = ?").get(id) as {
    id: string;
    kind: string;
    title: string;
    body: string;
  };
}

describe("Phase 1 trust issue reproductions", () => {
  it("#655: lists every version of a page, not only the newest 50", () => {
    const f = fixture();
    const owner = f.project("versions");
    const session = f.finalize(owner, "v-0", { completedAt: at(1), files: ["src/page.ts"] });
    f.store.requestKnowledgePageUpdate({ projectRoot: owner.root, slug: "architecture" });
    const saved = f.store.saveKnowledgePage({
      projectRoot: owner.root,
      slug: "architecture",
      idempotencyKey: "page-1",
      sections: [{ heading: "Window", content: "Window page content.", sourceSessionIds: [session] }],
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
    const page = f.db.prepare("SELECT * FROM knowledge_pages WHERE project_id = ?").get(owner.id) as { id: string };
    const template = f.db.prepare("SELECT * FROM knowledge_page_versions WHERE page_id = ?").get(page.id) as Record<
      string,
      unknown
    >;
    const add = copyRows(f.db, "knowledge_page_versions", template);
    for (let version = 2; version <= 60; version += 1)
      add({ id: `rv-${version}`, page_id: page.id, version, idempotency_key: null, created_at: at(version) });
    f.db.prepare("UPDATE knowledge_pages SET version = 60 WHERE id = ?").run(page.id);
    const result = f.store.listKnowledgePageVersions(page.id);
    expect(result.outcome).not.toBe("not_found");
    const versions = (result as { versions: unknown[] }).versions;
    expect(versions).toHaveLength(60);
  });

  it("#653: select-all keeps the item that was pending when the list was first read", () => {
    const f = fixture();
    const owner = f.project("pending");
    f.finalize(owner, "o-0", { completedAt: at(1), files: ["src/a.ts"], nextSteps: ["Pending step 0"] });
    const template = f.db.prepare("SELECT * FROM outstanding_items WHERE project_id = ?").get(owner.id) as Record<
      string,
      unknown
    >;
    const add = copyRows(f.db, "outstanding_items", template);
    for (let index = 1; index < 120; index += 1)
      add({ id: `ro-${index}`, position: index, text: `Pending step ${index}`, status: "pending" });
    const seen: string[] = [];
    let injected: string | undefined;
    for (let page = 1; ; page += 1) {
      const result = f.store.listOutstandingItems({ projectId: owner.id, status: "pending", page, pageSize: 100 });
      if (result.outcome !== "outstanding_items") throw new Error("Unexpected list outcome.");
      if (page === 1) {
        injected = result.items[0]?.id;
        f.store.updateOutstandingItemStatus(injected!, "completed");
      }
      seen.push(...result.items.map((item) => item.id));
      if (!result.pageInfo.hasNext) break;
    }
    const stillPending = (
      f.db
        .prepare("SELECT id FROM outstanding_items WHERE project_id = ? AND status = 'pending'")
        .all(owner.id) as Array<{ id: string }>
    ).map((row) => row.id);
    expect(new Set(seen.filter((id) => id !== injected))).toEqual(new Set(stillPending));
    expect(stillPending).toHaveLength(119);
  });

  it("#651: a graph walk reaches every changed-file edge and the saved Session link", () => {
    const f = fixture();
    const owner = f.project("graph");
    const files = Array.from({ length: 18 }, (_, index) => `src/graph/file-${index}.ts`);
    const ids = Array.from({ length: 50 }, (_, index) =>
      f.finalize(owner, `g-${index}`, { completedAt: at(1, index), files }),
    );
    f.store.linkSessions({ sessionId: ids[1]!, relatedSessionId: ids[0]!, relation: "related", linked: true });
    const edges = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 400; page += 1) {
      const result = f.store.getGraph({ projectId: owner.id, pageSize: 180, cursor });
      if (result.outcome !== "graph") throw new Error("Unexpected graph outcome.");
      for (const edge of result.edges) edges.add(`${edge.kind}|${edge.from}|${edge.to}`);
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    const changed = [...edges].filter((edge) => edge.startsWith("changed_file|")).length;
    expect(changed).toBe(50 * 18);
    expect([...edges].some((edge) => edge.startsWith("session_link|"))).toBe(true);
  });

  it("#616: a path through the oldest Session of a busy project is found", () => {
    const f = fixture();
    const owner = f.project("path");
    f.finalize(owner, "p-relay", { completedAt: at(1), files: ["src/relay/x.ts", "src/relay/y.ts"] });
    const files = Array.from({ length: 18 }, (_, index) => `src/relay/file-${index}.ts`);
    for (let index = 0; index < 50; index += 1) f.finalize(owner, `p-${index}`, { completedAt: at(2, index), files });
    const result = f.store.getGraphPath({
      projectId: owner.id,
      from: `file:${owner.id}:src/relay/x.ts`,
      to: `file:${owner.id}:src/relay/y.ts`,
    });
    expect((result as { found?: boolean }).found).toBe(true);
  });

  it("#612: a Knowledge record outside the newest 2,000 is returned or the read says it is partial", () => {
    const f = fixture();
    const { owner } = seedKnowledge(f, 2001, true);
    const result = f.store.recall({ projectRoot: owner.root, paths: ["src/special/widget.ts"], limit: 8 });
    expect(result.outcome).not.toBe("not_found");
    const hits = (result as unknown as { hits: Array<{ type: string; id: string }> }).hits;
    const found = hits.some((hit) => hit.type === "knowledge" && hit.id === "rk-0");
    expect(found || partialOf(result)).toBe(true);
  });

  it("#551: the candidate overlap check finds the oldest duplicate or says it is partial", () => {
    const f = fixture();
    const { owner, oldest } = seedKnowledge(f, 1001, true);
    const request = f.store.requestKnowledgeCandidates(owner.root);
    if (request.outcome !== "knowledge_candidate_request") throw new Error("No candidate request.");
    const submitted = f.store.submitKnowledgeCandidates({
      requestId: request.request.id,
      candidates: [
        {
          sourceSessionId: request.request.sourceSessionIds![0]!,
          kind: oldest.kind as never,
          title: oldest.title,
          body: oldest.body,
          rationale: "Duplicate probe.",
        },
      ],
    });
    if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Candidates were not accepted.");
    const overlaps = submitted.candidates[0]?.overlaps ?? [];
    expect(
      overlaps.some((overlap) => overlap.id === oldest.id) ||
        partialOf(submitted.candidates[0]) ||
        partialOf(submitted),
    ).toBe(true);
  });

  it("#657: two projects that tie on every sort key list each hotspot once", () => {
    const f = fixture();
    for (const name of ["tie-a", "tie-b"]) {
      const owner = f.project(name);
      for (const hour of [10, 11])
        f.finalize(owner, `${name}-${hour}`, { completedAt: at(5, hour), files: ["src/tie/shared.ts"] });
    }
    const result = f.store.getHotspots({ limit: 20 });
    if (result.outcome !== "hotspots") throw new Error("Unexpected hotspot outcome.");
    const keys = result.items.map((item) => `${item.projectId}\n${item.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(2);
  });
});
