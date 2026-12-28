/**
 * What a case answered, by id. Parallel arrays (`groups`, `sections`) hold one entry per id.
 *
 * `ids` are the rows of the answer, each named by a key read from the answer: a list's items, a record's id, or an
 * aggregate's non-zero groups ({k : count_k > 0}; a zero count is no row). Invariant I': for a fixed input, `ids` is not
 * a constant function of the database, and `ids` is empty exactly when the answer holds no row that depends on it (a read
 * that finds no record throws, which is also a value). An input, a constant label or the bundle an import is given are not
 * rows. The endpoint mode's hit is |ids| > 0 and relies on it. The write cases (their `ids` are read back after the write)
 * keep I' by the same rule. I' is declared and reviewed, with a fake-store test per case that is called on an empty and on
 * a non-empty database (tests/storage/equivalence-endpoint.test.ts, "a projection's ids are rows of the answer").
 * @typedef {object} Projection
 * @property {string[]} ids
 * @property {Record<string, number>} [facts]
 * @property {string[]} [groups]
 * @property {string[]} [sections]
 * @property {Record<string, number>} [popped]
 * @property {Record<string, { named: string[], more: number }>} [omitted]
 * @property {boolean} [ordered] of a truth: the order of its `ids` is the order the answer must have
 * @property {string[]} [covers] of a truth: the sections it answers for; the ids of any other section have no truth
 */

/**
 * One case's entry of expected-differences.json.
 * @typedef {object} LedgerEntry
 * @property {string[]} [allowed]
 * @property {string} [issue]
 * @property {string} [why]
 * @property {Record<string, Record<string, number>>} [exact]
 * @property {Record<string, Record<string, number>>} [before]
 * @property {boolean} [pending]
 * @property {number} [phase]
 */

export const CLASSES = [
  "equal",
  "old_dropped",
  "old_extra",
  "old_duplicated",
  "tie_reorder",
  "order_corrected",
  "fact_corrected",
  "marker_added",
  "budget_moved",
  "both_missed",
  "both_duplicated",
  "both_fact_wrong",
  "new_dropped",
  "new_extra",
  "new_duplicated",
  "order_changed",
  "fact_wrong",
  "truth_disagrees_base",
];

/** Never allowed, whatever the ledger says. */
export const FORBIDDEN_CLASSES = [
  "new_dropped",
  "new_extra",
  "new_duplicated",
  "order_changed",
  "fact_wrong",
  "truth_disagrees_base",
];

const MARKER_FACTS = new Set(["partial", "unresumable", "examined", "limit"]);

/**
 * @template T
 * @param {Iterable<T>} values
 * @returns {Map<T, number>}
 */
function counts(values) {
  /** @type {Map<T, number>} */
  const map = new Map();
  for (const value of values) map.set(value, (map.get(value) ?? 0) + 1);
  return map;
}

/**
 * @template T
 * @param {Iterable<T>} values
 * @param {Set<T> | Map<T, unknown>} keep
 * @returns {T[]}
 */
