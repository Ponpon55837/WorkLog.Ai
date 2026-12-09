import { readFileSync } from "node:fs";
import { join } from "node:path";

// The read-work gates shared by the scale bench, scale-compare, the read-paths work baseline and its base-branch check
// (docs/testing.md, "讀取工作量"). Tolerances live here, not in the baseline file, so editing the file cannot widen them.

/**
 * The phase of the 1.8 redesign (#659) in progress. A known violation or listed growth attributed to an earlier phase
 * has outlived the phase that was to remove it and fails (scale.bench.mjs, read-budgets.test.ts); raise this in the
 * commit that closes a phase.
 */
export const CURRENT_PHASE = 1;

/** Why an entry attributed to `phase` no longer holds, or undefined. */
export function phaseEnded(phase) {
  if (!Number.isInteger(phase)) return `has no phase (an integer)`;
  return phase < CURRENT_PHASE ? `phase ${phase} has ended (the current phase is ${CURRENT_PHASE})` : undefined;
}

/** Two tiers of one case: a bounded read runs the same statements, and its VM steps stay within 1.25 x + 500. */
export const GROWTH = { executionsSlack: 2, vmFactor: 1.25, vmSlack: 500 };

/**
 * Allowed difference between a baseline value and a measurement of the same case on the same data, per measure:
 * `factor` of the baseline, at most `cap`, plus `slack`. The seeded read-paths data (seeded ids, pinned clock) measured
 * the same values in every run, including under full CPU load (docs/testing.md, "讀取工作量"), so the counts are exact.
 * VM steps keep a small band so a change of a few steps (an unrelated trigger, a reordered predicate) needs no recorded
 * raise. The cap keeps the band from growing with the case: one extra full scan of 5,000 Sessions inside an existing
 * statement costs 15,511 to 20,010 VM steps (synthetic table, red team F4), above the widest band (5,050). The
 * regressions this guards against (K2: VM steps 2x, F3: executions 26x) are far outside it. `changes` (rows written,
 * FTS5's shadow-table writes included) is exact like the other counts. `ftsSegments` is the number of FTS5 segments in
 * the search index of each database the case wrote, after it ran: FTS5's own reads (a MATCH walks every segment's
 * doclists) are invisible to the statement that runs them, and fewer merges write fewer rows (`changes` goes down)
 * while every later read walks more segments, so the segment count is exact too and says what `changes` alone would
 * call an improvement (red team M5: automerge off took 4,000 inserts from 10 to 94 segments, reads 10x slower).
 */
export const BASELINE_TOLERANCE = {
  executions: { factor: 0, cap: 0, slack: 0 },
  rows: { factor: 0, cap: 0, slack: 0 },
  bytes: { factor: 0, cap: 0, slack: 0 },
  vmSteps: { factor: 0.02, cap: 5000, slack: 50 },
  changes: { factor: 0, cap: 0, slack: 0 },
  appliesToUnits: { factor: 0, cap: 0, slack: 0 },
  ftsSegments: { factor: 0, cap: 0, slack: 0 },
  aggregatedRows: { factor: 0, cap: 0, slack: 0 },
};

/**
 * The measures the work baseline records: every one above but `aggregatedRows` (the rows an exact COUNT(*) aggregated),
 * which only the scale bench's `aggregated` ceilings bound; the baseline's VM steps already see a count's work.
 */
export const BASELINE_MEASURES = Object.keys(BASELINE_TOLERANCE).filter((measure) => measure !== "aggregatedRows");

/** Why `big` did more SQL work than `small` (two tiers of one case), or undefined. VM steps only when both have them. */
export function workGrowth(small, big) {
  if (big.statements > small.statements + GROWTH.executionsSlack)
    return `executions ${small.statements} -> ${big.statements} (limit +${GROWTH.executionsSlack})`;
  if (
    small.vmSteps !== undefined &&
    big.vmSteps !== undefined &&
    big.vmSteps > GROWTH.vmFactor * small.vmSteps + GROWTH.vmSlack
  )
    return `VM steps ${small.vmSteps} -> ${big.vmSteps} (${(big.vmSteps / small.vmSteps).toFixed(2)}x, limit ${GROWTH.vmFactor}x + ${GROWTH.vmSlack})`;
  return undefined;
}

/**
 * The finalize transaction's work at the largest tier against S, or undefined when it holds. One finalize writes the
 * same rows whatever the database holds, so `rows(N) = rows(S)`. Its VM steps are `c(input) + 0 x depth(N)`: every
 * B-tree it reads or writes is reached by a seek or an insert, one VM step at any depth, so the depth that grows as
 * log(N) adds pages read and WAL frames written but no steps, and any other growth is a scan. Both are compared exactly.
 * Without `StatementSync.stat` (before Node 26.8) only the rows are.
 */
