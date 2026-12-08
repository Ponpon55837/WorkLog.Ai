import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { readProjectDataImportBytes, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";

const TOKEN = `ghp_${"C".repeat(36)}`;
const OFFSET_SPELLING = "2026-01-01T08:00:00+08:00";
const ROOT = resolve("/wi-fixture/import-respelled-times");
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

function open(): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
}

/** An export whose page sections hold `content` in `sections` sections, each baseline spelled with an offset. */
function exportWithPage(content: string, sections = 1): ProjectDataExport {
  const { store } = open();
  const project = store.addProject("Synthetic respell", ROOT);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({
    projectRoot: ROOT,
    idempotencyKey: "session",
    title: "Synthetic session",
    summary: "Synthetic.",
    completedAt: "2031-03-01T00:00:00.000Z",
  });
  if (finalized.outcome !== "finalized") throw new Error("Expected a Session.");
  store.requestKnowledgePageUpdate({ projectRoot: ROOT, slug: "architecture" });
  const read = store.getKnowledgePageContext({ projectRoot: ROOT, slug: "architecture" }) as { reviewToken: string };
  store.saveKnowledgePage({
    projectRoot: ROOT,
    slug: "architecture",
    idempotencyKey: "page",
    reviewToken: read.reviewToken,
    sections: [{ heading: "Lamp", content: "The lamp turns.", sourceSessionIds: [finalized.session.id] }],
  });
  const bundle = JSON.parse(JSON.stringify(store.exportProjectData({ type: "all" }))) as ProjectDataExport;
  for (const row of [...bundle.tables.knowledge_pages, ...bundle.tables.knowledge_page_versions]) {
    if (typeof row.sections_json !== "string") continue;
    const sessionIds = (JSON.parse(row.sections_json) as Array<{ sourceSessionIds: string[] }>)[0]!.sourceSessionIds;
    row.sections_json = JSON.stringify(
      Array.from({ length: sections }, (_, index) => ({
        heading: `H${index}`,
        content,
        sourceSessionIds: sessionIds,
        sourcedThrough: OFFSET_SPELLING,
      })),
    );
  }
  return bundle;
}

/** A target that holds a stored hash (another tracked project's hidden Attention item), so the carry runs. */
function targetHoldingAHash(): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const target = open();
  const other = target.store.addProject("Other", resolve("/wi-fixture/import-respelled-other"));
  target.store.updateProject(other.id, { status: "tracked" });
  target.db
    .prepare(
      `INSERT INTO attention_preferences (id, project_id, kind, source_id, source_revision, state, revision, updated_at)
       VALUES (?, ?, 'decision', 'x', 'r', 'hidden', 1, '2031-01-01T00:00:00.000Z')`,
    )
    .run(randomUUID(), other.id);
  return target;
}

/** Every value written to a page's sections while `action` runs, the carry's spelled-back writes included. */
function sectionsWrites(db: DatabaseSync, action: () => void): string[] {
  const written: string[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (!/^UPDATE "?knowledge_pages"? SET "?sections_json"?/.test(sql)) return statement;
    const run = statement.run.bind(statement);
    statement.run = ((...values: Parameters<typeof run>) => {
      written.push(String(values[0]));
      return run(...values);
    }) as typeof run;
    return statement;
  }) as typeof db.prepare;
  try {
    action();
  } finally {
    db.prepare = prepare;
  }
  return written;
}

function streamed(bundle: ProjectDataExport) {
  const directory = mkdtempSync(join(tmpdir(), "wi-respelled-times-"));
  directories.push(directory);
  return readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle })), {
    envelope: "request",
    spillPath: join(directory, "import.spill"),
  });
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("the hash carry over an import's respelled times (#659 merge red team M-1, M-2, L-5)", () => {
  it.each(IMPORT_PATHS)(
    "spells back the masked stored text with the file's time spelling, never the file's text (%s)",
    (path) => {
      const bundle = exportWithPage(`Key ${TOKEN} found.`);
      const target = targetHoldingAHash();
      const written = sectionsWrites(target.db, () => {
        expect(importThrough(path, target.store, bundle).outcome).toBe("project_data_imported");
      });
      expect(written.length).toBeGreaterThan(0);
      for (const value of written) {
        expect(value).not.toContain(TOKEN);
        expect(value).toContain("[REDACTED:github_token]");
        expect(value).toContain(`"sourcedThrough":"${OFFSET_SPELLING}"`);
      }
    },
  );

  it("keeps the same characters for the stream's respelled times whatever the length of the page text", () => {
    const kept = (content: string) => {
      const input = streamed(exportWithPage(content, 10));
      try {
        expect(input.respelledTimes.size).toBeGreaterThan(0);
        return JSON.stringify([...input.respelledTimes]).length;
      } finally {
        input.dispose();
      }
    };
    expect(kept("lorem ipsum ".repeat(5_000))).toBe(kept("lorem"));
  });
});
