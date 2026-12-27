import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SearchRepository } from "../../packages/storage/src/search-repository.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { indexSearch, rebuildSearch } from "../helpers/build-projections.js";

let directory: string;
let store: WorkIntelligenceStore;
let root: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "wi-search-excerpts-"));
  root = join(directory, "orchard");
  store = new WorkIntelligenceStore(join(directory, "work-intelligence.sqlite"));
  store.updateProject(store.addProject("orchard", root).id, { status: "tracked" });
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function finalize(extra: Record<string, unknown> = {}): string {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "one",
    title: "Orchard comb",
    summary: "The siphon was calibrated.",
    ...extra,
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  indexSearch(store.databaseHandle);
  return result.session.id;
}

/** What a process that may not write answers: the facts are newer than the index and stay so. */
function behind(q: string) {
  const answer = new SearchRepository(store.databaseHandle, { readOnly: true }).recall({ q, limit: 5 });
  expect(answer.completeness).toMatchObject({ state: "pending", reason: "behind" });
  return answer.hits.map(({ excerpt, section, matchedIn }) => ({ excerpt, section, matchedIn }));
}

describe("the excerpt of a hit the index has not caught up with", () => {
  it("is nothing when its text was corrected: neither the old text nor the new", () => {
    const id = finalize();
    store.databaseHandle.prepare("UPDATE sessions SET summary = 'The valve was replaced.' WHERE id = ?").run(id);
    expect(behind("siphon")).toEqual([{ excerpt: "", section: undefined, matchedIn: ["summary"] }]);
    // No chunk matched by its text stands behind a title match, so the summary would be shown: it is not the one indexed.
    expect(behind("comb")).toEqual([{ excerpt: "", section: undefined, matchedIn: ["title"] }]);
  });

  it("is the text that matched when another part of the record changed", () => {
    const id = finalize();
    store.databaseHandle.prepare("UPDATE sessions SET title = 'Renamed' WHERE id = ?").run(id);
    expect(behind("siphon")).toEqual([
      { excerpt: "The siphon was calibrated.", section: undefined, matchedIn: ["summary"] },
    ]);
  });

  it("is the section that matched, not the one now at its place", () => {
    const id = finalize({ handoffContent: "## Pears\nThe quince ripened.\n## Plums\nThe damson fell." });
    const write = store.databaseHandle.prepare("UPDATE raw_snapshots SET content = ? WHERE session_id = ?");
    write.run("## Added\nA new section.\n## Pears\nThe quince ripened.\n## Plums\nThe damson fell.", id);
    expect(behind("quince")).toEqual([
      { excerpt: "## Pears The quince ripened.", section: "Pears", matchedIn: ["raw"] },
    ]);
    write.run("## Plums\nThe damson fell.", id);
    expect(behind("quince")).toEqual([{ excerpt: "", section: undefined, matchedIn: ["raw"] }]);
    // The same words under another heading are another section.
    write.run("## Apples\nThe damson fell.", id);
    expect(behind("damson")).toEqual([{ excerpt: "", section: undefined, matchedIn: ["raw"] }]);
  });

  it("is the title of a record found by its path that has no summary", () => {
    const id = finalize({ changedFiles: ["src/comb.ts"] });
    store.databaseHandle.prepare("UPDATE sessions SET summary = '' WHERE id = ?").run(id);
    expect(store.recall({ paths: ["src/comb.ts"] })).toMatchObject({ hits: [{ excerpt: "Orchard comb" }] });
  });

  it("belongs to no hit when the record was voided, deleted or moved to another project", () => {
    const id = finalize();
    const db = store.databaseHandle;
    const undone = (sql: string, value: string) => {
      db.exec("SAVEPOINT change");
      db.prepare(sql).run(value, id);
      const hits = new SearchRepository(db, { readOnly: true }).recall({ q: "siphon", limit: 5 }).hits;
      db.exec("ROLLBACK TO change; RELEASE change");
      return hits;
    };
    const other = store.addProject("vineyard", join(directory, "vineyard")).id;
    expect(undone("UPDATE sessions SET voided_at = ? WHERE id = ?", "2026-01-01T00:00:00.000Z")).toEqual([]);
    expect(undone("UPDATE sessions SET project_id = ? WHERE id = ?", other)).toEqual([]);
  });
});

describe("an index caught up after a text changed and changed back", () => {
  it.each([
    ["The worklog closed.", "The workLog closed.", "log"],
    ["The siphon was calibrated.", "The valve was replaced.", "valve"],
  ])("holds what a rebuild holds and answers by the text of now: %s / %s", (first, second, word) => {
    const id = finalize({ summary: first });
    const db = store.databaseHandle;
    const index = () => [
      db.prepare("SELECT * FROM search_documents").all(),
      db.prepare("SELECT * FROM search_terms ORDER BY term, doc, offset").all(),
    ];
    db.exec("CREATE VIRTUAL TABLE temp.search_terms USING fts5vocab(main, search_fts, instance)");
    const states = [first, second, first].map((summary) => {
      db.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(summary, id);
      indexSearch(db);
      const caughtUp = index();
      db.prepare("UPDATE sessions SET summary = summary WHERE id = ?").run(id);
      indexSearch(db);
      expect(index()).toEqual(caughtUp);
      rebuildSearch(db);
      expect(index()).toEqual(caughtUp);
      const found = store.recall({ q: word, limit: 5 });
      if (found.outcome !== "recall") throw new Error(found.outcome);
      return { hits: found.hits.map((hit) => hit.excerpt), caughtUp };
    });
    expect(states.map((state) => state.hits)).toEqual([[], [second], []]);
    expect(states[2]!.caughtUp).toEqual(states[0]!.caughtUp);
  });
});

describe("the work of an excerpt", () => {
  it("reads the facts of a document once, however many of its chunks are shown, and of no document not returned", () => {
    finalize({ handoffContent: "## Siphon\nThe siphon ripened. ".concat("filler ".repeat(200)) });
    const others = Array.from({ length: 6 }, (_, index) => `other-${index}`);
    for (const key of others) {
      store.finalizeSession({ projectRoot: root, idempotencyKey: key, title: key, summary: "A siphon." });
    }
    indexSearch(store.databaseHandle);
    const db = store.databaseHandle;
    const read: unknown[] = [];
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      const statement = prepare(sql);
      if (!/\bFROM raw_snapshots\b/u.test(sql)) return statement;
      const all = statement.all.bind(statement);
      return Object.assign(statement, {
        all: (id: string) => {
          read.push(id);
          return all(id);
        },
      });
    };
    const found = store.recall({ q: "siphon", limit: 2 });
    if (found.outcome !== "recall") throw new Error(found.outcome);
    expect(found.hits).toHaveLength(2);
    expect(read).toEqual(found.hits.map((hit) => hit.id));
  });
});