export function finalizeWorkGrowth(small, large, largest) {
  const grew = [];
  if (large.rows !== small.rows) grew.push(`rows ${small.rows} at S, ${large.rows} at ${largest}`);
  if (small.vmSteps !== undefined && large.vmSteps !== small.vmSteps)
    grew.push(`VM steps ${small.vmSteps} at S, ${large.vmSteps} at ${largest}`);
  return grew.length > 0 ? grew.join("; ") : undefined;
}

/** A recorded or measured amount of work: a non-negative safe integer (red team gates round 4, H1). */
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/**
 * The band a measurement of `baseline` may fall in. `baseline` must be a count: a string made `+` concatenate
 * ("5000" + 150 is "5000150"), so a quoted value widened every gate 10 to 1,000 times (red team gates round 4, H1).
 */
export function toleranceBand(measure, baseline) {
  if (!isCount(baseline)) throw new TypeError(`${measure}: ${shown(baseline)} is not a count (a non-negative integer)`);
  const { factor, cap, slack } = BASELINE_TOLERANCE[measure];
  const width = Math.min(Math.ceil(baseline * factor), cap) + slack;
  return { low: baseline - width, high: baseline + width };
}

const ISSUE = /^#\d+$/;

/** What a pending deadline is checked against: the repository's package.json version. */
export function workClock(repositoryRoot) {
  const { version } = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
  return { version };
}
const VERSION = /^\d+\.\d+\.\d+$/;

function compareVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

/** The first release of the minor line after `version`'s: 1.7.28 -> 1.8.0. */
function nextMinor(version) {
  const [major, minor] = version.split(".").map(Number);
  return `${major}.${minor + 1}.0`;
}

/**
 * Why a case's `pending` mark does not hold, or undefined. A pending case may sit below its band (a stale value need
 * not be re-recorded until the work it waits for lands), never above it, so the mark must say why (`reason`), under
 * which issue, and until which release: `until` is a version no later than the next minor release (x.(y+1).0) of the
 * repository's package.json, and the mark ends when package.json reaches it. So a mark lives at most until the next
 * minor release, and an ended mark fails.
 */
export function pendingProblem(name, pending, { version }) {
  if (pending === undefined) return undefined;
  const shape = `pending: { reason, issue: "#n", until: "<release x.y.z, at most ${nextMinor(version)}>" }`;
  if (typeof pending !== "object" || pending === null) return `${name}: pending must be an object (${shape})`;
  const { reason, issue, until } = pending;
  if (typeof reason !== "string" || reason.trim() === "" || typeof issue !== "string" || !ISSUE.test(issue))
    return `${name}: pending needs a reason and an issue (${shape})`;
  if (typeof until !== "string" || !VERSION.test(until)) return `${name}: pending needs a release deadline (${shape})`;
  if (compareVersions(version, until) >= 0)
    return `${name}: pending ended at ${until} (${reason}, ${issue}); re-record the case or remove the mark`;
  if (compareVersions(until, nextMinor(version)) > 0)
    return `${name}: pending until ${until} outlives the next minor release ${nextMinor(version)} (${shape})`;
  return undefined;
}

/** `pendingProblem` for every case of a baseline. */
export function pendingProblems(baseline, clock) {
  return Object.entries(baseline.cases ?? {}).flatMap(
    ([name, entry]) => pendingProblem(name, entry.pending, clock) ?? [],
  );
}

/**
 * Compares measured cases with the baseline's. A value above its band is a regression; below it, a stale baseline
 * (it would hide the next regression up to its old value); both fail. A measure on one side only fails too: a measure
 * the baseline lacks guards nothing, and one the run lacks was not checked (VM steps before Node 26.8 fail separately).
 * A case missing on either side is listed. A pending case may be stale until its deadline (`pendingProblem`), but a
 * regression fails it like any other: the mark waits for lower work, it never excuses more.
 */
