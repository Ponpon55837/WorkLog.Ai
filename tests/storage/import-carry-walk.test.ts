import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectDataRow } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { importThrough } from "../helpers/import-paths.js";

/** What the import does while it carries the hashes: rows read back, times spelled back, values the carrier pulls. */
const walk = vi.hoisted(() => ({
  events: [] as Array<{ kind: "hydrate"; length: number } | { kind: "spell" | "pull" }>,
}));

vi.mock("../../packages/storage/src/project-data-spill.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/storage/src/project-data-spill.js")>();
  return {
    ...original,
    hydrateRow: (row: ProjectDataRow) => {
      const full = original.hydrateRow(row);
      walk.events.push({ kind: "hydrate", length: JSON.stringify(full).length });
      return full;
    },
  };
});

vi.mock("../../packages/storage/src/project-data-stored-lists.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/storage/src/project-data-stored-lists.js")>();
  return {
    ...original,
    spelledBack: (...values: Parameters<typeof original.spelledBack>) => {
      walk.events.push({ kind: "spell" });
      return original.spelledBack(...values);
    },
  };
});

vi.mock("../../packages/storage/src/stored-time-hashes.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/storage/src/stored-time-hashes.js")>();
  return {
    ...original,
    carryTimeHashesOverRespelling: (
      ...[db, writtenIds, spelled]: Parameters<typeof original.carryTimeHashesOverRespelling>
    ) =>
      original.carryTimeHashesOverRespelling(db, writtenIds, {
        *[Symbol.iterator]() {
          const values = spelled[Symbol.iterator]();
          for (;;) {
            walk.events.push({ kind: "pull" });
            const next = values.next();
            if (next.done) return;
            yield next.value;
          }
        },
      }),
  };
});

const ROOT = resolve("/wi-fixture/import-carry-walk");
const SECTION_TEXT = "lorem ipsum ".repeat(2_000);
const stores: WorkIntelligenceStore[] = [];

function open(): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
}

/** The same instant spelled with +08:00. */
function offsetSpelling(instant: string): string {
  return `${new Date(Date.parse(instant) + 8 * 3_600_000).toISOString().slice(0, 23)}+08:00`;
}

/** `pages` pages of ten long sections, each page's creation time spelled +08:00; with a preference when `holder`. */
function file(pages: number, holder: boolean): ProjectDataExport {
  const { store } = open();
  const project = store.addProject("Synthetic", ROOT);
  store.updateProject(project.id, { status: "tracked" });
  for (let index = 0; index < pages; index += 1) {
    const slug = `custom-${index}`;
    store.requestKnowledgePageUpdate({ projectRoot: ROOT, slug, title: `Page ${index}`, question: `Q${index}?` });
    const read = store.getKnowledgePageContext({ projectRoot: ROOT, slug }) as { reviewToken: string };
    store.saveKnowledgePage({
      projectRoot: ROOT,
      slug,
      idempotencyKey: `page-${index}`,
      reviewToken: read.reviewToken,
      sections: [{ heading: "Lamp", content: "The lamp turns.", sourceSessionIds: [] }],
    });
  }
  if (holder) {
    store.requestKnowledgePageUpdate({ projectRoot: ROOT, slug: "custom-0" });
    const attention = store.getAttention();
    const item = attention.outcome === "attention" ? attention.items[0] : undefined;
    if (!item) throw new Error("Expected an Attention item.");
    store.updateAttentionPreference({
      projectId: project.id,
      kind: item.kind,
      sourceId: item.sourceId,
      sourceRevision: item.sourceRevision,
      expectedRevision: 0,
      action: "hide",
    });
  }
  const bundle = JSON.parse(JSON.stringify(store.exportProjectData({ type: "all" }))) as ProjectDataExport;
  expect(bundle.tables.attention_preferences).toHaveLength(holder ? 1 : 0);
  bundle.tables.knowledge_page_versions = [];
  for (const row of bundle.tables.knowledge_pages) {
    row.created_at = offsetSpelling(String(row.created_at));
    row.sections_json = JSON.stringify(
      Array.from({ length: 10 }, (_, index) => ({ heading: `H${index}`, content: SECTION_TEXT, sourceSessionIds: [] })),
    );
  }
  return bundle;
}

/**
 * The most text read back for spelling back and not yet handed to the carrier: a row read back counts from its first
 * spelled-back time until the carrier pulls the next value.
 */
function peakAlive(): number {
  let alive = 0;
  let peak = 0;
  let read = 0;
  let counted = true;
  for (const event of walk.events) {
    if (event.kind === "hydrate") {
      read = event.length;
      counted = false;
    } else if (event.kind === "pull") {
      alive = 0;
    } else if (!counted) {
      alive += read;
      counted = true;
      peak = Math.max(peak, alive);
    }
  }
  return peak;
}

function importStreamed(pages: number, holder: boolean) {
  const bundle = file(pages, holder);
  const { store, db } = open();
  // A hash the target already holds is not one the import carries.
  const other = store.addProject("Other", resolve("/wi-fixture/import-carry-walk-other"));
  store.updateProject(other.id, { status: "tracked" });
  db.prepare(
    `INSERT INTO attention_preferences (id, project_id, kind, source_id, source_revision, state, revision, updated_at)
     VALUES (?, ?, 'decision', 'x', 'r', 'hidden', 1, '2031-01-01T00:00:00.000Z')`,
  ).run(randomUUID(), other.id);
  walk.events.length = 0;
  expect(importThrough("stream", store, bundle).outcome).toBe("project_data_imported");
  return {
    spelled: walk.events.filter((event) => event.kind === "spell").length,
    pulled: walk.events.some((event) => event.kind === "pull"),
    peak: peakAlive(),
  };
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

describe("the import's hash carry walks the written rows once, lazily (#659 red team mfix M-b)", () => {
  it("spells nothing back when the import writes no holder row", () => {
    expect(importStreamed(4, false)).toEqual({ spelled: 0, pulled: false, peak: 0 });
  });

  it("keeps one row's text alive at a time, whatever the number of rows", () => {
    const few = importStreamed(3, true);
    const many = importStreamed(9, true);
    expect(few.spelled).toBe(3);
    expect(many.spelled).toBe(9);
    expect(few.peak).toBeGreaterThan(SECTION_TEXT.length * 10);
    expect(many.peak).toBe(few.peak);
  });
});
