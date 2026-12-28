/**
 * The body of a case's answers, compared between the two builds on the synthetic tiers (docs/testing.md, "回應主體的比對").
 * What it guards is the answer fields a build changes (a field that appears, goes, or moves); it does not guard a mask's
 * own content: the synthetic data holds no masked text (`[REDACTED:` occurs in no answer), so a mask is held by the tests of
 * the code that makes it.
 *
 * A projection (classify.mjs) names the rows of an answer and a few numbers; every other field of the answer is its body.
 * The body of a case is the list of what each store method answered during the read, in call order. It is compared by
 * columns. With g a generic path (an array index written `[]`, so a path does not depend on how many rows came back; a key
 * that is an identifier is `.key`, any other key is `["json string"]`, so two different answers never share a path):
 *
 *   column(x, g) = the nodes of x at g in document order, each as (ordinal of its parent among the nodes at the parent's
 *                  path, its kind for an object or an array, its canonical JSON for anything else)
 *                  A text of several lines is a node of kind text whose fields are its lines, `#1`, `#2`, …: a document
 *                  that changed in one line differs at that line, and its other lines are still compared.
 *   x = y  ⇔  ∀g: column(x, g) = column(y, g)                      (the columns rebuild the value, by induction on depth)
 *   D(a, b) = { g : column(a, g) ≠ column(b, g) ∧ no proper ancestor of g is in the set }
 *   h_b(g)  = sha256 of the columns of b at g and below it: the subtree of b at g, after mask_P
 *   body_ok(case, tier) ⇔ { (g, h_b(g)) : g ∈ D(mask_P(a), mask_P(b)) } = E(case, tier)
 *                         ∧ ∀p ∈ P(case): every value at p has shape_p
 *
 * P is VOLATILE below: the paths whose value follows the clock of the read, never an expected change. E is
 * body-differences.json: per case and tier, the paths at which this build's answer differs from the base build's on purpose,
 * each with the digest of what this build answers there. A path of D is held to that value, not only to "it differs": a
 * listed path is compared with the value pinned for it, an unlisted path with the base build's.
 * The two are different lists: P says a value follows the clock, E says a field is not what the base build has. A path of E
 * that does not differ is as wrong as a difference E does not list.
 * Below a path of D the two builds' nodes no longer line up, so nothing is compared with the base build there; the digest
 * of the subtree holds this build's answer to the pinned value instead. A value its synthetic data never produces is held
 * by nothing (the `result` hash of the work baseline, docs/testing.md "讀取工作量", has the same limit for its fixture).
 * `--record-digests` writes the digests of the entries that exist; it adds no entry and decides nothing.
 *
 * One walk of the value, O(size); a child writes one 16-digit digest per column, so its output grows with the number of
 * distinct fields, not with the rows. A subtree digest is one pass over the columns at and below the path.
 */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { canonicalJson } from "../lib/work-result.mjs";

/** The path of one answer: the body is the array of them. */
export const BODY_ROOT = "[]";

/** How much of a column's first value `--record-digests` prints. */
const SAMPLE_LENGTH = 100;

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

/**
 * @typedef {{ from: number, to: number }} ReadWindow the clock just before and just after the read, in milliseconds
 * @typedef {(value: unknown, window: ReadWindow) => boolean} Shape
 */

/** @type {Shape} */
const instantOfThisRead = (value, { from, to }) => {
  if (typeof value !== "string" || !INSTANT.test(value)) return false;
  const at = Date.parse(value);
  return from <= at && at <= to;
};

/**
 * What a value at a volatile path must look like, checked on the value itself before it is masked: a mask that takes any
 * value would hide a change. A stored instant is older than the read (the fixture is written before any child starts), so
 * a field that does not follow the clock of the read fails `instant of this read`.
 * @satisfies {Record<string, Shape>}
 */