export function compareToBaseline(baselineCases, measuredCases, clock) {
  const regressions = [];
  const stale = [];
  const missing = [];
  for (const [name, measured] of Object.entries(measuredCases)) {
    const baseline = baselineCases[name];
    if (!baseline) {
      missing.push(`${name}: measured but not in the baseline`);
      continue;
    }
    if (baseline.pending !== undefined) {
      const problem = pendingProblem(name, baseline.pending, clock);
      if (problem) missing.push(problem);
    }
    for (const measure of BASELINE_MEASURES) {
      if (measured[measure] === undefined && baseline[measure] === undefined) continue;
      if (baseline[measure] === undefined) {
        missing.push(`${name}: ${measure} measured but not in the baseline`);
        continue;
      }
      if (measured[measure] === undefined) {
        missing.push(`${name}: ${measure} in the baseline but not measured`);
        continue;
      }
      const band = toleranceBand(measure, baseline[measure]);
      const line = `${name}: ${measure} ${measured[measure]} against the baseline ${baseline[measure]} (allowed ${band.low}..${band.high})`;
      if (measured[measure] > band.high) regressions.push(line);
      else if (measured[measure] < band.low && baseline.pending === undefined) stale.push(line);
    }
  }
  for (const name of Object.keys(baselineCases))
    if (!(name in measuredCases)) missing.push(`${name}: in the baseline but not measured`);
  return { regressions, stale, missing };
}

function explains(entry) {
  return (
    typeof entry.reason === "string" &&
    entry.reason.trim() !== "" &&
    typeof entry.issue === "string" &&
    ISSUE.test(entry.issue)
  );
}

// A record is the raise or retirement it allows; its reason and issue may be reworded later, never dropped. Records
// with the same measure, from and to are interchangeable, so a raised list is a multiset of them: two records of one
// step are two raises with their own reasons (the base's B32 gate and a later merge both took a case 274 -> 275), and
// each explains one (contracts round 3, L5). A base record the head's rules cannot read as one (from or to not a
// count, so isCount says no) is the base's for its measure whatever from and to it holds, and one with no measure is
// the base's for every measure: what the base wrote unreadably is matched loosely, never by guessing at its text
// (round 10, L1, L3: "1,000", "1000n", a missing from all read as the same record once the head fixes them).
const recordKey = (entry) => JSON.stringify([entry.measure, String(entry.from), String(entry.to)]);
const baseKeyOf = (record) =>
  typeof record.measure !== "string"
    ? "*"
    : isCount(record.from) && isCount(record.to)
      ? recordKey(record)
      : JSON.stringify([record.measure, "*"]);
const lookupKeys = (record) => [recordKey(record), JSON.stringify([record.measure, "*"]), "*"];
const retiredKey = (entry) => JSON.stringify([entry.name, entry.renamedTo ?? null]);

/**
 * The measures a known violation's ceiling bounds, per gate, as [report field, baseline measure]: what the scale bench
 * and read-budgets.test.ts compare (`knownCeilingProblems`). A ceiling records these and nothing else, so the ledger
 * tracks only values a gate reads (red team gates round 4, L6: 75 of 92 records were for measures no gate compared).
 */
export const CEILING_MEASURES = {
  growth: [
    ["statements", "executions"],
    ["vmSteps", "vmSteps"],
  ],
  rows: [["rows", "rows"]],
  aggregated: [["aggregatedRows", "aggregatedRows"]],
  budget: [
    ["rows", "rows"],
    ["bytes", "bytes"],
  ],
};
const GATES = new Set([...Object.keys(CEILING_MEASURES), "write"]);

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const shown = (value) => (typeof value === "number" ? String(value) : JSON.stringify(value));

/** A count's problem at `where`, if any. */
function countProblems(where, value) {
  return isCount(value) ? [] : [`${where}: ${shown(value)} is not a count (a non-negative integer)`];
}

/**
 * The problems of a `raised` list whose records may name `measures`; `extra` checks each record's other fields. Two
 * records of one step are two raises only with different reasons: the same record listed twice would explain the step
 * twice (see recordKey).
 */
function recordProblems(where, raised, measures, extra = () => []) {
  if (raised === undefined) return [];
  if (!Array.isArray(raised)) return [`${where}: raised must be a list`];
  const seen = new Set();
  return raised.flatMap((record) => {
    const at = `${where}: raised ${JSON.stringify(record)}`;
    if (!isObject(record)) return [`${at}: not an object`];
    const reason = typeof record.reason === "string" ? record.reason.trim() : record.reason;
    const cause = JSON.stringify([record.tier, record.state, recordKey(record), record.issue, reason]);
    const twice = seen.has(cause);
    seen.add(cause);
    return [
      ...(measures.includes(record.measure) ? [] : [`${at}: measure must be one of ${measures.join(", ")}`]),
      ...countProblems(`${at}: from`, record.from),
      ...countProblems(`${at}: to`, record.to),
      ...(isCount(record.from) && isCount(record.to) && record.from >= record.to
        ? [`${at}: from must be below to`]
        : []),
      ...(explains(record) ? [] : [`${at}: needs an issue ("#n") and a reason`]),
      ...(twice ? [`${at}: listed twice; a second record of the same step needs its own reason`] : []),
      ...extra(record, at),
    ];
  });
}

