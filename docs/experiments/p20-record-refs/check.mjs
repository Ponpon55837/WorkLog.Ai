// Compares one driver with the truth. A driver has: static open(), world, writeFact(fact), step(limit), snapshot(),
// refsTo({ dstType, dstId, limit, cursor }), close(). A method it lacks answers { outcome: "unsupported" }.
import { edgeKey, edgesOf, refsToOf } from "./truth.mjs";

const MAX_STEPS = 2_000;
const PAGE_SIZES = [1, 3, 50];

export class Unsupported extends Error {}

export function supported(answer, method) {
  if (answer.outcome === "unsupported") throw new Unsupported(method);
  return answer;
}

export function canonical(value) {
  return JSON.stringify(value, (_, inner) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([left], [right]) => (left < right ? -1 : 1)))
      : inner,
  );
}

/** `knowledge_page:notes section_source[0] > session:a @alpha` */
export function edgeName(world, edge) {
  const [from, to] = [world.nameOf(edge.srcType, edge.srcId), world.nameOf(edge.dstType, edge.dstId)];
  return `${from} ${edge.role}[${edge.slot}] > ${to} @${world.projectName(edge.projectId)}`;
}

export function drain(driver, limit = 10) {
  for (let count = 0; count < MAX_STEPS; count += 1) if (supported(driver.step(limit), "step").pending === 0) return;
  throw new Error(`Still pending after ${MAX_STEPS} steps.`);
}

/** Every page of one target; `between` runs after each page that has a next one. */
export function walk(driver, target, limit, between = () => {}) {
  const pages = [];
  let cursor;
  do {
    pages.push(supported(driver.refsTo({ ...target, limit, cursor }), "refsTo"));
    if (pages.length > MAX_STEPS) throw new Error("The pages do not end.");
    cursor = pages.at(-1).nextCursor;
    if (cursor !== undefined) between();
  } while (cursor !== undefined);
  return pages;
}

function edgeProblems(driver, truth) {
  const { edges } = supported(driver.snapshot(), "snapshot");
  const wanted = new Map(truth.map((edge) => [edgeKey(edge), edge]));
  const kept = new Map(edges.map((edge) => [edgeKey(edge), edge]));
  const named = (kind, edge) => ({ kind, detail: edgeName(driver.world, edge) });
  return [
    ...truth.filter((edge) => !kept.has(edgeKey(edge))).map((edge) => named("missing edge", edge)),
    ...edges.filter((edge) => !wanted.has(edgeKey(edge))).map((edge) => named("extra edge", edge)),
    ...edges
      .filter((edge) => wanted.has(edgeKey(edge)) && canonical(edge) !== canonical(wanted.get(edgeKey(edge))))
      .map((edge) => named("wrong project", edge)),
  ];
}

/** A lost, repeated or wrong answer is `refsTo`; the right references in another order are `refsTo order`. */
const unordered = (answer) => canonical({ ...answer, items: answer.items.map(canonical).sort() });

function readProblems(driver, facts, truth) {
  const targets = new Map();
  const add = (dstType, dstId, projectId) =>
    targets.set(`${dstType} ${dstId} ${projectId}`, { dstType, dstId, ...(projectId ? { projectId } : {}) });
  for (const edge of truth) add(edge.dstType, edge.dstId, edge.dstType === "issue" ? edge.projectId : undefined);
  for (const row of facts.sessions) add("session", row.id);
  const problems = [];
  for (const target of targets.values()) {
    const expected = refsToOf(facts, truth, target);
    const wanted = canonical(expected);
    for (const limit of PAGE_SIZES) {
      const pages = walk(driver, target, limit);
      const items = pages.flatMap((page) => page.items);
      const answers = pages.map(({ target: state, totals }) => ({ target: state, totals, items }));
      const wrong =
        answers.find((answer) => canonical(answer) !== wanted) ?? pages.find((page) => page.items.length > limit);
      if (wrong)
        problems.push({
          kind: wrong.items === items && unordered(wrong) === unordered(expected) ? "refsTo order" : "refsTo",
          detail: `${driver.world.nameOf(target.dstType, target.dstId)}, ${limit} per page: ${canonical(wrong)}, not ${wanted}`,
        });
    }
  }
  return problems;
}

/** Drains the driver and returns every difference from the truth. */
export function check(driver, { stepLimit, reads = true } = {}) {
  drain(driver, stepLimit);
  const facts = driver.world.facts();
  const truth = edgesOf(facts);
  const problems = edgeProblems(driver, truth);
  return problems.length > 0 || !reads ? problems : readProblems(driver, facts, truth);
}