export const SHAPES = {
  "instant of this read": instantOfThisRead,
  // SHA-256 of an import plan. The plan holds the bundle's `exportedAt`, which the case's `prepare` stamps in each child.
  "plan digest": (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value),
};

/**
 * P: per case, the paths whose value follows the clock of the read, and the shape each must have. A path is listed only
 * with the reason its value cannot be equal between two reads of one build. Nothing else belongs here: a field this build
 * changed on purpose goes to body-differences.json.
 * @type {Record<string, Record<string, keyof typeof SHAPES>>}
 */
export const VOLATILE = {
  // getContext answers with the server's clock (`clock.serverTime`), read while the answer is made.
  "knowledge.appliesTo (getContext)": { "[].clock.serverTime": "instant of this read" },
  "getContext (task)": { "[].clock.serverTime": "instant of this read" },
  "getContext (paths)": { "[].clock.serverTime": "instant of this read" },
  "getContext (no focus)": { "[].clock.serverTime": "instant of this read" },
  "getContext (task, a week after the last candidate request)": { "[].clock.serverTime": "instant of this read" },
  // The review token binds the instant of the read, in its field `t` only (knowledge-page-service.ts, `kpr2.`); every
  // other field of the token is compared (DECODED opens the token).
  getKnowledgePageContext: { "[].reviewToken.payload.t": "instant of this read" },
  "getKnowledgePageContext (review only)": { "[].reviewToken.payload.t": "instant of this read" },
  // The digest covers the uploaded bundle, whose `exportedAt` is the instant the case's `prepare` exported it.
  previewProjectDataImport: { "[].planDigest": "plan digest" },
};

/**
 * Opaque strings that are made of fields: the string is replaced by its fields before the columns are made, so a field of
 * it is compared like any other and one of them can be volatile. A string that does not decode is a `body:shape` problem.
 * @satisfies {Record<string, (value: string) => unknown>}
 */
export const DECODERS = {
  // `kpr<version>.<base64url of a JSON object>` (the Knowledge page review token) as `{ version, payload }`.
  "review token": (value) => {
    const match = /^(kpr\d+)\.([A-Za-z0-9_-]+)$/.exec(value);
    if (!match) return undefined;
    try {
      const payload = JSON.parse(Buffer.from(match[2], "base64url").toString("utf8"));
      return payload === null || typeof payload !== "object" || Array.isArray(payload)
        ? undefined
        : { version: match[1], payload };
    } catch {
      return undefined;
    }
  },
  // A list's cursor (query/cursor-codec.ts) whose last value is the instant of the read. Only a list with a next page has
  // one, so that instant cannot be a VOLATILE path, which every tier must have: it is checked here and left out.
  "cursor with an instant": (value) => {
    try {
      const fields = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
      const instant = Array.isArray(fields) ? fields.at(-1) : undefined;
      return typeof instant === "string" && new Date(instant).toISOString() === instant
        ? { fields: fields.slice(0, -1) }
        : undefined;
    } catch {
      return undefined;
    }
  },
};

/**
 * Per case, the paths whose value is an opaque string that DECODERS opens.
 * @type {Record<string, Record<string, keyof typeof DECODERS>>}
 */
export const DECODED = {
  getKnowledgePageContext: { "[].reviewToken": "review token" },
  "getKnowledgePageContext (review only)": { "[].reviewToken": "review token" },
  attention: { "[].completeness.nextCursor": "cursor with an instant" },
  "attention (grouped)": { "[].completeness.nextCursor": "cursor with an instant" },
};

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * The path of a field: `.key` for an identifier, `["key"]` (the key as a JSON string) for any other key, so the path tells
 * the keys apart (`{a:{b:1}}` and `{a:{},"a.b":1}` do not share `.a.b`) and no path is the start of an unrelated one.
 * @param {string} path
 * @param {string} key
 */