/** The problems of a work baseline (work-baseline.json): every value and every record's from and to a count. */
function baselineProblems(file) {
  if (!isObject(file) || !isObject(file.cases ?? {})) return ["the file needs { cases: { <case>: { ... } } }"];
  return Object.entries(file.cases ?? {}).flatMap(([name, entry]) => {
    if (!isObject(entry)) return [`${name}: not an object`];
    return [
      ...BASELINE_MEASURES.flatMap((measure) =>
        entry[measure] === undefined ? [] : countProblems(`${name}: ${measure}`, entry[measure]),
      ),
      ...recordProblems(name, entry.raised, BASELINE_MEASURES),
    ];
  });
}

/**
 * The problems of a known-violations file (scale-known-violations.json, read-budget-known-growth.json):
 *
 * - An entry listed twice under one case and gate. Every reader takes one of the two (the scale bench the first, a
 *   flattening the last), so a raised copy put first moved the ceiling the bench used while the history check saw the
 *   old one (red team round 3, H1).
 * - An entry without an issue and a note: a new entry is a new exemption from its gate, so it says why like a raise
 *   does (red team round 4, L2).
 * - A ceiling (`at[tier][state]`) with a field its gate does not compare (CEILING_MEASURES), or a value that is not a
 *   count; a record that is not a count, or names another measure, tier or state (red team round 4, H1, L6).
 * - An `onlyAt` that names no tier of the entry's `at` (round 5, L3).
 */
function ceilingProblems(file) {
  if (!isObject(file)) return ["the file needs { <case>: [ { gate, phase, issue, note, at } ] }"];
  const problems = [];
  for (const [name, entries] of Object.entries(file)) {
    if (!Array.isArray(entries)) {
      problems.push(`${name}: must be a list of entries`);
      continue;
    }
    const seen = new Set();
    for (const entry of entries) {
      if (!isObject(entry) || !GATES.has(entry.gate)) {
        problems.push(`${name}: ${JSON.stringify(entry?.gate)} is not a gate (${[...GATES].join(", ")})`);
        continue;
      }
      const where = `${name} (${entry.gate})`;
      if (seen.has(entry.gate)) problems.push(`${where}: listed twice; a case has one entry per gate`);
      seen.add(entry.gate);
      if (!(
        typeof entry.issue === "string" &&
        ISSUE.test(entry.issue) &&
        typeof entry.note === "string" &&
        entry.note.trim() !== ""
      ))
        problems.push(`${where}: needs an issue ("#n") and a note saying why the gate is excused`);
      // The scale bench skips its "now passes" check below the tier `onlyAt` names, so it must be a tier the entry
      // bounds (red team gates round 5, L3).
      if (
        entry.onlyAt !== undefined &&
        !(isObject(entry.at) && typeof entry.onlyAt === "string" && Object.hasOwn(entry.at, entry.onlyAt))
      )
        problems.push(`${where}: onlyAt ${JSON.stringify(entry.onlyAt)} must name a tier of its at`);
      const fields = (CEILING_MEASURES[entry.gate] ?? []).map(([field]) => field);
      const measures = (CEILING_MEASURES[entry.gate] ?? []).map(([, measure]) => measure);
      if (entry.at !== undefined && !isObject(entry.at))
        problems.push(`${where}: at must be { <tier>: { <state>: ... } }`);
      for (const [tier, states] of Object.entries(isObject(entry.at) ? entry.at : {}))
        for (const [state, work] of Object.entries(isObject(states) ? states : { "": states })) {
          const at = `${where} at ${tier} (${state})`;
          if (!STAT_STATES.includes(state) || !isObject(work)) {
            problems.push(`${at}: a ceiling is { <tier>: { ${STAT_STATES.join(" | ")}: { ${fields.join(", ")} } } }`);
            continue;
          }
          for (const [field, value] of Object.entries(work))
            problems.push(
              ...(fields.includes(field)
                ? countProblems(`${at}: ${field}`, value)
                : [
                    `${at}: ${field} is not compared by the ${entry.gate} gate (it bounds ${fields.join(", ") || "nothing"}); remove it`,
                  ]),
            );
        }
      problems.push(
        ...recordProblems(where, entry.raised, measures, (record, at) =>
          typeof record.tier === "string" && STAT_STATES.includes(record.state)
            ? []
            : [`${at}: needs a tier and a state (${STAT_STATES.join(", ")})`],
        ),
      );
    }
  }
  return problems;
}

/**
 * The problems of a record file as its readers take it: the test:work baseline (`kind` "baseline", read with
 * readBaseline) or a known-violations file ("ceilings", read with readKnownViolations). The history check judges the
 * head with the same function, so every reader refuses the same files.
 */
export function recordFileProblems(kind, file) {
  return kind === "baseline" ? baselineProblems(file) : ceilingProblems(file);
}

