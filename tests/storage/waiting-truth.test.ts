import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classify, judge, type Projection } from "../../packages/storage/bench/equivalence/classify.mjs";
import {
  agentReviewTruth,
  attentionTruth,
  compactKnowledgeTruth,
  foundKnowledgeTruth,
  groupedAttentionTruth,
  knowledgeListTruth,
  unfocusedContextTruth,
} from "../../packages/storage/bench/equivalence/waiting-truth.mjs";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";

/** The columns the truth reads, and no other. */
const TABLES = `
  CREATE TABLE projects (id, name, root_path, status);
  CREATE TABLE sessions (id, project_id, completed_at, changed_files_json, voided_at,
    changed_files_confirmed DEFAULT 1, verification_json DEFAULT '{"status":"passed"}', receipt_revision DEFAULT 0);
  CREATE TABLE knowledge (id, project_id, session_id, created_at, updated_at, applies_to_json, supersedes_id,
    convention_confirmed_at, status DEFAULT 'active');
  CREATE TABLE knowledge_feedback (knowledge_id, session_id, kind, occurred_at);
  CREATE TABLE knowledge_candidates (project_id, session_id, status);
  CREATE TABLE knowledge_pages (id, slug, project_id, created_at, covered_through_completed_at,
    covered_through_session_id, reviewed_through_revision DEFAULT 0);
  CREATE TABLE knowledge_page_update_requests (page_id, answered_by);
  CREATE TABLE knowledge_page_versions (page_id, created_at);
  CREATE TABLE session_decisions (id, session_id, position, origin, review_status);
  CREATE TABLE outstanding_items (project_id, source_session_id, text, status, position);
  CREATE TABLE attention_preferences (state);
  CREATE TABLE report_synthesis_requests (status);
  CREATE TABLE metadata_backfill_requests (status);`;

let db: DatabaseSync;

const day = (number: number) => `2026-01-${String(number).padStart(2, "0")}T00:00:00.000Z`;

function insert(table: string, row: Record<string, string | number | null>) {
  const columns = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(
    ...Object.values(row),
  );
}

function session(number: number, files: string[], more: Record<string, string | number> = {}) {
  insert("sessions", {
    id: `s${number}`,
    project_id: "a",
    completed_at: day(number),
    changed_files_json: JSON.stringify(files),
    ...more,
  });
}

/** Knowledge number `edited` was edited on that day, all of it created on the first; `source` is its own Session. */
function knowledge(id: string, edited: number, entries: string[], source = "s1") {
  insert("knowledge", {
    id,
    project_id: "a",
    session_id: source,
    created_at: day(1),
    updated_at: day(edited),
    applies_to_json: JSON.stringify(entries),
  });
}

const report = (id: string, kind: "confirmed" | "contradicted", source: string | null, at = day(28)) =>
  insert("knowledge_feedback", { knowledge_id: id, session_id: source, kind, occurred_at: at });

const page = (id: string, created: number, covered: number, reviewed = 0) =>
  insert("knowledge_pages", {
    id,
    slug: `${id}-slug`,
    project_id: "a",
    created_at: day(created),
    covered_through_completed_at: day(covered),
    covered_through_session_id: `s${covered}`,
    reviewed_through_revision: reviewed,
  });

const decision = (id: string, source: string, position: number, origin = "agent_autonomous") =>
  insert("session_decisions", { id, session_id: source, position, origin, review_status: "pending" });

const candidate = (source: string | null, status = "proposed") =>
  insert("knowledge_candidates", { project_id: "a", session_id: source, status });

const item = (source: string, text: string, position: number, status = "pending") =>
  insert("outstanding_items", { project_id: "a", source_session_id: source, text, status, position });

const names = (kind: string, ...ids: string[]) => ids.map((id) => JSON.stringify([kind, "a", id]));

