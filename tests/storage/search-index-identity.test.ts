import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildProjections, rebuildSearch } from "../helpers/build-projections.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { indexedChunks } from "../helpers/indexed-chunks.js";
import { searchPathRows } from "../helpers/search-path-rows.js";

/*
 * The whole index of one seeded history written through the product's writers, pinned: every chunk with its text, every
 * row of search_paths and every token occurrence of search_fts. Record ids are replaced by the order of creation and a chunk's
 * rowid by its position in its document, which is all that may differ between two runs. The clock is fixed, so dates
 * are part of what is pinned. A change here is a change of the index: it needs a new projection version.
 */
const PINNED = "8ae225a0382629339c0f509ddd3a5f63ec5c50f36fddb57d9faaa795d9ea1d42";

const base = mkdtempSync(join(tmpdir(), "wi-index-identity-"));

afterAll(() => {
  vi.useRealTimers();
  rmSync(base, { recursive: true, force: true });
});

/** A linear congruential generator: the same history on every run. */
function generator(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % bound;
  };
}

const WORDS = [
  "comb",
  "frame",
  "HTTPServer",
  "queenCell",
  "查詢索引",
  "蜂",
  "カタカナ",
  "エラー",
  "v1.7.36",
  "C++",
  "c#",
  "snake_case",
  "ＡＰＩ",
  "TypeError:",
  "的",
];
const PATHS = [
  "src/hive.ts",
  "src/Hive.ts",
  "SRC/HIVE.ts",
  "./src/frame/index.ts",
  "src\\frame\\Index.ts",
  "docs/蜂.md",
  "src/comb.ts:12",
  "lib/comb.ts#L4",
  "README.md",
];

