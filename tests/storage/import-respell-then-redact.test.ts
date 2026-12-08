import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TIME_JSON_FIELDS, type ProjectDataExport, type ProjectDataRow } from "../../packages/core/src/index.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { redactRow } from "../../packages/storage/src/project-data-export.js";
import { importedRow, spelledBack } from "../../packages/storage/src/project-data-stored-lists.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";

// #659 mcp-a round 8 (red team round 8 N-2): the import's row pipeline runs in one order, on both paths: stored times
// respelled, then redaction to its fixed point, then the stored-value checks on the row to store. Before round 8 the
// whole-file path redacted first; respelling a page's `sections_json` then re-serialized it and turned a JSON-escaped
// token (`gh\u0070_…`) into plain `ghp_…` after redaction had looked, so it was stored unmasked.
//
// Since #675 (1.7.29) the JSON masker reads escapes itself, so the real masker no longer shows the order. This file
// masks a page's sections as plain text (the masker before #675, which reads the text as written), so a pipeline that
// redacts before it respells stores the token and these tests fail; the order is what they pin. Synthetic data only.
vi.mock("../../packages/storage/src/project-data-export.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../packages/storage/src/project-data-export.js")>();
  const { combineRedactionSummaries, redactText } = await import("../../packages/storage/src/secret-redaction.js");
  return {
    ...actual,
    redactRow: ((...args: Parameters<typeof actual.redactRow>) => {
      const [table, row, diagrams] = args;
      if (table !== "knowledge_pages" || typeof row.sections_json !== "string") return actual.redactRow(...args);
      const { sections_json: sections, ...rest } = row;
      const others = actual.redactRow(table, rest, diagrams);
      const text = redactText(sections);
      const redacted =
        others.row === rest && text.value === sections ? row : { ...others.row, sections_json: text.value };
      return { row: redacted, redactions: combineRedactionSummaries(others.redactions, text.redactions) };
    }) as typeof actual.redactRow,
  };
});

const TOKEN = `ghp_${"C".repeat(36)}`;
const ESCAPED_TOKEN = `gh\\u0070_${"C".repeat(36)}`;
const ROOT = resolve("/wi-fixture/respell-then-redact");
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function open(): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
}

/** A page's sections as a file can spell them: the token JSON-escaped, the baseline with an offset. */
function sectionsText(sourcedThrough: string, content = ESCAPED_TOKEN): string {
  return `[{"heading":"Lamp","content":"${content}","sourceSessionIds":["s"],"sourcedThrough":"${sourcedThrough}"}]`;
}

function pageRow(sections: string): ProjectDataRow {
  return { id: "page", project_id: "project", slug: "architecture", sections_json: sections, version: 1 };
}

function exportWithPage(): ProjectDataExport {
  const { store } = open();
  const project = store.addProject("Synthetic respell", ROOT);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({
    projectRoot: ROOT,
    idempotencyKey: "session",
    title: "Synthetic session",
    summary: "Synthetic.",
    completedAt: "2031-03-01T00:00:00.000Z",
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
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
  return store.exportProjectData({ type: "all" });
}

describe("the import respells stored times before it redacts (#659 mcp-a round 8, N-2)", () => {
  it("masks a token the respelling unescapes, and stores a redaction fixed point", () => {
    const imported = importedRow("knowledge_pages", pageRow(sectionsText("2026-01-01T08:00:00+08:00")), 0);
    if (imported.issue) throw new Error(imported.issue.message);
    const stored = String(imported.row.sections_json);
    expect(stored).toContain('"sourcedThrough":"2026-01-01T00:00:00.000Z"');
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain("\\u0070");
    expect(imported.redactions.byKind.github_token).toBe(1);
    expect(imported.instantsRewritten).toBe(1);
    // Redaction ran on the respelled text: redacting the stored row again changes nothing.
    expect(redactRow("knowledge_pages", imported.row, redactArchitectureDiagramSource).row).toBe(imported.row);
    expect(imported.respelled).toEqual([
      { column: "sections_json", field: TIME_JSON_FIELDS[0], elements: [[0, "2026-01-01T08:00:00+08:00"]] },
    ]);
    expect(spelledBack(imported.respelled[0]!, stored)).toBe(
      stored.replace("2026-01-01T00:00:00.000Z", "2026-01-01T08:00:00+08:00"),
    );
  });

  it("checks the 2,000,000-character bound on the respelled, redacted text", () => {
    // Under the bound as the file spells it; each respelled baseline gains seven characters (`:00.000`).
    const section = `{"heading":"h","content":"c","sourceSessionIds":[],"sourcedThrough":"2026-01-01T00:00Z"}`;
    const sections = `[${Array.from({ length: Math.floor(1_999_000 / (section.length + 1)) }, () => section).join(",")}]`;
    expect(sections.length).toBeLessThan(2_000_000);
    const imported = importedRow("knowledge_pages", pageRow(sections), 0);
    expect(imported.issue?.message).toContain("2,000,000");
  });

  it("stores the token masked on both import paths", () => {
    const bundle = exportWithPage();
    const page = bundle.tables.knowledge_pages.find((row) => Number(row.version) > 0)!;
    const [section] = JSON.parse(String(page.sections_json)) as Array<{ sourceSessionIds: string[] }>;
    page.sections_json = sectionsText("2026-01-01T08:00:00+08:00").replace(
      '["s"]',
      JSON.stringify(section!.sourceSessionIds),
    );
    for (const path of IMPORT_PATHS) {
      const target = open();
      expect(importThrough(path, target.store, bundle).outcome, path).toBe("project_data_imported");
      const { sections_json: stored } = target.db
        .prepare("SELECT sections_json FROM knowledge_pages WHERE id = ?")
        .get(String(page.id)) as { sections_json: string };
      expect(stored, path).not.toContain(TOKEN);
      expect(stored, path).not.toContain("\\u0070");
      expect(stored, path).toContain('"sourcedThrough":"2026-01-01T00:00:00.000Z"');
    }
  });
});