/** What `branch` counts of the classes no ledger entry can allow, where the base build answered as the truth does. */
function forbidden(truth: Projection, branch: Partial<Projection>, base: Projection = truth): string[] {
  const counts = classify({ base, branch: { ...truth, ...branch }, truth, compare: "sequence" });
  return judge({ counts, real: true }).problems.filter((problem: string) => problem.startsWith("forbidden:"));
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec(TABLES);
  insert("projects", { id: "a", name: "Alpha", root_path: canonicalizeProjectRoot("/w/alpha"), status: "tracked" });
  insert("projects", { id: "z", name: "Zulu", root_path: canonicalizeProjectRoot("/w/zulu"), status: "ignored" });
  session(1, ["src/a.ts"]);
  session(2, ["src/b.ts"], { changed_files_confirmed: 0 });
  session(3, ["SRC\\a.ts", "alpha/docs/deep/x.md"]);
  session(4, ["src/a.ts"], { voided_at: day(5) });
  session(5, ["src/a.ts", ...Array.from({ length: 20 }, (_, index) => `many/${index}.ts`)]);
  session(6, ["lib/c.ts"]);
  session(7, ["src/a.ts"], { id: "s-ignored", project_id: "z" });

  knowledge("k-plain", 1, ["src/a.ts"]);
  knowledge("k-glob", 2, ["docs/**/*.md"]);
  knowledge("k-own", 3, ["lib/c.ts"], "s6");
  knowledge("k-confirmed", 4, ["src/a.ts"]);
  report("k-confirmed", "confirmed", "s3");
  knowledge("k-person", 5, ["src/a.ts"]);
  report("k-person", "confirmed", null, day(4));
  // Changed later too: a doubted one is one reminder, not two.
  knowledge("k-doubt", 6, ["lib/c.ts"]);
  report("k-doubt", "confirmed", "s2");
  report("k-doubt", "contradicted", "s3");
  knowledge("k-settled", 7, []);
  report("k-settled", "contradicted", "s2");
  report("k-settled", "confirmed", "s3");
  knowledge("k-both", 8, []);
  report("k-both", "confirmed", "s3");
  report("k-both", "contradicted", "s3");
  knowledge("k-voided", 9, []);
  report("k-voided", "contradicted", "s4");
  knowledge("k-old", 10, ["src/a.ts"]);
  db.exec("UPDATE knowledge SET status = 'superseded' WHERE id = 'k-old'");

  decision("d-first", "s1", 0);
  decision("d-second", "s2", 0);
  decision("d-third", "s2", 1);
  decision("d-voided", "s4", 0);
  decision("d-person", "s3", 0, "user_confirmed");
  candidate("s1");
  candidate("s4");
  // Its Session was deleted: nobody took back what it said.
  candidate(null);
  candidate("s1", "rejected");
  page("p-waits", 1, 2);
  page("p-covered", 1, 3);
  item("s1", "old", 0);
  item("s3", "one", 0);
  item("s3", "two", 1);
  item("s3", "done", 2, "completed");
  item("s4", "voided", 0);
});

afterEach(() => db.close());

/** The reminders of the world above, written by hand in the order docs/rest-api.md gives. */
const REMINDERS = [
  ...names("knowledge", "k-doubt", "k-both"),
  ...names("decision", "d-second", "d-third", "d-first"),
  ...names("knowledge", "k-plain", "k-glob"),
  ...names("metadata", "a"),
  ...names("knowledge_page", "p-waits"),
  ...names("outstanding", "a"),
];

