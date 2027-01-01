// A list that is cut says how many there are (#659, 2-L5): read from the types of the answers, then from the answers at
// each registered limit.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { WINDOW_REGISTRY } from "../../packages/storage/src/query/window-registry.js";
import { buildProjections } from "../helpers/build-projections.js";
import { at, copyRows, fixture } from "../helpers/repro-fixture.js";
import { packageProgram, responseLists, type ResponseLists } from "../helpers/response-lists.js";
import named from "./fixtures/response-lists-without-total.json" with { type: "json" };

const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));

type Named = Pick<typeof named, "whole"> & { countedBy: Record<string, string>; picked: Record<string, string> };

const covers = (entry: string, list: string) =>
  entry === list || (entry.endsWith(".*") && list.startsWith(entry.slice(0, -1)));

/** What is wrong between the lists of the answers and the named ones; empty when each list has a count or a reason. */
function problems({ lists, properties }: ResponseLists, { countedBy, picked, whole }: Named): string[] {
  const entries = [...Object.keys(countedBy), ...Object.keys(picked), ...whole];
  const uncounted = [...lists].flatMap(([list, counted]) => (counted ? [] : [list]));
  return [
    ...uncounted
      .filter((list) => !entries.some((entry) => covers(entry, list)))
      .map((list) => `${list}: no total, no way to read on, and not named`),
    ...entries
      .filter((entry) => !uncounted.some((list) => covers(entry, list)))
      .map((entry) => `${entry}: named, but no such list lacks a total`),
    ...entries.filter((entry, index) => entries.indexOf(entry) !== index).map((entry) => `${entry}: named twice`),
    ...Object.entries(countedBy)
      .filter(([list, count]) => count === list || !properties.has(count))
      .map(([list, count]) => `${list}: counted by ${count}, which no answer has`),
    ...Object.entries(picked)
      .filter(([, reason]) => reason.trim() === "")
      .map(([list]) => `${list}: no reason`),
  ];
}

describe("the lists of the answers", () => {
  it("each say how many there are or how to read on, or are named with a reason", () => {
    const answers = responseLists(
      packageProgram(REPOSITORY, "packages/storage"),
      join(REPOSITORY, "packages/storage/src/store.ts"),
      "WorkIntelligenceStore",
      ["UsageScanResponse"],
    );
    expect(answers.lists.get("HotspotResult.items")).toBe(true);
    expect(problems(answers, named)).toEqual([]);
  });
});

describe("the check of the lists", () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-response-lists-")));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  let programs = 0;
  /** The problems of a store whose one public method answers with `answer`. */
  const check = (answer: string, names: Partial<Named> = {}): string[] => {
    const directory = join(root, String((programs += 1)));
    mkdirSync(directory);
    const file = join(directory, "store.ts");
    writeFileSync(
      file,
      `interface Row { id: string }
       interface Page<Item> { items: Item[]; completeness: { state: string } }
       interface Answer ${answer}
       export class Store {
         public read(): { outcome: "answer"; answer: Answer } | { outcome: "not_found" } { throw new Error(); }
         private hidden(): { rows: Row[] } { throw new Error(); }
       }`,
    );
    const program = ts.createProgram([file], { strict: true, target: ts.ScriptTarget.ES2022, types: [] });
    return problems(responseLists(program, file, "Store"), { countedBy: {}, picked: {}, whole: [], ...names });
  };
  const unnamed = (list: string) => [`${list}: no total, no way to read on, and not named`];

  it.each([
    ["a list with nothing beside it", "{ rows: Row[] }", ["Answer.rows"]],
    ["one that may be missing", "{ rows?: readonly Row[] }", ["Answer.rows"]],
    ["one in a nested part", "{ part: { rows: Row[] } }", ["Answer.part.rows"]],
    [
      "two lists that share one total",
      "{ rows: Row[]; others: Row[]; total: number }",
      ["Answer.rows", "Answer.others"],
    ],
    [
      "one whose total is left out by a view",
      "{ whole: Counted; cut: Omit<Counted, 'total'> }\ninterface Counted { items: Row[]; total: number }",
      ["Counted.items"],
    ],
    [
      "that one read before the whole",
      "{ cut: Omit<Counted, 'total'>; whole: Counted }\ninterface Counted { items: Row[]; total: number }",
      ["Counted.items"],
    ],
  ])("finds %s", (_name, answer, lists) => {
    expect(check(answer)).toEqual(lists.flatMap(unnamed));
  });

  it.each([
    ["a total", "{ items: Row[]; total: number }"],
    ["a total on the first page only", "{ rows: Row[]; total?: number }"],
    ["a cursor", "{ page: Page<Row> }"],
    ["a count of its own", "{ rows: Row[]; others: Row[]; rowsOmitted: number; othersTotal: number }"],
    ["a list of words", "{ words: string[] }"],
  ])("accepts %s", (_name, answer) => {
    expect(check(answer)).toEqual([]);
  });

  it("holds the names to the answers", () => {
    const rows = "{ rows: Row[]; more: boolean }";
    expect(check(rows, { countedBy: { "Answer.rows": "Answer.more" } })).toEqual([]);
    expect(check(rows, { whole: ["Answer.*"] })).toEqual([]);
    expect(check(rows, { picked: { "Answer.rows": " " } })).toEqual(["Answer.rows: no reason"]);
    expect(check(rows, { countedBy: { "Answer.rows": "Answer.gone" } })).toHaveLength(1);
    expect(check(rows, { countedBy: { "Answer.rows": "Answer.rows" } })).toHaveLength(1);
    expect(check(rows, { whole: ["Answer.rows"], picked: { "Answer.rows": "Why" } })).toHaveLength(1);
    expect(check("{ rows: Row[]; total: number }", { whole: ["Answer.rows"] })).toHaveLength(1);
    expect(check(rows, { whole: ["Answer.rows", "Answer.gone"] })).toHaveLength(1);
  });
});