/** Parses a known-violations file, refusing one with problems (`recordFileProblems`). */
export function readKnownViolations(text, label = "scale-known-violations.json") {
  const knownViolations = JSON.parse(text);
  const problems = ceilingProblems(knownViolations);
  if (problems.length > 0) throw new Error(`${label}: ${problems.join("; ")}`);
  return knownViolations;
}

/** A record whose measure is one of `measures` and whose from and to are counts, as a ledger reads it. */
const isRecord = (record, measures) =>
  isObject(record) && measures.includes(record.measure) && isCount(record.from) && isCount(record.to);

/**
 * The two kinds of record file as ledgers of keys. A key is a baseline case, or a known violation's entry, tier and
 * state (`<case> (<gate>) at <tier> (<state>)`, statements as `executions`, the entry's `raised` of that tier and state),
 * with the measures its gate compares (CEILING_MEASURES). Its `group` is what leaves the file as a whole: a baseline
 * case (only through `retired`), a known violation's entry (freely: the gate it excused applies again, which is
 * stricter). `scope` is what a record of the key carries besides its measure, from and to.
 *
 * A record that is not one as the head's rules take it (isRecord: a measure of the key, from and to counts) is not
 * read; nothing is converted. The head passed recordFileProblems, so this leaves out nothing there.
 */
const LEDGERS = {
  baseline: {
    rows: (file) =>
      Object.entries(isObject(file?.cases) ? file.cases : {}).map(([name, entry]) => ({
        name,
        item: name,
        group: name,
        scope: {},
        values: Object.fromEntries(BASELINE_MEASURES.flatMap((m) => (entry?.[m] === undefined ? [] : [[m, entry[m]]]))),
        raised: (Array.isArray(entry?.raised) ? entry.raised : []).filter((record) =>
          isRecord(record, BASELINE_MEASURES),
        ),
      })),
    rawRaised: (file) =>
      Object.entries(isObject(file?.cases) ? file.cases : {}).flatMap(([name, entry]) =>
        (Array.isArray(entry?.raised) ? entry.raised : []).filter(isObject).map((record) => [name, record]),
      ),
    groups: (file) => Object.keys(isObject(file?.cases) ? file.cases : {}),
    retired: (file) => (Array.isArray(file?.retired) ? file.retired : []),
  },
  ceilings: {
    rows: (file) =>
      Object.entries(isObject(file) ? file : {}).flatMap(([name, entries]) =>
        (Array.isArray(entries) ? entries.filter(isObject) : []).flatMap((entry) => {
          // An older version is read whatever its gate says (`constructor` is not a gate's measures).
          const compared = Object.hasOwn(CEILING_MEASURES, entry.gate) ? CEILING_MEASURES[entry.gate] : [];
          const measures = compared.map(([, measure]) => measure);
          return Object.entries(isObject(entry.at) ? entry.at : {}).flatMap(([tier, states]) =>
            Object.entries(isObject(states) ? states : {}).map(([state, work]) => ({
              name: `${name} (${entry.gate}) at ${tier} (${state})`,
              item: `${name} (${entry.gate})`,
              group: `${name} (${entry.gate})`,
              scope: { tier, state },
              values: Object.fromEntries(
                compared.flatMap(([field, measure]) => (work?.[field] === undefined ? [] : [[measure, work[field]]])),
              ),
              raised: (Array.isArray(entry.raised) ? entry.raised : [])
                .filter((record) => isRecord(record, measures) && record.tier === tier && record.state === state)
                .map(({ measure, from, to, issue, reason }) => ({ measure, from, to, issue, reason })),
            })),
          );
        }),
      ),
    rawRaised: (file) =>
      Object.entries(isObject(file) ? file : {}).flatMap(([name, entries]) =>
        (Array.isArray(entries) ? entries.filter(isObject) : []).flatMap((entry) =>
          (Array.isArray(entry.raised) ? entry.raised : []).filter(isObject).map((record) => {
            // The tier and state when they are a row the entry has at the base; any other value (text in another
            // case, a tier it does not have, no state) names no row, so the record counts for the whole item.
            const row =
              typeof record.tier === "string" &&
              typeof record.state === "string" &&
              isObject(entry.at) &&
              Object.hasOwn(entry.at, record.tier) &&
              isObject(entry.at[record.tier]) &&
              Object.hasOwn(entry.at[record.tier], record.state);
            return [`${name} (${entry.gate})`, record, row ? `${record.tier}|${record.state}` : "*"];
          }),
        ),
      ),
    groups: (file) =>
      Object.entries(file).flatMap(([name, entries]) => entries.map((entry) => `${name} (${entry.gate})`)),
    retired: () => [],
  },
};