describe("what stands for and against a Knowledge", () => {
  it("lists the last edited first, with the last confirmation, the doubt and the newest change of each", () => {
    const truth = knowledgeListTruth(db, { projectId: "a" });
    const edited = [
      "k-voided",
      "k-both",
      "k-settled",
      "k-doubt",
      "k-person",
      "k-confirmed",
      "k-own",
      "k-glob",
      "k-plain",
    ];
    expect(truth).toEqual({
      ids: [
        ...edited,
        `contradicted:k-both|s3|${day(3)}`,
        `confirmed:k-settled|s3|${day(3)}`,
        `confirmed:k-doubt|s2|${day(2)}`,
        `contradicted:k-doubt|s3|${day(3)}`,
        `changed:k-doubt|s6|${day(6)}`,
        `confirmed:k-person||${day(4)}`,
        `confirmed:k-confirmed|s3|${day(3)}`,
        `changed:k-glob|s3|${day(3)}`,
        `changed:k-plain|s3|${day(3)}`,
      ],
      ordered: true,
      facts: { total: 9 },
    });
    expect(foundKnowledgeTruth(db, { projectId: "a", knowledgeId: "k-doubt" }).ids).toEqual([
      "k-doubt",
      `confirmed:k-doubt|s2|${day(2)}`,
      `contradicted:k-doubt|s3|${day(3)}`,
      `changed:k-doubt|s6|${day(6)}`,
    ]);
  });

  it("names the newest of several later changes, and takes a file for the folder or the end an entry names", () => {
    session(8, ["pkg/src/a.ts"]);
    knowledge("k-folder", 11, ["pkg"]);
    knowledge("k-several", 12, ["docs", "**/a.ts", "lib/c.ts"]);
    const changes = knowledgeListTruth(db, { projectId: "a" }).ids.filter((id) => id.startsWith("changed:"));
    expect(changes).toEqual([
      `changed:k-several|s8|${day(8)}`,
      `changed:k-folder|s8|${day(8)}`,
      `changed:k-doubt|s6|${day(6)}`,
      `changed:k-person|s8|${day(8)}`,
      `changed:k-confirmed|s8|${day(8)}`,
      `changed:k-glob|s3|${day(3)}`,
      `changed:k-plain|s8|${day(8)}`,
    ]);
  });

  it("doubts a record whose own Session is voided unless a confirmation counts or it is a convention", () => {
    for (const id of ["k-left", "k-used", "k-mark", "k-against"]) knowledge(id, 11, [], "s4");
    report("k-left", "confirmed", "s4");
    report("k-used", "confirmed", "s3");
    report("k-against", "contradicted", "s3");
    db.exec(`UPDATE knowledge SET convention_confirmed_at = '${day(6)}' WHERE id = 'k-mark'`);
    const sourced = new Set(["k-left", "k-used", "k-mark", "k-against"]);
    expect(
      knowledgeListTruth(db, { projectId: "a" })
        .ids.filter((mark) => mark.includes(":") && sourced.has(mark.slice(mark.indexOf(":") + 1, mark.indexOf("|"))))
        .sort(),
    ).toEqual([
      `confirmed:k-used|s3|${day(3)}`,
      `contradicted:k-against|s3|${day(3)}`,
      `source_voided:k-left|s4|${day(5)}`,
    ]);
  });

  it("counts the doubted ones of the first records only", () => {
    expect(compactKnowledgeTruth(db, { id: "a" }, 3)).toMatchObject({
      ids: ["k-voided", "k-both", "k-settled"],
      facts: { needsReview: 1 },
    });
    expect(compactKnowledgeTruth(db, { id: "a" }, 20).facts).toEqual({ needsReview: 2 });
  });

  it("goes red for a missing mark, one of another Session, one too many and a swap", () => {
    const truth = knowledgeListTruth(db, { projectId: "a" });
    const mark = `contradicted:k-doubt|s3|${day(3)}`;
    expect(forbidden(truth, {})).toEqual([]);
    expect(forbidden(truth, { ids: truth.ids.filter((id) => id !== mark) })).toEqual(["forbidden:new_dropped"]);
    expect(
      forbidden(truth, { ids: truth.ids.map((id) => (id === mark ? `contradicted:k-doubt|s2|${day(2)}` : id)) }),
    ).toEqual(["forbidden:new_dropped", "forbidden:new_extra"]);
    expect(forbidden(truth, { ids: [...truth.ids, `changed:k-own|s6|${day(6)}`] })).toEqual(["forbidden:new_extra"]);
    const [first, second, ...rest] = truth.ids;
    expect(forbidden(truth, { ids: [second!, first!, ...rest] })).toEqual(["forbidden:order_changed"]);
    const compact = compactKnowledgeTruth(db, { id: "a" }, 20);
    expect(forbidden(compact, { facts: { needsReview: 1 } })).toEqual(["forbidden:fact_wrong"]);
  });
});

