// node docs/experiments/p20-record-refs/run-cases.mjs [--driver reference]
// Every case, compared with the truth after each step and with its hand-written edges at the end.
// Exit code: 0 no difference, 1 a difference, 2 no difference but something the driver does not support.
import console from "node:console";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { parseArgs } from "node:util";
import { CASES } from "./cases.mjs";
import { canonical, check, edgeName, supported, Unsupported } from "./check.mjs";
import { edgesOf } from "./truth.mjs";

function handWrittenProblems(world, wanted) {
  const names = edgesOf(world.facts()).map((edge) => edgeName(world, edge));
  return [
    ...wanted.filter((name) => !names.includes(name)).map((name) => ({ kind: "the truth lacks", detail: name })),
    ...names.filter((name) => !wanted.includes(name)).map((name) => ({ kind: "the truth adds", detail: name })),
  ];
}

/** The stored edges and, if the driver counts them, the rows it has written. */
const projection = (driver) =>
  canonical({
    edges: supported(driver.snapshot(), "snapshot").edges.map(canonical).sort(),
    writes: driver.writes?.(),
  });

function runCase(Driver, { steps, edges }) {
  let driver;
  // A difference of order alone does not stop a case: a later step may show a lost reference.
  const misordered = [];
  try {
    driver = Driver.open();
    for (const [index, step] of steps.entries()) {
      // A frozen step changes a fact that no edge is computed from, so the projection must not be written at all.
      const before = step.frozen && projection(driver);
      const { outcome } = supported(driver.writeFact(step), `writeFact ${step.op}`);
      if (outcome !== "done") return { problems: [{ kind: "refused step", detail: JSON.stringify(step) }] };
      const problems = check(driver).map((problem) => ({ ...problem, step: index + 1 }));
      if (step.frozen && projection(driver) !== before)
        problems.push({ kind: "rewritten", detail: JSON.stringify(step), step: index + 1 });
      if (problems.some(({ kind }) => kind !== "refsTo order")) return { problems: [...problems, ...misordered] };
      misordered.push(...problems);
    }
    return { problems: [...handWrittenProblems(driver.world, edges), ...misordered] };
  } catch (error) {
    if (error instanceof Unsupported) return { problems: [], unsupported: error.message };
    return { problems: [{ kind: "threw", detail: error.message }] };
  } finally {
    driver?.close();
  }
}

export function runCases(Driver) {
  return CASES.map((entry) => ({ name: entry.name, origin: entry.origin, ...runCase(Driver, entry) }));
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { driver: { type: "string", default: "reference" } } });
  const { Driver } = await import(`./${values.driver}-driver.mjs`);
  const started = performance.now();
  const results = runCases(Driver);
  for (const { name, origin, problems, unsupported } of results) {
    console.log(
      `${problems.length > 0 ? "FAIL" : unsupported ? "未涵蓋" : "ok  "} [${origin}] ${name}${unsupported ? `: ${unsupported}` : ""}`,
    );
    for (const { kind, detail, step } of problems.slice(0, 4))
      console.log(`       ${step ? `step ${step}, ` : ""}${kind}: ${detail}`);
  }
  const failed = results.filter(({ problems }) => problems.length > 0).length;
  const uncovered = results.filter(({ unsupported }) => unsupported).length;
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`${values.driver}: ${results.length} cases, ${failed} failed, ${uncovered} not covered (${seconds} s)`);
  process.exitCode = failed > 0 ? 1 : uncovered > 0 ? 2 : 0;
}
