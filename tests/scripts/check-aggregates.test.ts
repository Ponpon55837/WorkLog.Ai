// The aggregates of ci.yml, the names branch protection requires (#703): each waits for its jobs whatever they answer and
// passes only when every one of them says `success`. The scripts run here are the ones in the file.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { spawnBounded } from "../helpers/bounded-process.js";
import { commands } from "../helpers/process-limit.js";

interface Step {
  run?: string;
  env?: Record<string, string>;
  "continue-on-error"?: boolean;
}
interface Job {
  needs?: string | string[];
  if?: string;
  strategy?: { matrix?: { os?: string[] } };
  steps: Step[];
  "continue-on-error"?: boolean;
}

/** What a job can answer in `needs.<job>.result`. */
const RESULTS = ["success", "failure", "cancelled", "skipped"] as const;
const AGGREGATES = ["quality", "e2e"] as const;
/** Every job an aggregate accepts without `success`, each with its reason. None is. */
const MAY_BE_SKIPPED: Record<string, string> = {};

const path = fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url));
const { jobs } = parse(readFileSync(path, "utf8"), { merge: true }) as { jobs: Record<string, Job> };
const needsOf = (name: string) => [jobs[name]!.needs ?? []].flat();
const systemsOf = (name: string) => jobs[name]!.strategy?.matrix?.os ?? [""];

/** An expression of the forms the aggregates use: a job's result, by name or by the matrix's system. */
function evaluated(expression: string, os: string, results: Record<string, string>): string {
  const byName = /^needs\.([\w-]+)\.result$/.exec(expression)?.[1];
  const bySystem = /^needs\[format\('([\w-]+)\{0\}', matrix\.os\)\]\.result$/.exec(expression)?.[1];
  if (expression === "matrix.os") return os;
  const job = byName ?? (bySystem === undefined ? undefined : `${bySystem}${os}`);
  if (job === undefined || !(job in results)) throw new Error(`Not a result this aggregate waits for: ${expression}`);
  return results[job]!;
}

/** Runs an aggregate's step as the runner does, with each needed job's result; whether it passes. */
async function passes(aggregate: string, os: string, results: Record<string, string>): Promise<boolean> {
  const step = jobs[aggregate]!.steps[0]!;
  const fill = (text: string) =>
    text.replace(/\$\{\{ *(.*?) *\}\}/g, (_, expression: string) => evaluated(expression, os, results));
  const env = Object.fromEntries(Object.entries(step.env ?? {}).map(([name, value]) => [name, fill(value)]));
  const { status } = await spawnBounded("bash", ["--noprofile", "--norc", "-e", "-c", fill(step.run!)], {
    env: { ...process.env, ...env },
  });
  return status === 0;
}

const allPassed = (aggregate: string) => Object.fromEntries(needsOf(aggregate).map((job) => [job, "success"]));

describe("the aggregates of ci.yml", () => {
  it.each(AGGREGATES)("%s is one step, run whatever its jobs answered", (aggregate) => {
    expect(jobs[aggregate]!.if).toBe("always()");
    expect(jobs[aggregate]!.steps).toHaveLength(1);
  });

  it.each(AGGREGATES)(
    "%s passes only on success, a leg's other result failing its own system and any other job's every system",
    commands(RESULTS.length * 6 * 3),
    async (aggregate) => {
      const systems = systemsOf(aggregate);
      const answers: Record<string, string[]> = {};
      const expected: Record<string, string[]> = {};
      for (const job of needsOf(aggregate)) {
        for (const result of RESULTS) {
          const results = { ...allPassed(aggregate), [job]: result };
          const passed = await Promise.all(systems.map((os) => passes(aggregate, os, results)));
          answers[`${job}: ${result}`] = systems.filter((_, index) => passed[index]);
          const legOf = /^quality-part-(.*)$/.exec(job)?.[1];
          expected[`${job}: ${result}`] = systems.filter(
            (os) => result === "success" || (legOf !== undefined && os !== legOf),
          );
        }
      }
      expect(answers).toEqual(expected);
    },
  );

  it("run the SQLite stress on every system a Quality name stands for", () => {
    expect(systemsOf("sqlite-stress")).toEqual(systemsOf("quality"));
  });

  it("wait for every other job, and none of those hides a failure or may be skipped unlisted", () => {
    const others = Object.keys(jobs).filter((name) => !AGGREGATES.includes(name as (typeof AGGREGATES)[number]));
    const waitedFor = AGGREGATES.flatMap(needsOf);
    expect([...waitedFor].sort()).toEqual([...others].sort());
    const hiding = others.filter((name) =>
      [jobs[name]!, ...jobs[name]!.steps].some((part) => part["continue-on-error"] !== undefined),
    );
    expect(hiding).toEqual([]);
    // A job with a condition of its own, or that waits for another, is one that can be skipped.
    const skippable = others.filter((name) => jobs[name]!.if !== undefined || jobs[name]!.needs !== undefined);
    expect(skippable).toEqual(Object.keys(MAY_BE_SKIPPED));
  });
});
