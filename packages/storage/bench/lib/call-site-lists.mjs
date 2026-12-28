// The lists that say why each query is watched, or why it is not (bench/call-sites/; docs/testing.md,
// "每一句查詢都有情境"), and what is wrong with them: `registrationProblems` asks the source, `observationProblems` a run.
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

/**
 * @typedef {"measured" | "point read" | "maintenance" | "ledger"} SiteClass
 * @typedef {"scale" | "work"} Bench
 * @typedef {import("./call-site-observer.mjs").Repeats} Repeats
 * @typedef {object} Lists
 * @property {Record<Bench, string[]>} measured the sites each bench reaches
 * @property {Record<string, string>} maintenance per module, why its queries are no daily work
 * @property {{ most: number, sites: Record<string, string> }} ledger per site without a scenario, the entry that leads to it
 * @property {{ most: number } & Record<Bench, Repeats>} repeats
 * @property {string[]} wrappers
 */

const LISTS = /** @type {const} */ (["measured", "maintenance", "ledger", "repeats", "wrappers"]);
export const listPath = (/** @type {typeof LISTS[number]} */ name) =>
  fileURLToPath(new URL(`../call-sites/${name}.json`, import.meta.url));

/** @returns {Lists} */
export const readCallSiteLists = () =>
  /** @type {any} */ (
    Object.fromEntries(LISTS.map((name) => [name, JSON.parse(readFileSync(listPath(name), "utf8"))]))
  );

/** How often the listed requests ask a question again, all together. @param {Lists["repeats"]} repeats */
export const repeatCount = ({ scale, work }) =>
  [scale, work]
    .flatMap(Object.values)
    .flatMap(Object.values)
    .reduce((sum, times) => sum + times, 0);

const without = (/** @type {Iterable<string>} */ all, /** @type {Iterable<string>} */ some) => {
  const taken = new Set(some);
  return [...all].filter((one) => !taken.has(one));
};

/**
 * The class of each site, the first that holds; undefined for a site nothing accounts for.
 * @param {string[]} keys @param {ReadonlySet<string>} points @param {Lists} lists
 * @returns {Map<string, SiteClass | undefined>}
 */
export function classifySites(keys, points, { measured, maintenance, ledger }) {
  const reached = new Set([...measured.scale, ...measured.work]);
  /** @param {string} key @returns {SiteClass | undefined} */
  const classOf = (key) => {
    if (reached.has(key)) return "measured";
    if (points.has(key)) return "point read";
    if (Object.hasOwn(maintenance, key.slice(0, key.indexOf("#")))) return "maintenance";
    return Object.hasOwn(ledger.sites, key) ? "ledger" : undefined;
  };
  return new Map(keys.map((key) => [key, classOf(key)]));
}

/** A list that may only shrink states its size, so growth is a second line someone has to write. */
const sizeProblems = (/** @type {string} */ name, /** @type {number} */ size, /** @type {number} */ most) =>
  size === most ? [] : [`${name} holds ${size}, its "most" says ${most}${size < most ? ": lower it" : ""}`];

/**
 * What the source and the lists disagree on.
 * @param {{ keys: string[], wrappers: string[], points: ReadonlySet<string>, lists: Lists }} state
 * @returns {string[]}
 */
export function registrationProblems({ keys, wrappers, points, lists }) {
  const { measured, maintenance, ledger, repeats } = lists;
  const classes = classifySites(keys, points, lists);
  const repeated = [repeats.scale, repeats.work].flatMap(Object.values).flatMap(Object.keys);
  const listed = new Set([...measured.scale, ...measured.work, ...Object.keys(ledger.sites), ...repeated]);
  const files = new Set(keys.map((key) => key.slice(0, key.indexOf("#"))));
  return [
    ...(keys.length === 0 ? ["the scan found no call site"] : []),
    ...without(wrappers, lists.wrappers).map((name) => `unregistered wrapper (its SQL is a parameter): ${name}`),
    ...without(lists.wrappers, wrappers).map((name) => `registered wrapper that is none any more: ${name}`),
    ...keys.filter((key) => !classes.get(key)).map((key) => `query without a scenario or an entry: ${key}`),
    ...without(listed, keys).map((key) => `listed query that is not in the source: ${key}`),
    ...Object.keys(ledger.sites)
      .filter((key) => classes.has(key) && classes.get(key) !== "ledger")
      .map((key) => `ledger entry that is ${classes.get(key)}, take it out: ${key}`),
    ...without(Object.keys(maintenance), files).map((file) => `maintenance module without a query: ${file}`),
    ...sizeProblems("ledger.json", Object.keys(ledger.sites).length, ledger.most),
    ...sizeProblems("repeats.json", repeatCount(repeats), repeats.most),
  ];
}

/** @param {Repeats} seen @param {Repeats} known @returns {string[]} */
function repeatProblems(seen, known) {
  const pairs = new Set(
    [seen, known].flatMap((repeats) =>
      Object.entries(repeats).flatMap(([entry, sites]) => Object.keys(sites).map((site) => `${entry}\n${site}`)),
    ),
  );
  return [...pairs].flatMap((pair) => {
    const [entry, site] = pair.split("\n");
    const [now, listed] = [seen[entry]?.[site] ?? 0, known[entry]?.[site] ?? 0];
    if (now === listed) return [];
    return now > listed
      ? [`${entry} asks the same question ${now} time(s) again, ${listed} listed: ${site}`]
      : [`${entry} asks again ${now} time(s), lower the ${listed} in repeats.json: ${site}`];
  });
}

/**
 * What a whole run of a bench and the lists disagree on.
 * @param {Bench} bench @param {import("./call-site-observer.mjs").Observed} observed @param {Lists} lists
 * @returns {string[]}
 */
export function observationProblems(bench, observed, { measured, repeats }) {
  if (observed.reached.length === 0)
    return [`no call site was reached: the ${bench} bench's observer was not attached`];
  return [
    ...observed.stray.map((line) => `a query ran from a place the scan does not know: ${line}`),
    ...without(measured[bench], observed.reached).map((key) => `no ${bench} scenario reaches it any more: ${key}`),
    ...without(observed.reached, measured[bench]).map((key) => `reached by ${bench}, not in measured.json: ${key}`),
    ...repeatProblems(observed.repeats, repeats[bench]),
  ];
}