/**
 * Whether `records` (raises of one measure) carry a value from `floor` up to `now`: each record starts inside the band
 * of what the floor and the records before it reached. A record may start below the floor: the branch's own check
 * floors at the branch's lowest value, a pull request's merge or the merge pushed to main at the target's, and the
 * record written for the lower one serves both (red team gates round 5, M1). So `from` bounds a record's start from
 * above (a record cannot claim a smaller raise than the value made), not from below: a record from 0 lets the branch
 * lower the key and raise it back to its `to` again, never past it (round 6, L1).
 */
function covers(measure, records, floor, now) {
  let reach = toleranceBand(measure, floor).high;
  const left = records.filter((entry) => explains(entry) && entry.to > entry.from);
  for (let grown = true; grown && now > reach;) {
    grown = false;
    for (const entry of left.splice(0))
      if (entry.from <= reach) {
        reach = Math.max(reach, toleranceBand(measure, entry.to).high);
        grown = true;
      } else left.push(entry);
  }
  return now <= reach;
}

/**
 * The problems of a record file's `head` against its `history`: every version since the merge base, the merge base's
 * own first (`[{ label, file }]`, `file` undefined for a version that is not JSON; scripts/check-work-baseline.mjs). `kind` is "baseline" (work-baseline.json) or
 * "ceilings" (scale-known-violations.json, read-budget-known-growth.json). The file is a ledger, so the head is judged
 * against every value a key had anywhere in the history, not against one parent: a value removed and added back, or a
 * case retired and revived, is judged against what it was before (red team round 3, M1).
 *
 * - The head is well formed as its readers take it (`recordFileProblems`: counts, no key twice, an issue and a note
 *   for each known violation, an `onlyAt` naming a tier); nothing else is judged until it is. These rules bind the
 *   head only: an older version is a fact that passed the rules of its day, so one a later, stricter rule refuses
 *   (an `onlyAt` without its tier, a measure no gate compares any more) still counts. Its values are read
 *   one by one with the same isCount, nothing converted: a value that is not a count is not read, and
 *   only a version that is not JSON at all (a syntax error, a BOM) is left out. The merge base is what the change
 *   started from, so there a version that is not JSON fails the check instead; a value that is not a count reads as no
 *   value, as a key that was not there (round 8, M2; red team gates round 6, H1). Its records are read raw (rawRaised): by
 *   item and measure, from and to, whatever shape they have now, so the head cannot complete an old record and use it
 *   (round 8, M1).
 * - A head value above the band of the key's lowest value in the history needs `raised` entries (with a reason and an
 *   issue) that the merge base did not have under the key or any name it was renamed from, and that carry the value
 *   from that lowest value up to the head's, each step from inside the band of the last. A pending mark does not
 *   exempt a case. The problem names the one record that would carry it (the tools write a record only from the value
 *   the file holds, so a floor the file no longer holds, as after a merge that took the higher side, is written by
 *   hand; round 4, L3).
 * - `retired` entries, and `raised` entries the merge base did not have, are append-only: one that any version had
 *   must still be at the head (round 3, L1), so a retired baseline case cannot come back under its name. A record the
 *   merge base already had explains no raise, so it may go (round 4, L7).
 * - A key any version had must stay at the head, unless its group left: a baseline case only through a `retired` entry
 *   (`renamedTo` names the case that takes its history: the new name is judged against both), a known violation's
 *   entry freely. A measure any version of a staying key had must stay.
 * New keys and lowered values need nothing. Pending marks are checked on their own (`pendingProblems`).
 */