function history(): { store: WorkIntelligenceStore; labels: Map<string, string> } {
  const next = generator(659);
  const pick = <T>(values: readonly T[]): T => values[next(values.length)]!;
  const text = (words: number) => Array.from({ length: 1 + next(words) }, () => pick(WORDS)).join(" ");
  const some = <T>(count: number, item: () => T): T[] => Array.from({ length: next(count) }, item);

  vi.useFakeTimers({ toFake: ["Date"] });
  let clock = Date.UTC(2026, 0, 1);
  const tick = () => vi.setSystemTime(new Date((clock += 60_000)));

  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Apiary", base);
  store.updateProject(project.id, { status: "tracked" });
  const labels = new Map<string, string>();
  const sessions: string[] = [];
  const knowledge: string[] = [];
  const shared = `# 交接\n\n${text(12)}\n\n## Next\n\n${text(8)}`;

  for (let step = 0; step < 90; step += 1) {
    tick();
    const kind = next(10);
    if (kind < 5 || sessions.length === 0) {
      let picked: string[];
      const long = next(8) === 0;
      const handoff =
        next(3) === 0 ? shared : `## ${text(3)}\n\n${text(long ? 1_500 : 20)}\n\n\`\`\`\n# fenced\n\`\`\``;
      const result = store.finalizeSession({
        projectRoot: base,
        idempotencyKey: `s${step}`,
        title: text(5),
        summary: long ? text(400) : text(20),
        workSummary: {
          outcomes: some(3, () => text(5)),
          scope: some(2, () => text(5)),
          decisions: some(3, () => text(6)),
          verification: some(2, () => text(4)),
          nextSteps: some(2, () => text(4)),
        },
        changedFiles: (picked =
          next(7) === 0 ? Array.from({ length: 25 }, (_, i) => `src/bulk/${i}.ts`) : some(5, () => pick(PATHS))),
        verification: { status: "passed", summary: text(3), gaps: [text(3)] },
        events: some(4, () => ({
          type: "execution" as const,
          summary: text(6),
          occurredAt: new Date(clock - next(3) * 1_000).toISOString(),
        })),
        ...(next(2) === 0 ? { handoffContent: handoff } : {}),
        ...(next(3) === 0 ? { git: { branch: pick(["main", "feature/蜂-comb", "fix/HTTPServer"]) } } : {}),
      });
      if (result.outcome !== "finalized") throw new Error(`finalize: ${result.outcome}`);
      // Windows' own writes keep one of two paths that differ only by case; the history holds them all, as an import does.
      const stored = result.session.changedFiles;
      const all = [...new Set(picked.map((path) => path.replaceAll("\\", "/").replace(/^\.\//, "")))];
      if (stored.length < all.length) {
        store.databaseHandle
          .prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?")
          .run(JSON.stringify(all), result.session.id);
      }
      sessions.push(result.session.id);
      labels.set(result.session.id, `s${step}`);
    } else if (kind < 7 || knowledge.length === 0) {
      const result = store.recordKnowledge(
        {
          projectRoot: base,
          idempotencyKey: `k${step}`,
          kind: "decision",
          title: text(5),
          body: text(next(8) === 0 ? 800 : 25),
          tags: some(4, () => pick(WORDS)),
          references: some(4, () => pick([...PATHS, "abcdef1234", "https://example.com/a.html", text(2)])),
        },
        "agent",
      );
      if (result.outcome !== "knowledge_recorded") throw new Error(`record: ${result.outcome}`);
      knowledge.push(result.knowledge.id);
      labels.set(result.knowledge.id, `k${step}`);
    } else if (kind === 7) {
      store.setSessionVoid({ sessionId: pick(sessions), voided: next(4) !== 0, reason: "synthetic" });
    } else if (kind === 8) {
      store.updateSessionTitle({ sessionId: pick(sessions), title: text(4) });
    } else {
      // No product writer stores JSON that does not parse; the triggers mark these rows as they do any other.
      const bad = pick(['{"outcomes":[', "not json", '{"a":1}', '["ok", 2, null]', ""]);
      store.databaseHandle.prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?").run(bad, pick(sessions));
      store.databaseHandle.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run(bad, pick(sessions));
      store.databaseHandle.prepare("UPDATE knowledge SET tags_json = ? WHERE id = ?").run(bad, pick(knowledge));
      store.databaseHandle.prepare("UPDATE knowledge SET references_json = ? WHERE id = ?").run(bad, pick(knowledge));
    }
    // Some documents are indexed one write at a time, others many at once.
    if (next(4) === 0) buildProjections(store);
  }
  buildProjections(store);
  return { store, labels };
}

/** Every row of the index with ids named by creation order, documents in that order and rows in insertion order. */
function dump(store: WorkIntelligenceStore, labels: Map<string, string>): unknown {
  const db = store.databaseHandle;
  db.exec("CREATE VIRTUAL TABLE temp.identity_vocab USING fts5vocab('main', 'search_fts', 'instance')");
  const label = (id: unknown) => {
    const found = labels.get(id as string);
    if (!found) throw new Error(`a row of an unknown document: ${String(id)}`);
    return found;
  };
  const position = new Map<number, string>();
  const count = new Map<string, number>();
  const chunks = (indexedChunks(db) as Array<Record<string, unknown>>)
    .map(({ id, doc_id, project_id, ...row }) => {
      const document = label(doc_id);
      const ordinal = count.get(document) ?? 0;
      count.set(document, ordinal + 1);
      position.set(id as number, `${document}#${ordinal}`);
      return { at: `${document}#${String(ordinal).padStart(4, "0")}`, projects: project_id ? 1 : 0, ...row };
    })
    .sort((left, right) => left.at.localeCompare(right.at, "en"));
  const paths = searchPathRows(db)
    .map(({ doc_type, doc_id, project_id, path, basename, weight, doc_date }) => ({
      document: label(doc_id),
      projects: project_id ? 1 : 0,
      doc_type,
      path,
      basename,
      weight,
      doc_date,
    }))
    .sort((left, right) => left.document.localeCompare(right.document, "en"));
  const tokens = (
    db.prepare("SELECT term, doc, col, offset FROM temp.identity_vocab").all() as Array<{
      term: string;
      doc: number;
      col: string;
      offset: number;
    }>
  )
    .map((row) => `${position.get(row.doc)} ${row.offset} ${row.term}`)
    .sort();
  db.exec("DROP TABLE temp.identity_vocab");
  return { chunks, paths, tokens };
}

describe("what the search index holds", () => {
  it("is the pinned rows and tokens for a seeded history, and the same after a rebuild", () => {
    const { store, labels } = history();
    try {
      const written = dump(store, labels) as { chunks: Array<{ field: string }>; paths: unknown[]; tokens: string[] };
      // The history reaches every indexed field, so the pin is not of a part.
      expect([...new Set(written.chunks.map((chunk) => chunk.field))].sort()).toEqual(
        [
          "body",
          "branch",
          "changedFiles",
          "event",
          "raw",
          "references",
          "summary",
          "tags",
          "title",
          "verificationGaps",
          "workSummary",
        ].sort(),
      );
      expect(written.paths.length).toBeGreaterThan(50);
      expect(createHash("sha256").update(JSON.stringify(written)).digest("hex")).toBe(PINNED);
      rebuildSearch(store.databaseHandle);
      expect(dump(store, labels)).toEqual(written);
    } finally {
      store.close();
    }
  });
});