export const memberPath = (path, key) => (IDENTIFIER.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`);

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>} a plain object, whose keys are fields
 */
function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** What a root directory is written as in a column: the answer's own path would differ with the directory of each run. */
export const ROOT_MARK = "@root";

/**
 * The columns of a case's answers, each as a salted digest, with the volatile paths masked after their shape is checked.
 * A key whose value is undefined is no field (it is not in the JSON a client gets). Anything that is not an array or a
 * plain object is a leaf, written by the work baseline's `canonicalJson` (sorted keys; Map, Set, bytes and bigint spelled).
 * A text holds `roots` (the directories a run put its projects under) as ROOT_MARK in the column, not in the answer.
 * @param {{ answers: unknown[], salt: string, volatile?: Record<string, string>, decoded?: Record<string, string>, roots?: readonly string[], samples?: boolean, window: ReadWindow }} input
 * @returns {{ body: Record<string, string>, bodyShape: string[], bodySeen: string[], bodySample?: Record<string, string> }} the digest of each column, the volatile paths that held a value of the wrong shape, the volatile paths that occurred, and with `samples` the first value of each column (cut short)
 */
export function columnsOf({ answers, salt, volatile = {}, decoded = {}, roots = [], samples = false, window }) {
  /** @type {Map<string, { hash: import("node:crypto").Hash, count: number }>} */
  const columns = new Map();
  /** @type {Map<string, string>} */
  const sample = new Map();
  /** @type {Set<string>} */
  const wrong = new Set();
  /** @type {Set<string>} */
  const seen = new Set();
  const withoutRoots = (/** @type {string} */ text) =>
    roots.reduce((made, root) => made.split(root).join(ROOT_MARK), text);
  /**
   * Adds one node to its column and returns its ordinal there.
   * @param {string} path
   * @param {number} parent
   * @param {string} text
   */
  const put = (path, parent, text) => {
    let column = columns.get(path);
    if (!column) {
      column = { hash: createHash("sha256").update(salt), count: 0 };
      columns.set(path, column);
      if (samples) sample.set(path, text.length > SAMPLE_LENGTH ? `${text.slice(0, SAMPLE_LENGTH)}…` : text);
    }
    column.hash.update(`${parent}\t${text}\n`);
    column.count += 1;
    return column.count - 1;
  };
  /**
   * @param {unknown} node
   * @param {string} path
   * @param {number} parent
   */
  const walk = (node, path, parent) => {
    const shape = volatile[path];
    if (shape !== undefined) seen.add(path);
    const opens = decoded[path];
    if (opens !== undefined) {
      const fields =
        typeof node === "string" ? DECODERS[/** @type {keyof typeof DECODERS} */ (opens)]?.(node) : undefined;
      if (fields === undefined) wrong.add(path);
      else node = fields;
    }
    if (Array.isArray(node)) {
      if (shape !== undefined) wrong.add(path);
      const ordinal = put(path, parent, "@array");
      for (const item of node) walk(item, `${path}[]`, ordinal);
    } else if (isPlainObject(node)) {
      if (shape !== undefined) wrong.add(path);
      const ordinal = put(path, parent, "@object");
      for (const key of Object.keys(node).sort())
        if (node[key] !== undefined) walk(node[key], memberPath(path, key), ordinal);
    } else if (shape !== undefined) {
      const check = /** @type {Record<string, Shape | undefined>} */ (SHAPES)[shape];
      if (!check || !check(node, window)) wrong.add(path);
      put(path, parent, "@volatile");
    } else if (typeof node === "string" && node.includes("\n")) {
      const ordinal = put(path, parent, "@text");
      withoutRoots(node)
        .split("\n")
        .forEach((line, index) => put(`${path}#${index + 1}`, ordinal, canonicalJson(line)));
    } else put(path, parent, canonicalJson(typeof node === "string" ? withoutRoots(node) : node));
  };
  for (const answer of answers) walk(answer, BODY_ROOT, 0);
  return {
    body: Object.fromEntries(
      [...columns].map(([path, column]) => [path, column.hash.digest("hex").slice(0, 16)]).sort(),
    ),
    bodyShape: [...wrong].sort(),
    bodySeen: [...seen].sort(),
    ...(samples ? { bodySample: Object.fromEntries([...sample].sort()) } : {}),
  };
}