describe("the reminders", () => {
  const lists = [
    ...["decision", "knowledge", "knowledge_page"].map((kind) => ({ kind, projectId: "a" })),
    ...["outstanding", "metadata"].map((kind) => ({ kind })),
  ];

  it("are listed by reason, then the newest first, and once in the row of their kind, reason and project", () => {
    expect(attentionTruth(db, { lists })).toEqual({
      ids: [
        ...names("decision", "d-second", "d-third", "d-first"),
        ...names("knowledge", "k-doubt", "k-both", "k-plain", "k-glob"),
        ...names("knowledge_page", "p-waits"),
        ...names("outstanding", "a"),
        ...names("metadata", "a"),
      ],
      ordered: true,
      facts: { total: 10 },
    });
    expect(groupedAttentionTruth(db)).toEqual({
      ids: [
        JSON.stringify(["knowledge:review:a", 2, REMINDERS.slice(0, 2)]),
        JSON.stringify(["decision:pending:a", 3, REMINDERS.slice(2, 5)]),
        JSON.stringify(["knowledge:stale:a", 2, REMINDERS.slice(5, 7)]),
        ...REMINDERS.slice(7),
      ],
      ordered: true,
      facts: { total: 10, reminders: 10 },
    });
  });

  it("show the first three of a row and count the rest", () => {
    decision("d-fourth", "s2", 2);
    expect(groupedAttentionTruth(db).ids[1]).toBe(
      JSON.stringify(["decision:pending:a", 4, names("decision", "d-second", "d-third", "d-fourth")]),
    );
  });

  it("go red for a reminder in no row, a wrong count, one row twice and another order", () => {
    const truth = groupedAttentionTruth(db);
    const [review, decisions, ...rest] = truth.ids;
    expect(forbidden(truth, {})).toEqual([]);
    expect(forbidden(truth, { ids: [review!, ...rest], facts: { total: 10, reminders: 7 } })).toEqual([
      "forbidden:new_dropped",
      "forbidden:fact_wrong",
    ]);
    const short = JSON.stringify(["decision:pending:a", 2, REMINDERS.slice(2, 5)]);
    expect(forbidden(truth, { ids: [review!, short, ...rest] })).toEqual([
      "forbidden:new_dropped",
      "forbidden:new_extra",
    ]);
    expect(forbidden(truth, { ids: [...truth.ids, review!] })).toEqual(["forbidden:new_duplicated"]);
    expect(forbidden(truth, { ids: [decisions!, review!, ...rest] })).toEqual(["forbidden:order_changed"]);
    const single = attentionTruth(db, { lists });
    expect(forbidden(single, { ids: single.ids.slice(1) })).toEqual(["forbidden:new_dropped"]);
  });

  it.each([
    ["a request that is not finished", "INSERT INTO report_synthesis_requests VALUES ('pending')"],
    ["a request that is not finished", "INSERT INTO metadata_backfill_requests VALUES ('failed')"],
    ["a reminder put away", "INSERT INTO attention_preferences VALUES ('snoozed')"],
    ["a Knowledge replaced twice", "UPDATE knowledge SET supersedes_id = 'k-old' WHERE id IN ('k-own', 'k-glob')"],
    [
      "a page a person asked to update",
      "INSERT INTO knowledge_page_update_requests SELECT id, NULL FROM knowledge_pages",
    ],
    [
      "a page a person asked to update",
      `DROP TABLE knowledge_page_update_requests;
       ALTER TABLE knowledge_pages ADD COLUMN update_requested_at DEFAULT '2026-01-01T00:00:00.000Z'`,
    ],
  ])("are refused for %s, which the truth does not cover (%s)", (what, change) => {
    db.exec(change);
    expect(() => groupedAttentionTruth(db)).toThrow(what);
  });

  it("are refused where late arrivals decide whether a page waits", () => {
    db.exec("UPDATE sessions SET receipt_revision = 1 WHERE id = 's1'");
    expect(() => groupedAttentionTruth(db)).toThrow("late arrivals decide");
  });

  it("are what the counts of the Agent review add up", () => {
    expect(agentReviewTruth(db)).toEqual({ ids: ["a"], facts: { decisions: 3, candidates: 2, knowledge: 4 } });
    const truth = agentReviewTruth(db);
    expect(forbidden(truth, { facts: { ...truth.facts, knowledge: 2 } })).toEqual(["forbidden:fact_wrong"]);
  });
});

describe("a context without a focus", () => {
  it("asks for the pages not saved for longest first, ten at most, and counts all that wait", () => {
    for (let number = 1; number <= 12; number += 1) page(`p${number}`, 1, 1);
    // Saved again since: a page's last version is its time, so the first two come last.
    for (const [id, at] of [
      ["p1", 20],
      ["p2", 19],
    ] as const)
      insert("knowledge_page_versions", { page_id: id, created_at: day(at) });
    const truth = unfocusedContextTruth(db, { projectId: "a" });
    expect(truth).toMatchObject({ ordered: true, covers: ["waiting", "items"], facts: { waiting: 13 } });
    expect(truth.ids).toEqual([
      ...["p-waits", "p10", "p11", "p12", "p3", "p4", "p5", "p6", "p7", "p8"].map((id) => `p:${id}-slug`),
      "o:s3|one",
      "o:s3|two",
      "o:s1|old",
    ]);
  });

  it("goes red for another page, another order and a wrong count, but leaves other sections to the two builds", () => {
    const truth = unfocusedContextTruth(db, { projectId: "a" });
    const sections = ["waiting", "items", "items", "items", "recentSessions"];
    const answer = { ids: [...truth.ids, "recentSessions:s6"], sections, facts: truth.facts };
    const red = (branch: Partial<Projection>) => forbidden(truth, { ...answer, ...branch }, answer);
    const [first, one, two, old, recent] = answer.ids;
    expect(red({})).toEqual([]);
    expect(red({ ids: ["p:other", one!, two!, old!, recent!] })).toEqual([
      "forbidden:new_dropped",
      "forbidden:new_extra",
    ]);
    expect(red({ ids: [first!, two!, one!, old!, recent!] })).toEqual(["forbidden:order_changed"]);
    expect(red({ facts: { waiting: 2 } })).toEqual(["forbidden:fact_wrong"]);
    expect(red({ ids: truth.ids, sections: sections.slice(0, 4) })).toEqual(["forbidden:new_dropped"]);
  });
});
