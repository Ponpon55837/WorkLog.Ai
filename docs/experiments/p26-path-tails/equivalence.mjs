// B. Old and new ranking of random queries on the same file, and both against the full scan of truth.mjs.
import process from "node:process";
import { copyFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { SearchRepository } from "../../../packages/storage/dist/search-repository.js";
import { registerListSearchFunctions } from "../../../packages/storage/dist/list-search-scan.js";
import { database, deepPath, longPath, random, randomPath } from "./data.mjs";
import { TailsRepository, byRank, hasTails, install, normalizePath, settings } from "./tails.mjs";
import { isIndexable, loadFacts, pathMatches, withinBytes } from "./truth.mjs";

const pick = (next, list) => list[Math.floor(next() * list.length)];

/** A queried path, most often made from a stored one so that it matches in a known way. */
function queriedPath(next, stored) {
  const path = pick(next, stored);
  const segments = path.split("/");
  const at = Math.floor(next() * segments.length);
  const shapes = [
    () => path,
    () => segments.slice(at).join("/"),
    () => `repo/${path}`,
    () => `x/${randomPath(next, 3)}/${path}`,
    () => segments.slice(0, at + 1).join("/"),
    () => segments.slice(at, at + 1 + Math.floor(next() * 3)).join("/"),
    () => segments.at(-1),
    () => randomPath(next, 3),
    // One character short or long of a stored segment: near '/' and '0' in the range.
    () => path.slice(0, 1 + Math.floor(next() * path.length)),
    () => `${segments.slice(0, at + 1).join("/")}0`,
    () => `${path.toUpperCase().replaceAll("/", "\\")}:12`,
    () =>
      pick(next, [deepPath(64), deepPath(65), longPath(4096), longPath(4097), deepPath(2048), "leaf.ts", "d", "d/d"]),
  ];
  return pick(next, shapes)();
}

export function randomQueries(facts, count, seed) {
  const next = random(seed);
  const stored = [...facts.byPath.keys()];
  // The generated tiers hold far more regular paths than shaped ones, so half of the draws are from the shaped ones.
  const shaped = stored.filter((path) => !path.startsWith("src/area-"));
  const projects = [...new Set(facts.rows.map((row) => row.project_id))];
  const dates = facts.rows.filter((_, index) => index % 997 === 0).map((row) => row.doc_date);
  return Array.from({ length: count }, (_, index) => {
    const q = next() < 0.15 ? pick(next, ["graph renderer", "export format", "synthetic", "shape rule 1"]) : undefined;
    const [from, to] = [pick(next, dates), pick(next, dates)].sort();
    return {
      index,
      ...(q === undefined ? {} : { q }),
      paths: Array.from({ length: 1 + Math.floor(next() ** 2 * 5) }, () =>
        queriedPath(next, next() < 0.5 ? shaped : stored),
      ),
      ...(next() < 0.7 ? { projectId: pick(next, projects) } : {}),
      ...(next() < 0.4 ? { types: pick(next, [["session"], ["knowledge"], ["session", "knowledge"]]) } : {}),
      ...(next() < 0.15 ? { kind: "gotcha" } : {}),
      ...(next() < 0.1 ? { knowledgeStatuses: ["active", "archived"] } : {}),
      ...(next() < 0.2 ? { range: { start: from, end: to } } : {}),
      limit: pick(next, [1, 5, 10, 50]),
    };
  });
}

/** One ranking as `recall` sees it, with what the path reading alone gave. */
function ranking(repository, options) {
  const paths = new Map();
  const scorePaths = Object.getPrototypeOf(repository).scorePaths;
  repository.scorePaths = function (queried, accumulator, given) {
    // Text matches write the same documents, so the path part is what each document gains here.
    const documents = new Set();
    const seen = (...parameters) => {
      const document = accumulator(...parameters);
      documents.add(document);
      return document;
    };
    const skipped = scorePaths.call(this, queried, seen, given);
    for (const doc of documents)
      paths.set(`${doc.type}:${doc.id}`, { score: doc.pathScore, paths: new Set(doc.matchedPaths) });
    return skipped;
  };
  const rank = repository.rank(options);
  delete repository.scorePaths;
  repository.rank = () => rank;
  const answer = () => repository.recall(options);
  const recalled = answer();
  return {
    rank,
    paths,
    recalled,
    skipped: rank.pathScanSkipped,
    /** The same ranking with the new order of ties, and the answer it gives. */
    resorted: () => {
      rank.ranked.sort(byRank);
      return answer();
    },
    done: () => delete repository.rank,
  };
}

const line = ({ doc, score }) =>
  JSON.stringify([doc.type, doc.id, doc.projectId, doc.date, score, doc.pathScore, [...doc.matchedPaths].sort()]);
const samePaths = (left, right) =>
  left.size === right.size &&
  [...left].every(([key, value]) => {
    const other = right.get(key);
    return (
      other !== undefined &&
      other.score === value.score &&
      [...value.paths].sort().join("\n") === [...other.paths].sort().join("\n")
    );
  });

export function compare(db, queries, facts = loadFacts(db)) {
  const old = new SearchRepository(db);
  const now = new TailsRepository(db);
  const count = {
    queries: 0,
    identical: 0,
    tiesOnly: 0,
    oldIncomplete: 0,
    newIncomplete: 0,
    checkedByTruth: 0,
    checkedWithoutLeftOut: 0,
    truncated: 0,
    matches: 0,
  };
  const reasons = new Map();
  const wrong = [];
  const because = (reason, query) => reasons.set(reason, [...(reasons.get(reason) ?? []), query.index]);
  for (const query of queries) {
    count.queries += 1;
    const before = ranking(old, query);
    const after = ranking(now, query);
    const queried = [
      ...new Set(query.paths.map((path) => normalizePath(path, contexts(db, query.projectId))).filter(Boolean)),
    ];
    const truth = pathMatches(facts, queried, query);
    count.matches += truth.size;
    const complete = after.skipped === 0;
    if (before.skipped > 0) count.oldIncomplete += 1;
    if (!complete) count.newIncomplete += 1;
    // A complete answer is the truth. One that is incomplete only because of rows the table cannot hold is the truth
    // without those rows. One cut at the limit never gives a document more than the truth does.
    if (complete) {
      count.checkedByTruth += 1;
      if (!samePaths(after.paths, truth)) wrong.push({ query, what: "complete, but not the full scan's matches" });
    } else if (!now.pathWork.truncated) {
      count.checkedWithoutLeftOut += 1;
      const readable = pathMatches(facts, queried, query, settings.compareLeftOver ? withinBytes : isIndexable);
      if (!samePaths(after.paths, readable))
        wrong.push({ query, what: "incomplete, and more is missing than the rows left out" });
    } else {
      count.truncated += 1;
      for (const [key, value] of after.paths)
        if (!(value.score <= (truth.get(key)?.score ?? 0))) wrong.push({ query, what: `${key} above the truth` });
    }
    const oldIsTruth = samePaths(before.paths, truth);
    const oldAnswer = JSON.stringify(before.recalled);
    const newAnswer = JSON.stringify(after.recalled);
    const oldOrder = before.rank.ranked.map(line);
    const resortedAnswer = JSON.stringify(before.resorted());
    const newOrder = after.rank.ranked.map(line);
    if (oldOrder.join("\n") === newOrder.join("\n") && oldAnswer === newAnswer) count.identical += 1;
    else if (
      before.rank.ranked.map(line).join("\n") === newOrder.join("\n") &&
      sameButCompleteness(resortedAnswer, newAnswer)
    ) {
      if (oldOrder.join("\n") === newOrder.join("\n"))
        because(`same ranking and hits, completeness ${before.skipped > 0} -> ${!complete} (is incomplete)`, query);
      else {
        count.tiesOnly += 1;
        because("only the order of equal scores and dates", query);
      }
    } else if (complete && !oldIsTruth) because("old missed a match, new is the full scan's answer", query);
    else if (now.pathWork.truncated) because("new is cut at the limit and says so", query);
    else if (!complete && oldIsTruth) because("new leaves out a path past the limits and says so", query);
    else if (!complete) because("both leave out paths past the limits", query);
    else wrong.push({ query, what: "different, and no reason" });
    if (before.skipped > 0 && complete) because("old incomplete, new complete and equal to the full scan", query);
    if (before.skipped === 0 && !complete) because("old complete, new incomplete", query);
    before.done();
    after.done();
  }
  return { count, reasons, wrong };
}

const sameButCompleteness = (left, right) => {
  const answer = (text) => JSON.stringify({ ...JSON.parse(text), completeness: null });
  return answer(left) === answer(right);
};

const contexts = (db, projectId) =>
  db
    .prepare("SELECT id, name, root_path AS rootPath FROM projects WHERE status = 'tracked'")
    .all()
    .filter((row) => projectId === undefined || row.id === projectId);

/** The tier's file with the table in it, on its own copy. */
export async function openWithTails(tier, log) {
  const file = await database(tier, log);
  const copy = file.replace(/\.sqlite$/, `-${process.pid}.sqlite`);
  copyFileSync(file, copy);
  const db = new DatabaseSync(copy);
  db.exec("PRAGMA synchronous = OFF");
  registerListSearchFunctions(db);
  if (!hasTails(db)) install(db, "code");
  return { db, copy };
}