/**
 * Whether `path` lies below `ancestor`.
 * @param {string} path
 * @param {string} ancestor
 */
function isBelow(path, ancestor) {
  if (path.length <= ancestor.length || !path.startsWith(ancestor)) return false;
  const next = path[ancestor.length];
  return next === "." || next === "[" || next === "#";
}

/**
 * D(a, b): the columns that differ and have no differing ancestor. O(columns × |D|).
 * @param {Record<string, string>} a
 * @param {Record<string, string>} b
 * @returns {string[]} sorted
 */
export function differingPaths(a, b) {
  const differing = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((path) => a[path] !== b[path]).sort();
  return differing.filter((path) => !differing.some((other) => isBelow(path, other)));
}

/**
 * h(g): the digest of the subtree at `path`, the SHA-256 of its columns' digests (the column at `path` and every column below
 * it, in path order). The columns hold what mask_P left of the answer, so the subtree is held to a value that does not follow
 * the clock. O(columns).
 * @param {Record<string, string>} body
 * @param {string} path
 */
export function subtreeDigest(body, path) {
  const hash = createHash("sha256");
  for (const column of Object.keys(body).sort())
    if (column === path || isBelow(column, path)) hash.update(`${column}\t${body[column]}\n`);
  return hash.digest("hex");
}

/**
 * One case's entry of body-differences.json: per path, the tiers it differs on, why, and per tier the digest of the subtree
 * this build answers there (`subtreeDigest`).
 * @typedef {Record<string, { tiers: string[], issue: string, why: string, digests?: Record<string, string> }>} BodyEntry
 * @typedef {{ body?: Record<string, string>, bodyShape?: string[], bodySeen?: string[] }} BodySide what a child wrote of one case
 */

/**
 * Checks body-differences.json as a whole: every path starts at the body's root, names tiers of `tiers`, says why, and does
 * not lie below another path listed for the same tier (nothing is compared there). A volatile path may be listed: its value
 * is masked, and the entry says that this build has the field and the other does not (the review token's `t`).
 * With `digests` every entry also holds one subtree digest per tier it names, and none for another tier; `--record-digests`
 * reads the ledger without that, to fill it.
 * @param {Record<string, BodyEntry>} ledger
 * @param {readonly string[]} tiers
 * @param {{ digests?: boolean }} [options]
 */
export function assertBodyLedger(ledger, tiers, { digests = true } = {}) {
  for (const [name, entry] of Object.entries(ledger))
    for (const [path, expected] of Object.entries(entry)) {
      const where = `body-differences.json, "${name}", "${path}"`;
      if (path !== BODY_ROOT && !isBelow(path, BODY_ROOT))
        throw new Error(`${where}: a path starts with ${BODY_ROOT}.`);
      if (!Array.isArray(expected?.tiers) || expected.tiers.length === 0)
        throw new Error(`${where}: needs the tiers it differs on.`);
      const unknown = expected.tiers.filter((tier) => !tiers.includes(tier));
      if (unknown.length > 0 || new Set(expected.tiers).size !== expected.tiers.length)
        throw new Error(`${where}: tiers are ${tiers.join(", ")}, each once.`);
      if (
        typeof expected.issue !== "string" ||
        expected.issue === "" ||
        typeof expected.why !== "string" ||
        !expected.why
      )
        throw new Error(`${where}: needs an issue and a why.`);
      const above = Object.keys(entry).find(
        (other) => isBelow(path, other) && entry[other].tiers?.some((tier) => expected.tiers.includes(tier)),
      );
      if (above !== undefined)
        throw new Error(`${where}: lies below "${above}" on a tier both list, where nothing is compared.`);
      if (digests) {
        const held = Object.keys(expected.digests ?? {}).sort();
        if (held.join() !== [...expected.tiers].sort().join())
          throw new Error(
            `${where}: needs one digest per tier it names (${expected.tiers.join(", ")}); run --record-digests.`,
          );
        if (Object.values(expected.digests ?? {}).some((digest) => !/^[0-9a-f]{64}$/.test(digest)))
          throw new Error(`${where}: a digest is 64 hexadecimal digits.`);
      }
    }
}

