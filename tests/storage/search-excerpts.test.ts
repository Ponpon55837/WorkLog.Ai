import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHUNKS_PER_DOCUMENT, splitEntries } from "../../packages/storage/src/search-entries.js";
import { SearchExcerpts } from "../../packages/storage/src/search-excerpts.js";
import { SearchRepository } from "../../packages/storage/src/search-repository.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { observeReads } from "../helpers/observe-reads.js";
import { indexSearch, rebuildSearch } from "../helpers/build-projections.js";
import { copyRows } from "../helpers/repro-fixture.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

let directory: string;
let store: WorkIntelligenceStore;
let root: string;

beforeEach(() => {
  directory = makeTemporaryDirectory("wi-search-excerpts-");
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

  it("is the section that matched while it stands at its place, and never the one now there", () => {
    const pears = "## Pears\nThe quince ripened.";
    const plums = "## Plums\nThe damson fell.";
    const id = finalize({ handoffContent: `${pears}\n${plums}` });
    const write = store.databaseHandle.prepare("UPDATE raw_snapshots SET content = ? WHERE session_id = ?");
    write.run(`${pears}\n## Apples\nA new section.`, id);
    expect(behind("quince")).toEqual([
      { excerpt: "## Pears The quince ripened.", section: "Pears", matchedIn: ["raw"] },
    ]);
    // Moved, gone, or the same words under another heading.
    for (const now of [`## Added\nA new section.\n${pears}`, plums, "## Apples\nThe quince ripened."]) {
      write.run(now, id);
      expect(behind("quince"), now).toEqual([{ excerpt: "", section: undefined, matchedIn: ["raw"] }]);
    }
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

  it("follows a record whose row was taken away and put back under its id, with a number of its own", () => {
    const id = finalize({ handoffContent: "## Pears\nThe quince ripened." });
    const db = store.databaseHandle;
    const numbers = () => ({
      session: db.prepare("SELECT walk_seq AS n FROM sessions WHERE id = ?").get(id),
      chunks: db.prepare(`SELECT DISTINCT rowid / ${CHUNKS_PER_DOCUMENT} AS n FROM search_fts`).all(),
      raw: db.prepare(`SELECT DISTINCT id / ${CHUNKS_PER_DOCUMENT} AS n FROM search_raw_chunks`).all(),
    });
    const before = numbers();
    const row = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Record<string, unknown>;
    db.exec("PRAGMA foreign_keys = OFF; BEGIN");
    db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    copyRows(db, "sessions", row)({});
    db.exec("COMMIT; PRAGMA foreign_keys = ON");
    indexSearch(db);
    const { session, chunks, raw } = numbers();
    expect(session).not.toEqual(before.session);
    expect([chunks, raw]).toEqual([[session], [session]]);
    for (const [q, excerpt] of [
      ["quince", "## Pears The quince ripened."],
      ["siphon", "The siphon was calibrated."],
    ]) {
      expect(store.recall({ q: q!, limit: 5 })).toMatchObject({ hits: [{ excerpt }] });
    }
  });
});

describe("the chunk a hit shows", () => {
  /** Sections without a word stand between the others: `* * *` is a rule, and one letter is no word. */
  const WORDLESS = ["* * *", "---", "x"];

  it("is the one that matched, with sections without a word before, between and after the others", () => {
    const names = ["Quince", "Damson", "Medlar"];
    const sections = names.map((name) => `## ${name}\nThe ${name.toLowerCase()} ripened.`);
    finalize({
      handoffContent: [WORDLESS[0], ...sections.map((text, at) => `${text}\n# -\n${WORDLESS[at]}`)].join("\n"),
    });
    for (const name of names) {
      const found = store.recall({ q: name, limit: 5 });
      expect(found).toMatchObject({
        hits: [{ excerpt: `## ${name} The ${name.toLowerCase()} ripened.`, section: name, matchedIn: ["raw"] }],
      });
    }
  });

  it("is the one that matched however far down its column it stands", () => {
    const names = Array.from({ length: 200 }, (_, at) => `section${at}`);
    finalize({ handoffContent: names.map((name) => `## ${name}\nThe ${name} ripened.`).join("\n") });
    for (const at of [0, 63, 64, 90, 127, 128, 199]) {
      expect(store.recall({ q: names[at]!, limit: 5 })).toMatchObject({
        hits: [{ excerpt: `## ${names[at]} The ${names[at]} ripened.`, section: names[at], matchedIn: ["raw"] }],
      });
    }
  });

  it("has the words of its own list when two lists of a work summary say the same", () => {
    const id = finalize({
      workSummary: {
        outcomes: ["Pruned the medlar."],
        scope: [],
        decisions: ["Pruned the medlar."],
        verification: [],
        nextSteps: [],
      },
    });
    const db = store.databaseHandle;
    const { chunks, walk_seq } = db.prepare("SELECT chunks, walk_seq FROM search_documents").get() as {
      chunks: Uint8Array;
      walk_seq: number;
    };
    const shown = new SearchExcerpts(db).document("session", id);
    const headings = splitEntries(chunks).flatMap((_, at) => {
      const chunk = shown.chunk(walk_seq * CHUNKS_PER_DOCUMENT + at);
      return chunk?.field === "workSummary" ? [chunk.heading] : [];
    });
    expect(headings).toEqual(["outcomes", "decisions"]);
  });

  it("is the verification list of a work summary that matched, and the list after it", () => {
    const workSummary = {
      outcomes: ["Pruned the medlar."],
      scope: [],
      decisions: [],
      verification: ["Weighed the damson."],
      nextSteps: ["Graft the quince."],
    };
    finalize({ workSummary });
    for (const [q, excerpt] of [
      ["damson", "Weighed the damson."],
      ["quince", "Graft the quince."],
    ]) {
      expect(store.recall({ q: q!, limit: 5 })).toMatchObject({ hits: [{ excerpt }] });
    }
  });
});

describe("the work of an excerpt", () => {
  /** The tables whose text the excerpts of a search read, one entry per statement run. */
  function textReads(q: string, limit: number) {
    const db = store.databaseHandle;
    const read: Array<{ sql: string; id: unknown }> = [];
    const spied = new Proxy(db, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name, target);
        if (name !== "prepare") return typeof value === "function" ? value.bind(target) : value;
        return (sql: string) => {
          const statement = target.prepare(sql);
          const column = /^SELECT (\w+) FROM (sessions|work_events|raw_snapshots|knowledge) WHERE/u.exec(sql);
          if (!column) return statement;
          const all = statement.all.bind(statement);
          return Object.assign(statement, {
            all: (id: string) => {
              read.push({ sql: `${column[2]}.${column[1]}`, id });
              return all(id);
            },
          });
        };
      },
    });
    const { hits } = new SearchRepository(spied, { readOnly: true }).recall({ q, limit });
    return { hits, read };
  }

  it("reads the column that matched and no other, once however many of its chunks are shown", () => {
    finalize({
      title: "Medlar",
      handoffContent: "## Siphon\nThe siphon ripened. ".concat("filler ".repeat(200)),
    });
    for (const key of ["other-0", "other-1", "other-2"]) {
      store.finalizeSession({ projectRoot: root, idempotencyKey: key, title: key, summary: "A siphon." });
    }
    indexSearch(store.databaseHandle);
    // Behind a title match stands the summary.
    expect(textReads("medlar", 5).read).toEqual([{ sql: "sessions.summary", id: expect.any(String) }]);
    expect(textReads("ripened", 5).read).toEqual([{ sql: "raw_snapshots.content", id: expect.any(String) }]);
    // No document that is not returned.
    const { hits, read } = textReads("siphon", 2);
    expect(hits).toHaveLength(2);
    expect(new Set(read.map(({ id }) => id))).toEqual(new Set(hits.map(({ id }) => id)));
  });

  it("reads what the hits show of their records in one statement per type, however many there are", () => {
    const source = finalize();
    for (const key of ["b", "c", "d"]) {
      store.finalizeSession({ projectRoot: root, idempotencyKey: key, title: key, summary: "A siphon." });
      store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `k-${key}`,
          kind: "gotcha",
          title: `Siphon ${key}`,
          body: "Prime it.",
          sessionId: source,
        },
        "agent",
      );
    }
    indexSearch(store.databaseHandle);
    const search = new SearchRepository(store.databaseHandle, { readOnly: true });
    const { result, reads } = observeReads(store.databaseHandle, () => search.recall({ q: "siphon", limit: 8 }));
    expect(result.hits.map(({ type }) => type).sort()).toEqual([
      ...Array(3).fill("knowledge"),
      ...Array(4).fill("session"),
    ]);
    expect(result.hits.every(({ projectName }) => projectName === "orchard")).toBe(true);
    // Each Knowledge record stands above the Session it was written from.
    expect(result.hits.at(-1)!.type).toBe("session");
    const titles = reads.filter(({ sql }) => /\bAS project_name\b/u.test(sql));
    expect(titles.map(({ rows }) => rows).sort()).toEqual([3, 4]);
    expect(reads.filter(({ sql }) => /\bk\.session_id\b/u.test(sql))).toHaveLength(1);
  });
});