/** Seeds three rows more than `limit`; answers with how many are listed and how many there are by the answer. */
const OVER_THE_LIMIT: Record<string, (limit: number) => [listed: number, total: number | undefined]> = {
  "report.sessions": (limit) => {
    const report = reportOf(limit + 3, "passed");
    return [report.sessions.length, report.totals.sessions];
  },
  "report.inProgress": (limit) => {
    const { inProgress } = reportOf(limit + 3, "in_progress");
    return [inProgress.sessions.length, inProgress.total];
  },
  "cleanup.completedAfterRequest": (limit) => {
    const { store, db, project, finalize } = fixture();
    const owner = project("orchard");
    finalize(owner, "source", { completedAt: at(0), files: ["src/a.ts"], nextSteps: ["Prune the hedge"] });
    const created = store.createOutstandingCleanupRequest({ projectId: owner.id, idempotencyKey: "cleanup" });
    if (created.outcome !== "outstanding_cleanup_request_created") throw new Error(created.outcome);
    db.prepare("UPDATE outstanding_cleanup_requests SET requested_at = ?").run(at(1));
    for (let index = 0; index < limit + 3; index += 1) {
      finalize(owner, `later-${index}`, { completedAt: at(2, index), files: ["src/a.ts"] });
    }
    const context = store.getOutstandingCleanupContext({ requestId: created.request.id });
    if (context.outcome !== "outstanding_cleanup_context") throw new Error(context.outcome);
    return [context.completedAfterRequest!.sessions.length, context.completedAfterRequest!.total];
  },
  "insights.hotspots": (limit) => {
    const { store, project, finalize } = fixture();
    const owner = project("orchard");
    for (let index = 0; index < limit + 3; index += 1) {
      finalize(owner, `session-${index}`, { completedAt: at(0, index), files: [`src/file-${index}.ts`] });
    }
    buildProjections(store);
    const answer = store.getHotspots({ timeZone: "UTC", limit });
    if (answer.outcome !== "hotspots") throw new Error(answer.outcome);
    return [answer.items.length, answer.total];
  },
};

/** Limits another test already crosses: its file and its name. */
const CROSSED_ELSEWHERE: Record<string, [file: string, name: string]> = {
  "agentReview.snapshot": ["agent-review", "persists how many eligible items the 500 item cap left out"],
  "agentReview.completionPages": ["agent-review-pages", 'it.each([0, 12, 13, 40])("says %i, on both answers'],
  "backfill.sources": ["metadata-backfill-total", "says how many of %s a new request did not take"],
  "candidates.existingTitleLists": ["knowledge-omitted-titles", "existingKnowledgeOmitted).toEqual({ active: 5"],
  "page.contextSessions": ["knowledge-page-read-on", "lists $fresh new and $late late Sessions once each"],
};

/** Limits that cut no list of records. */
const NO_LIST = new Set([
  "cleanup.snapshot", // refuses the request instead
  "context.supplementLinks", // links looked at for a hint
  "graph.pathSearch", // nodes a search may visit
  "knowledge.appliesTo.match", // the rest are units of work, bytes or characters
  "candidates.overlap",
  "candidates.existingTitles",
  "outstanding.changedFiles",
  "sessions.searchRowBytes",
  "knowledge.searchRowBytes",
  "search.pathRowBytes",
  "knowledgePages.search",
]);

function reportOf(count: number, status: string) {
  const { store, db, project, finalize } = fixture();
  const id = finalize(project("orchard"), "template", { completedAt: at(0, 12), files: ["src/a.ts"] });
  db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(JSON.stringify({ status }), id);
  const copy = copyRows(db, "sessions", db.prepare("SELECT * FROM sessions").get() as Record<string, unknown>);
  for (let index = 1; index < count; index += 1) copy({ id: `copy-${index}`, idempotency_key: `copy-${index}` });
  const report = store.getReport({ period: "day", date: "2026-01-01", timeZone: "UTC", language: "en-US" });
  if (report.outcome !== "report") throw new Error(report.outcome);
  return report;
}

describe("the registered limits", () => {
  const cutting = WINDOW_REGISTRY.filter(({ signal, id }) => signal !== "exact" && !NO_LIST.has(id));

  it("each have a test that crosses them", () => {
    const crossed = [...Object.keys(OVER_THE_LIMIT), ...Object.keys(CROSSED_ELSEWHERE)];
    expect(cutting.map(({ id }) => id).sort()).toEqual(crossed.sort());
    for (const [file, name] of Object.values(CROSSED_ELSEWHERE)) {
      expect(readFileSync(new URL(`./${file}.test.ts`, import.meta.url), "utf8")).toContain(name);
    }
  });

  it.each(Object.entries(OVER_THE_LIMIT))("%s with three more lists the limit and counts all", (id, read) => {
    const { limit } = WINDOW_REGISTRY.find((entry) => entry.id === id)!;
    expect(read(limit)).toEqual([limit, limit + 3]);
  });
});