function firstOccurrences(values, keep) {
  /** @type {Set<T>} */
  const seen = new Set();
  /** @type {T[]} */
  const result = [];
  for (const value of values) {
    if (!keep.has(value) || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/**
 * @param {Projection} projection
 * @param {string} id
 */
function groupOf(projection, id) {
  const index = projection.ids.indexOf(id);
  return projection.groups?.[index];
}

/**
 * @param {Projection} projection
 * @returns {Map<string, string[]>}
 */
function sectionsOf(projection) {
  /** @type {Map<string, string[]>} */
  const sections = new Map();
  projection.ids.forEach((id, index) => {
    const section = projection.sections?.[index] ?? "";
    const ids = sections.get(section) ?? [];
    if (!ids.includes(id)) ids.push(id);
    sections.set(section, ids);
  });
  return sections;
}

/**
 * Whether the trimmed side's response proves that the budget popped every record of `rest` from `section`. A budget
 * pops a section from its end, so `rest` must be a tail the trimmed side shows nowhere. `popped` counts exactly the
 * records the budget popped (where the response holds such a count): it must be higher by exactly the tail length.
 * Elsewhere `omitted` names some of what the section left out and counts the rest in `more`; that also holds records
 * left out for other reasons, so it only bounds the pops: each tail record must be named, or covered by `more`.
 * @param {string} section
 * @param {string[]} rest
 * @param {Projection} trimmed
 * @param {Projection} other
 * @returns {boolean}
 */
function provesBudgetPops(section, rest, trimmed, other) {
  const shownByTrimmed = new Set(trimmed.ids);
  if (rest.some((id) => shownByTrimmed.has(id))) return false;
  const popped = trimmed.popped?.[section];
  if (popped !== undefined) return popped - (other.popped?.[section] ?? 0) === rest.length;
  const omission = trimmed.omitted?.[section];
  if (!omission) return false;
  const named = new Set(omission.named);
  return rest.filter((id) => !named.has(id)).length <= omission.more;
}

/**
 * The records a byte budget moved into omitted. A projection without `sections` is one section, keyed "".
 * @param {Projection} base
 * @param {Projection} branch
 * @returns {Set<string>}
 */
function budgetMovedIds(base, branch) {
  const baseSections = sectionsOf(base);
  const branchSections = sectionsOf(branch);
  /** @type {Set<string>} */
  const moved = new Set();
  for (const section of new Set([...baseSections.keys(), ...branchSections.keys()])) {
    const baseIds = baseSections.get(section) ?? [];
    const branchIds = branchSections.get(section) ?? [];
    const [longer, shorter, trimmed, other] =
      baseIds.length >= branchIds.length ? [baseIds, branchIds, branch, base] : [branchIds, baseIds, base, branch];
    if (shorter.some((id, index) => longer[index] !== id)) continue;
    const rest = longer.slice(shorter.length);
    if (rest.length > 0 && provesBudgetPops(section, rest, trimmed, other)) for (const id of rest) moved.add(id);
  }
  return moved;
}

/**
 * Whether the truth answers for an id: always, unless it `covers` some sections only and the id is listed in another.
 * @param {{ base: Projection, branch: Projection, truth?: Projection }} sides
 * @returns {(id: string) => boolean}
 */
function judgedByTruth({ base, branch, truth }) {
  if (!truth) return () => false;
  if (!truth.covers) return () => true;
  const covered = new Set(truth.covers);
  const elsewhere = new Set(
    [base, branch].flatMap(({ ids, sections }) => ids.filter((_, index) => !covered.has(sections?.[index] ?? ""))),
  );
  return (id) => !elsewhere.has(id);
}

/**
 * How many places of two orders differ, over the ids both hold.
 * @param {string[]} left
 * @param {string[]} right
 */
function displaced(left, right) {
  const inLeft = new Set(left);
  const common = new Set(right.filter((id) => inLeft.has(id)));
  const others = firstOccurrences(right, common);
  return firstOccurrences(left, common).filter((id, index) => id !== others[index]).length;
}

/**
 * The differences in order. An `ordered` truth decides alone for the ids it answers for: what the branch puts elsewhere
 * is `order_changed`, also where both builds agree. For the others only rows tied on every key (`groups`) may change
 * places, where the case compares a sequence.
 * @param {{ base: Projection, branch: Projection, truth?: Projection, compare: "set" | "sequence" }} sides
 * @param {(id: string) => boolean} judged
 * @returns {{ tie_reorder: number, order_corrected: number, order_changed: number }}
 */
function orderCounts({ base, branch, truth, compare }, judged) {
  const result = { tie_reorder: 0, order_corrected: 0, order_changed: 0 };
  const decided = truth?.ordered ? judged : () => false;
  if (truth?.ordered) {
    result.order_changed = displaced(branch.ids, truth.ids);
    if (result.order_changed === 0) result.order_corrected = displaced(base.ids.filter(decided), branch.ids);
  }
  if (compare !== "sequence") return result;
  const baseIds = base.ids.filter((id) => !decided(id));
  const differing = displaced(baseIds, branch.ids);
  if (differing === 0) return result;
  const inBase = new Set(baseIds);
  const common = new Set(branch.ids.filter((id) => inBase.has(id)));
  const branchOrder = firstOccurrences(branch.ids, common);
  const tied =
    base.groups !== undefined &&
    branch.groups !== undefined &&
    firstOccurrences(baseIds, common).every((id, index) => groupOf(base, id) === groupOf(branch, branchOrder[index]));
  result[tied ? "tie_reorder" : "order_changed"] += differing;
  return result;
}

function emptyCounts() {
  return Object.fromEntries(CLASSES.map((name) => [name, 0]));
}

/**
 * Compares the base projection, the branch projection and the optional truth projection of one case.
 * Projections hold hashed IDs (and optional parallel tie groups and section names) and numbers only. A budgeted read
 * also carries, per section, what its response says the budget popped (`popped`, `omitted`): a section's tail that one
 * side shows and the other side's response proves popped is `budget_moved`, not a loss (see provesBudgetPops); any
 * other difference is still `new_dropped` or `new_extra`.
 * @param {{ base: Projection, branch: Projection, truth?: Projection, compare?: "set" | "sequence" }} input
 * @returns {Record<string, number>} the count of ids in each of CLASSES
 */
export function classify({ base, branch, truth, compare = "set" }) {
  const result = emptyCounts();
  const inBase = counts(base.ids);
  const inBranch = counts(branch.ids);
  const truthCounts = truth ? counts(truth.ids) : undefined;
  const inTruth = truthCounts ? new Set(truthCounts.keys()) : undefined;
  const judged = judgedByTruth({ base, branch, truth });
  const moved = budgetMovedIds(base, branch);
  for (const id of new Set([...inBase.keys(), ...inBranch.keys(), ...(inTruth ?? [])])) {
    const b = inBase.get(id) ?? 0;
    const n = inBranch.get(id) ?? 0;
    const t = inTruth?.has(id) ?? false;
    // The mirror of old_dropped: the old path returned an id the truth says must not be there, and the branch does not.
    const oldExtra = b > 0 && n === 0 && judged(id) && !t;
    if (oldExtra) result.old_extra += 1;
    else if (b > 0 && n === 0) {
      if (moved.has(id)) result.budget_moved += 1;
      else result.new_dropped += 1;
    }
    if (n > 0 && b === 0) {
      if (moved.has(id)) result.budget_moved += 1;
      else if (t) result.old_dropped += 1;
      else result.new_extra += 1;
    }
    if (b === 0 && n === 0 && t) result.both_missed += 1;
    if (b > 0 && judged(id) && !t && !oldExtra) result.truth_disagrees_base += 1;
    if (b > 1 && n === 1) result.old_duplicated += b - 1;
    // Without a truth projection the same multiplicity on both sides is `equal`; a duplicate is only wrong when the truth holds the id once.
    const truthOnce = truthCounts?.get(id) === 1;
    if (b > 1 && n > 1 && truthOnce) result.both_duplicated += n - 1;
    if (n > 1 && n > b && !(b > 1 && truthOnce)) result.new_duplicated += n - Math.max(b, 1);
  }

  Object.assign(result, orderCounts({ base, branch, truth, compare }, judged));

  const baseFacts = base.facts ?? {};
  const branchFacts = branch.facts ?? {};
  const truthFacts = truth?.facts;
  for (const key of new Set([...Object.keys(baseFacts), ...Object.keys(branchFacts)])) {
    if (MARKER_FACTS.has(key)) continue;
    const b = baseFacts[key];
    const n = branchFacts[key];
    const t = truthFacts?.[key];
    if (b === n) {
      if (t !== undefined && b !== t) result.both_fact_wrong += 1;
    } else if (t !== undefined && n === t) {
      result.fact_corrected += 1;
    } else {
      result.fact_wrong += 1;
    }
  }

  const baseMarked = (baseFacts.partial ?? 0) === 1 || (baseFacts.unresumable ?? 0) === 1;
  const branchMarked = (branchFacts.partial ?? 0) === 1 || (branchFacts.unresumable ?? 0) === 1;
  if (branchMarked && !baseMarked) {
    const outsideBase = (truth?.ids ?? []).some((id) => !inBase.has(id));
    if (outsideBase) result.marker_added += 1;
    else result.fact_wrong += 1;
  } else if (baseMarked && !branchMarked) {
    result.fact_wrong += 1;
  }

  const others = CLASSES.filter((name) => name !== "equal").some((name) => result[name] > 0);
  result.equal = others ? 0 : 1;
  return result;
}

/**
 * The counts a ledger entry expects of each tier: its `before` while the entry is pending, its `exact` once it is not.
 * @param {LedgerEntry | undefined} entry
 * @returns {Record<string, Record<string, number>> | undefined}
 */
export function expectedOf(entry) {
  return entry?.pending ? entry.before : entry?.exact;
}

/**
 * Checks one case result against its ledger entry.
 * Synthetic tiers need the exact counts of `entry.exact[tier]` (no entry or tier means all zero);
 * a real copy needs only classes the entry allows.
 * @param {{ counts: Record<string, number>, entry?: LedgerEntry, tier?: string, real?: boolean }} input
 * @returns {{ forbidden: number, problems: string[], ok: boolean }}
 */
export function judge({ counts: observed, entry, tier, real }) {
  const problems = [];
  const forbidden = FORBIDDEN_CLASSES.reduce((sum, name) => sum + observed[name], 0);
  for (const name of FORBIDDEN_CLASSES) if (observed[name] > 0) problems.push(`forbidden:${name}`);
  const expected = expectedOf(entry);
  // A real copy may show any class the ledger expects on a synthetic tier (unconverted or marker-only rows included).
  const allowed = new Set([
    ...(entry?.allowed ?? []),
    ...Object.values(expected ?? {}).flatMap((tierCounts) => Object.keys(tierCounts ?? {})),
  ]);
  if (real) {
    for (const name of CLASSES) {
      if (name === "equal" || FORBIDDEN_CLASSES.includes(name)) continue;
      if (observed[name] > 0 && !allowed.has(name)) problems.push(`unlisted:${name}`);
    }
  } else {
    const exact = (tier === undefined ? undefined : expected?.[tier]) ?? {};
    for (const name of CLASSES) {
      if (name === "equal" || FORBIDDEN_CLASSES.includes(name)) continue;
      const wanted = exact[name] ?? 0;
      if (observed[name] !== wanted) problems.push(`count:${name}:${wanted}:${observed[name]}`);
    }
  }
  return { forbidden, problems, ok: problems.length === 0 };
}