export function ledgerProblems(kind, history, head) {
  const ledger = LEDGERS[kind];
  const malformed = recordFileProblems(kind, head);
  if (malformed.length > 0) return malformed;
  const problems = [];
  const headRows = new Map(ledger.rows(head).map((row) => [row.name, row]));
  const headGroups = new Set(ledger.groups(head));
  const retired = new Map();
  const retiredKeys = new Set();
  for (const entry of ledger.retired(head)) {
    if (typeof entry?.name !== "string" || !explains(entry)) {
      problems.push(`retired ${JSON.stringify(entry)}: needs { name, issue: "#n", reason } (renamedTo for a rename)`);
      continue;
    }
    if (headRows.has(entry.name))
      problems.push(`${entry.name}: listed in retired but still in the baseline; a retired case cannot come back`);
    if (entry.renamedTo !== undefined && !headRows.has(entry.renamedTo))
      problems.push(`${entry.name}: renamed to "${entry.renamedTo}", which is not in the baseline`);
    retired.set(entry.name, entry);
    retiredKeys.add(retiredKey(entry));
  }
  if (history.length > 0 && history[0].file === undefined)
    return [
      ...problems,
      `the file is not JSON at the base (${history[0].label}), so nothing says what the change started from; if the base is a commit on main, revert it (docs/testing.md)`,
    ];
  // What the merge base already had, read as it was: its raw raised lists, by item and record, whatever shape the record
  // has now (a record the current rules would not read is still one the base had), counted: a multiset (recordKey).
  const baseRecords = new Map();
  for (const [item, record, scope] of history.length > 0 ? ledger.rawRaised(history[0].file) : []) {
    const key = `${item}|${scope ?? "*"}|${baseKeyOf(record)}`;
    baseRecords.set(key, (baseRecords.get(key) ?? 0) + 1);
  }
  // The records of `raised` the base did not have, for an item known as any of `items` at `scope` (round 9, M1: a base
  // record naming a tier and state only covers that tier and state; one that does not name both covers the item at
  // any). Multiset difference: each base record of a step takes one head record of that step, so a head that holds a
  // step once more than the base added that record (contracts round 3, L5). A base record read loosely (its measure or
  // every measure, round 10) takes every head record it matches, as before.
  const beyondBase = (items, scope, raised) => {
    const taken = new Map();
    return raised.filter((record) => {
      const keys = items.flatMap((item) =>
        [scope?.tier === undefined ? "*" : `${scope.tier}|${scope.state}`, "*"].flatMap((s) =>
          lookupKeys(record).map((key, index) => ({ key: `${item}|${s}|${key}`, loose: index > 0 })),
        ),
      );
      if (keys.some(({ key, loose }) => loose && baseRecords.has(key))) return false;
      const free = keys.find(({ key, loose }) => !loose && (baseRecords.get(key) ?? 0) > (taken.get(key) ?? 0));
      if (!free) return true;
      taken.set(free.key, (taken.get(free.key) ?? 0) + 1);
      return false;
    });
  };
  // Every value and record each key had, with where it had it; a record the merge base had is not kept.
  const seen = new Map();
  for (const { label, file } of history) {
    if (file === undefined) continue;
    for (const entry of ledger.retired(file))
      if (typeof entry?.name === "string" && !retiredKeys.has(retiredKey(entry))) {
        retiredKeys.add(retiredKey(entry));
        problems.push(
          `retired ${entry.name}: recorded at ${label} but gone from the head; retired entries are append-only`,
        );
      }
    for (const row of ledger.rows(file)) {
      const known = seen.get(row.name) ?? { group: row.group, values: [], raised: [] };
      // A value that is not a count is read as no value (nothing is converted), as if the key had not been there.
      const values = {};
      for (const [measure, value] of Object.entries(row.values)) if (isCount(value)) values[measure] = value;
      known.values.push({ label, values });
      // The records this version added since the base, kept when they differ from the last version's.
      const records = beyondBase([row.item], row.scope, row.raised);
      const last = known.raised.at(-1);
      if (records.length > 0 && JSON.stringify(records.map(recordKey)) !== JSON.stringify(last?.records.map(recordKey)))
        known.raised.push({ label, records });
      seen.set(row.name, known);
    }
  }
  for (const [name, known] of seen) {
    if (headRows.has(name)) continue;
    if (kind === "ceilings" ? headGroups.has(known.group) : !retired.has(name))
      problems.push(
        kind === "ceilings"
          ? `${name}: gone from the head while its entry stays; a tier, state or entry stays or leaves whole`
          : `${name}: in the history but gone from the head; record it in retired { name, issue, reason, renamedTo? } (--retire)`,
      );
  }
  // A renamed case takes the history of every case renamed into it.
  const lineage = (name, visited = new Set()) => {
    if (visited.has(name)) return [];
    visited.add(name);
    const from = [...retired.values()].filter((entry) => entry.renamedTo === name).map((entry) => entry.name);
    return [name, ...from.flatMap((old) => lineage(old, visited))];
  };
  for (const [name, now] of headRows) {
    const names = lineage(name);
    const label = names.length > 1 ? `${name} (renamed from ${names.slice(1).join(", ")})` : name;
    const past = names.flatMap((old) => seen.get(old)?.values ?? []);
    // A record carried over from the merge base under an old name explains nothing either (round 4, L1).
    const items = kind === "ceilings" ? [now.item] : names;
    const added = beyondBase(items, now.scope, now.raised);
    // Append-only, with one way to correct a record: narrowing it (the same measure and to, a from at least its own,
    // still a raise) allows less and keeps the raise to `to` recorded (contracts round 3, L5: a from of 273 written for
    // a raise from 274). Every record a version added since the base needs its own head record narrowing it: a
    // matching of that version's records into the head's, which exists exactly when Hall's condition holds (the head
    // records that can take a record are those of its measure and to from its from up, nested sets): for every record,
    // the head records from its from up number at least the version's records from its from up.
    const fromUp = (record) => (other) =>
      other.measure === record.measure && other.to === record.to && other.from >= record.from;
    const gone = new Set();
    for (const { label: at, records } of seen.get(name)?.raised ?? [])
      for (const record of records) {
        const key = recordKey(record);
        if (gone.has(key) || added.filter(fromUp(record)).length >= records.filter(fromUp(record)).length) continue;
        gone.add(key);
        problems.push(
          `${name}: the raised entry ${key} recorded at ${at} is gone from the head; raised entries are append-only (a record may only be narrowed: the same measure and to, a higher from)`,
        );
      }
    for (const measure of BASELINE_MEASURES) {
      const had = past.filter((version) => version.values[measure] !== undefined);
      if (had.length === 0) continue;
      const value = now.values[measure];
      if (value === undefined) {
        problems.push(`${label}: ${measure} is in the history (${had[0].label}) but gone from the head`);
        continue;
      }
      const lowest = had.reduce((low, version) => (version.values[measure] < low.values[measure] ? version : low));
      const floor = lowest.values[measure];
      if (
        covers(
          measure,
          added.filter((record) => record.measure === measure),
          floor,
          value,
        )
      )
        continue;
      const record = { ...now.scope, measure, from: floor, to: value, issue: "#n", reason: "<why>" };
      problems.push(
        `${label}: ${measure} raised ${floor} -> ${value} (${floor} at ${lowest.label}, its lowest value since the merge base) without raised entries carrying ${floor} to ${value}; add ${JSON.stringify(record)} to its raised list (read-paths --work --update-baseline and scale-compare --record-ceilings write it when the file holds ${floor}; otherwise by hand, docs/testing.md)`,
      );
    }
  }
  return problems;
}

