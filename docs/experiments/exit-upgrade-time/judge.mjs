/*
 * What a staged run must satisfy before its table is used. Each truth comes from somewhere the segments do not:
 *
 * - `applied_at`: the product writes its own clock into schema_migrations as each migration ends. The segments' ends
 *   must fall on it, in the staged run itself.
 * - the wall clock of the child, taken around the constructor and not by the probe: the segments must add up to it.
 * - `ticks`: SQLite's progress handler counts the steps a second time. Outside VACUUM (whose copy the statement counters
 *   do not see) the two counts must agree.
 * - the plain run: no probe at all. The staged total may differ from it by the probe's cost and the machine's noise.
 */
export const SUM_TOLERANCE = 0.05;
export const RECORD_TOLERANCE_MS = 5;
export const COUNT_TOLERANCE = 0.08;

export function judgeStaged(run) {
  const problems = [];
  const { segments } = run.staged;
  const sum = segments.reduce((total, segment) => total + segment.ms, 0);
  const off = Math.abs(sum - run.totalMs) / run.totalMs;
  if (off > SUM_TOLERANCE)
    problems.push(`the segments add up to ${sum.toFixed(1)} ms, the run took ${run.totalMs.toFixed(1)} ms`);

  const at = new Map(run.record.map((entry) => [entry.version, entry.atMs]));
  let end = 0;
  let seen = 0;
  let worstRecordMs = 0;
  for (const segment of segments) {
    end += segment.ms;
    const version = /^migration (\d+)$/.exec(segment.name)?.[1];
    if (version === undefined) continue;
    seen += 1;
    const difference = Math.abs(end - at.get(Number(version)));
    worstRecordMs = Math.max(worstRecordMs, difference);
    if (!(difference <= RECORD_TOLERANCE_MS))
      problems.push(`migration ${version} ends at ${end.toFixed(1)} ms, the product recorded ${at.get(Number(version))} ms`);
  }
  if (seen !== run.versions.length) problems.push(`${seen} of ${run.versions.length} migrations have a segment`);

  const counted = segments.filter((segment) => segment.name !== "backup: VACUUM INTO");
  const steps = counted.reduce((total, segment) => total + segment.vmSteps, 0);
  const ticks = counted.reduce((total, segment) => total + segment.ticks, 0);
  if (ticks > 0 && Math.abs(ticks - steps) / ticks > COUNT_TOLERANCE)
    problems.push(`the statement counters give ${steps} steps, the progress handler ${ticks}`);
  for (const segment of counted)
    if (segment.ticks > 1_000_000 && Math.abs(segment.ticks - segment.vmSteps) / segment.ticks > COUNT_TOLERANCE)
      problems.push(`${segment.name}: ${segment.vmSteps} steps by the counters, ${segment.ticks} by the progress handler`);
  return { problems, sumOff: off, worstRecordMs, steps, ticks };
}

/**
 * How `work` grows with `size`, from three tiers. The two smaller ones fix a line, and a curve a + b·n·log2(n), through
 * both points; the largest one says which of the two it follows. "worse" lies above the second by more than the slack.
 */
export function growthOf(sizes, work, { slack = 0.1, floor = 0 } = {}) {
  const [n1, n2, n3] = sizes;
  const [y1, y2, y3] = work;
  if (Math.max(...work) <= floor) return { kind: "too small", exponent: null };
  const through = (f) => {
    const slope = (y2 - y1) / (f(n2) - f(n1));
    return y1 + slope * (f(n3) - f(n1));
  };
  const linear = through((n) => n);
  const nLogN = through((n) => n * Math.log2(n));
  const exponent = Math.log(y3 / y2) / Math.log(n3 / n2);
  const kind =
    y3 < linear * (1 - slack) ? "less than linear" : y3 <= linear * (1 + slack / 2) ? "linear" : y3 <= nLogN * (1 + slack) ? "n log n" : "worse than n log n";
  return { kind, exponent, linear, nLogN };
}
