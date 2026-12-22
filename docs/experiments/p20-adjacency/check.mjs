// What every driver is held to, and how a failing sequence is made short.
import { truth } from "./truth.mjs";

export const PAGE_SIZES = [1, 2, 7, 50];
const MAX_PAGES = 20_000;
const SHRINK_MS = 15_000;

/** Every page of a walk joined. A cursor that does not move, or a walk that does not end, is a failure. */
export function walk(driver, query, size) {
  const items = [];
  let cursor;
  for (let pages = 0; pages < MAX_PAGES; pages += 1) {
    const page = driver.page(query, cursor, size);
    items.push(...page.items);
    if (page.next === undefined) return items;
    if (page.next === cursor) throw new Error(`The cursor did not move: ${JSON.stringify(query)}`);
    cursor = page.next;
  }
  throw new Error(`The walk did not end in ${MAX_PAGES} pages: ${JSON.stringify(query)}`);
}

/** The queries of one state: each reader for each node, scoped and not, and the streams when a driver has them. */
export function queriesOf(facts, { nodes, projects, ranges, streams }) {
  const anchors = streams ? [null] : nodes;
  const queries = [{ reader: "table", node: "" }];
  for (const node of nodes) for (const reader of ["links", "supplement"]) queries.push({ reader, node });
  for (const projectId of [undefined, ...projects]) {
    for (const node of nodes) queries.push({ reader: "path", node, projectId });
    for (const node of anchors) {
      queries.push({ reader: "graph", node, projectId });
      for (const range of ranges) queries.push({ reader: "timeline", node, projectId, range });
    }
  }
  return queries;
}

/** The first query whose joined pages are not the oracle's list, as a message; undefined when all agree. */
export function firstDifference(driver, facts, queries, sizes, tally) {
  for (const query of queries) {
    if (!driver.supports(query)) throw new Error(`${driver.name} cannot answer ${JSON.stringify(query)}`);
    const projectId = query.projectId && (driver.projectId?.(query.projectId) ?? query.projectId);
    const expected = truth(facts, { ...query, projectId });
    if (tally) tally[query.reader] = (tally[query.reader] ?? 0) + expected.length;
    for (const size of sizes) {
      const actual = walk(driver, query, size);
      if (actual.length === expected.length && actual.every((item, index) => item === expected[index])) continue;
      return `${driver.name}, page size ${size}, ${JSON.stringify(query)}\n  expected ${list(expected)}\n  actual   ${list(actual)}`;
    }
  }
  return undefined;
}

const SHOWN = 12;
const list = (items) =>
  JSON.stringify(items.slice(0, SHOWN)) + (items.length > SHOWN ? ` and ${items.length - SHOWN} more` : "");

/**
 * The shortest sequence found by leaving out steps while it still fails: runs of half the length, then a quarter, down
 * to single steps, until no single step can go (delta debugging over a list). Every step may be refused, so any part of
 * a sequence can run. `budget` bounds the runs and SHRINK_MS the time, so that a script still prints inside its limit;
 * the result fails in either case, and `complete` says whether nothing more could go.
 */
export function shrink(steps, fails, budget = 2_000) {
  let current = steps;
  const until = Date.now() + SHRINK_MS;
  const spent = () => runs >= budget || Date.now() >= until;
  let runs = 0;
  let removed = true;
  while (removed) {
    removed = false;
    for (let length = Math.ceil(current.length / 2); length >= 1; length = length === 1 ? 0 : Math.ceil(length / 2)) {
      for (let from = current.length - length; from > -length; from -= length) {
        const start = Math.max(0, from);
        const candidate = [...current.slice(0, start), ...current.slice(from + length)];
        if (candidate.length === current.length || spent()) continue;
        runs += 1;
        if (fails(candidate) === undefined) continue;
        current = candidate;
        removed = true;
      }
    }
    // A transaction can lose steps of its own.
    for (const [index, step] of current.entries()) {
      if (step.type !== "transaction") continue;
      const shorter = step.steps
        .map((_, left) => step.steps.filter((_step, place) => place !== left))
        .map((steps) => current.with(index, steps.length === 1 ? steps[0] : { type: "transaction", steps }))
        .find((candidate) => !spent() && ((runs += 1), fails(candidate) !== undefined));
      if (shorter === undefined) continue;
      current = shorter;
      removed = true;
      break;
    }
  }
  return { steps: current, runs, complete: !spent() };
}

export function printSequence(steps) {
  return steps.map((step, index) => `  ${index + 1}. ${JSON.stringify(step)}`).join("\n");
}