/**
 * A known scale violation still has an upper bound: `at[tier][state]` records the work its case did at that tier
 * (`statements`, `vmSteps`, `rows`, `aggregatedRows`, `bytes`; growth is bounded by the first two, rows by rows,
 * aggregated by aggregatedRows, a budget by rows and bytes), and a run at the same tier, which is the same seeded data, may not exceed it beyond
 * the work baseline's tolerance. Without it a listed case could grow two or three times further and still read as
 * "known" (red team F4). Returns the problems for one case; `work(state)` is the case's work at `tier` in a state.
 */
export function knownCeilingProblems(name, entry, tier, work) {
  const measures = CEILING_MEASURES[entry.gate];
  if (!measures) return [];
  const recorded = entry.at?.[tier];
  if (!recorded)
    return [
      `${name}: the known ${entry.gate} violation has no recorded ceiling at ${tier}; record it (scale-compare.mjs --record-ceilings)`,
    ];
  const problems = [];
  for (const state of STAT_STATES) {
    const now = work(state);
    const ceiling = recorded[state];
    if (!now) continue;
    if (!ceiling) {
      problems.push(`${name}: the known ${entry.gate} violation has no recorded ceiling at ${tier} (${state})`);
      continue;
    }
    for (const [field, measure] of measures) {
      if (now[field] === undefined) continue;
      if (ceiling[field] === undefined) {
        problems.push(`${name}: the known ${entry.gate} violation records no ${measure} at ${tier} (${state})`);
        continue;
      }
      const { high } = toleranceBand(measure, ceiling[field]);
      if (now[field] > high)
        problems.push(
          `${name}: the known ${entry.gate} violation grew past its recorded ceiling at ${tier} (${state}): ${measure} ${now[field]}, recorded ${ceiling[field]} (allowed up to ${high})`,
        );
    }
  }
  return problems;
}

/**
 * The two planner-statistics states every work gate measures. Which of two conditions on one side of an indexed column
 * the planner seeks can flip with `sqlite_stat1` (one daily-bucket statement: 69 k VM steps without statistics, 1.32 M
 * after ANALYZE), and the product's maintenance runs ANALYZE, so a gate that measures one state catches half of them.
 */
export const STAT_STATES = ["no-stats", "analyzed"];

/** Puts `db` into `state`: no statistics (deleted, and the planner reloaded) or a fresh ANALYZE of every table. */
export function setStatState(db, state) {
  if (state === "analyzed") {
    db.exec("ANALYZE");
    return;
  }
  const hasStats = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sqlite_stat1'").get();
  if (!hasStats) return;
  db.exec("DELETE FROM sqlite_stat1");
  // ANALYZE of the schema table reloads the statistics tables into the planner.
  db.exec("ANALYZE sqlite_schema");
}
