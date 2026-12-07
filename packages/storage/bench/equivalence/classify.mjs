export const CLASSES = [
  "equal",
  "old_dropped",
  "old_extra",
  "old_duplicated",
  "tie_reorder",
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

function counts(values) {
  const map = new Map();
  for (const value of values) map.set(value, (map.get(value) ?? 0) + 1);
  return map;
}

function firstOccurrences(values, keep) {
  const seen = new Set();
  const result = [];
  for (const value of values) {
    if (!keep.has(value) || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function groupOf(projection, id) {
  const index = projection.ids.indexOf(id);
  return projection.groups?.[index];
}

function emptyCounts() {
  return Object.fromEntries(CLASSES.map((name) => [name, 0]));
}

/**
 * Compares the base projection, the branch projection and the optional truth projection of one case.
 * Projections hold hashed IDs (and optional parallel tie groups) and numbers only. A budgeted read also lists the IDs
 * its response names as omitted: a record one side shows and the other names as omitted is `budget_moved`, not a loss.
 */
export function classify({ base, branch, truth, compare = "set" }) {
  const result = emptyCounts();
  const inBase = counts(base.ids);
  const inBranch = counts(branch.ids);
  const truthCounts = truth ? counts(truth.ids) : undefined;
  const inTruth = truthCounts ? new Set(truthCounts.keys()) : undefined;
  const baseOmitted = new Set(base.omitted ?? []);
  const branchOmitted = new Set(branch.omitted ?? []);
  for (const id of new Set([...inBase.keys(), ...inBranch.keys(), ...(inTruth ?? [])])) {
    const b = inBase.get(id) ?? 0;
    const n = inBranch.get(id) ?? 0;
    const t = inTruth?.has(id) ?? false;
    // The mirror of old_dropped: the old path returned an id the truth says must not be there, and the branch does not.
    const oldExtra = b > 0 && n === 0 && inTruth !== undefined && !t;
    if (oldExtra) result.old_extra += 1;
    else if (b > 0 && n === 0) {
      if (branchOmitted.has(id)) result.budget_moved += 1;
      else result.new_dropped += 1;
    }
    if (n > 0 && b === 0) {
      if (baseOmitted.has(id)) result.budget_moved += 1;
      else if (t) result.old_dropped += 1;
      else result.new_extra += 1;
    }
    if (b === 0 && n === 0 && t) result.both_missed += 1;
    if (b > 0 && inTruth !== undefined && !t && !oldExtra) result.truth_disagrees_base += 1;
    if (b > 1 && n === 1) result.old_duplicated += b - 1;
    // Without a truth projection the same multiplicity on both sides is `equal`; a duplicate is only wrong when the truth holds the id once.
    const truthOnce = truthCounts?.get(id) === 1;
    if (b > 1 && n > 1 && truthOnce) result.both_duplicated += n - 1;
    if (n > 1 && n > b && !(b > 1 && truthOnce)) result.new_duplicated += n - Math.max(b, 1);
  }

  if (compare === "sequence") {
    const common = new Set([...inBase.keys()].filter((id) => inBranch.has(id)));
    const baseOrder = firstOccurrences(base.ids, common);
    const branchOrder = firstOccurrences(branch.ids, common);
    const differing = baseOrder.filter((id, index) => id !== branchOrder[index]).length;
    if (differing > 0) {
      const tied =
        base.groups !== undefined &&
        branch.groups !== undefined &&
        baseOrder.every((id, index) => groupOf(base, id) === groupOf(branch, branchOrder[index]));
      if (tied) result.tie_reorder += differing;
      else result.order_changed += differing;
    }
  }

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
 * Checks one case result against its ledger entry.
 * Synthetic tiers need the exact counts of `entry.exact[tier]` (no entry or tier means all zero);
 * a real copy needs only classes the entry allows.
 */
export function judge({ counts: observed, entry, tier, real }) {
  const problems = [];
  const forbidden = FORBIDDEN_CLASSES.reduce((sum, name) => sum + observed[name], 0);
  for (const name of FORBIDDEN_CLASSES) if (observed[name] > 0) problems.push(`forbidden:${name}`);
  const expected = entry?.pending ? entry.before : entry?.exact;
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
    const exact = expected?.[tier] ?? {};
    for (const name of CLASSES) {
      if (name === "equal" || FORBIDDEN_CLASSES.includes(name)) continue;
      const wanted = exact[name] ?? 0;
      if (observed[name] !== wanted) problems.push(`count:${name}:${wanted}:${observed[name]}`);
    }
  }
  return { forbidden, problems, ok: problems.length === 0 };
}