/**
 * body_ok for one case on one tier, as the list of what is wrong (empty when it holds):
 * `unlisted` a path that differs and is not expected, `stale` an expected path that does not differ, `digest` an expected
 * path that differs where this build answers something other than the value pinned for it, `shape` a volatile value of the
 * wrong shape, `unused` a volatile path neither build's answer has. A case with no body on a side (its selector found
 * nothing, or it threw) differs nowhere, so an entry that expects a difference there is stale.
 * @param {{ name: string, tier: string, base: BodySide, branch: BodySide, entry?: BodyEntry }} input
 * @returns {string[]}
 */
export function judgeBody({ name, tier, base, branch, entry = {} }) {
  const expected = Object.keys(entry)
    .filter((path) => entry[path].tiers.includes(tier))
    .sort();
  const compared = base.body !== undefined && branch.body !== undefined;
  const differing = compared ? differingPaths(base.body ?? {}, branch.body ?? {}) : [];
  const seen = new Set([...(base.bodySeen ?? []), ...(branch.bodySeen ?? [])]);
  return [
    ...differing.filter((path) => !expected.includes(path)).map((path) => `body:unlisted ${path}`),
    ...expected.filter((path) => !differing.includes(path)).map((path) => `body:stale ${path}`),
    ...differing
      .filter((path) => expected.includes(path))
      .filter((path) => subtreeDigest(branch.body ?? {}, path) !== entry[path].digests?.[tier])
      .map((path) => `body:digest ${path}`),
    ...[...new Set([...(base.bodyShape ?? []), ...(branch.bodyShape ?? [])])]
      .sort()
      .map((path) => `body:shape ${path}`),
    ...(compared
      ? Object.keys(VOLATILE[name] ?? {})
          .filter((path) => !seen.has(path))
          .map((path) => `body:unused ${path}`)
      : []),
  ];
}

/**
 * What `--record-digests` writes for one case on one tier: for each expected path that differs, the digest this build answers
 * now, the digest pinned now (undefined where none is), and the first value of each side under the path, to read the change.
 * @param {{ tier: string, base: BodySide & { bodySample?: Record<string, string> }, branch: BodySide & { bodySample?: Record<string, string> }, entry?: BodyEntry }} input
 * @returns {Array<{ path: string, pinned: string | undefined, now: string, base: string | undefined, branch: string | undefined }>}
 */
export function digestsToRecord({ tier, base, branch, entry = {} }) {
  if (base.body === undefined || branch.body === undefined) return [];
  const differing = differingPaths(base.body, branch.body);
  return Object.keys(entry)
    .filter((path) => entry[path].tiers.includes(tier) && differing.includes(path))
    .sort()
    .map((path) => ({
      path,
      pinned: entry[path].digests?.[tier],
      now: subtreeDigest(branch.body ?? {}, path),
      base: firstValue(base.bodySample, path),
      branch: firstValue(branch.bodySample, path),
    }));
}

/**
 * The first value at or below `path` that is a value, not an object or an array: what a person reads of a subtree.
 * @param {Record<string, string> | undefined} samples
 * @param {string} path
 */
function firstValue(samples, path) {
  if (samples === undefined) return undefined;
  const columns = Object.keys(samples).filter((column) => column === path || isBelow(column, path));
  const value = columns.find((column) => !["@object", "@array", "@text"].includes(samples[column]));
  const shown = value ?? path;
  return samples[shown] === undefined ? undefined : `${shown} = ${samples[shown]}`;
}
