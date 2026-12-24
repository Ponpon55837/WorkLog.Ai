// node run-mutants.mjs [--part 1/4]: every wrong version against the directed cases and short random histories.
import console from "node:console";
import process from "node:process";
import { parseArgs } from "node:util";
import { CASES } from "./cases.mjs";
import { runHistory } from "./history.mjs";
import { MUTANTS } from "./mutants.mjs";
import { recordRefs } from "./projection.mjs";
import { failures } from "./run-cases.mjs";

const { values } = parseArgs({ options: { part: { type: "string", default: "1/1" } } });
const [part, parts] = values.part.split("/").map(Number);
let wrong = 0;
for (const [index, [name, mutant]] of Object.entries(MUTANTS).entries()) {
  if (parts && index % parts !== part - 1) continue;
  const { definitionOf = (version) => recordRefs({ version }), framework, schema, complete } = mutant;
  const failed = failures({ definition: definitionOf(1), framework, schema, complete });
  let history;
  for (let seed = 1; seed <= 6 && !history; seed += 1)
    history = runHistory({ seed, steps: 150, definitionOf, framework, schema });
  const control = name.startsWith("none");
  const red = failed.length > 0 || history !== undefined;
  if (red === control) wrong += 1;
  console.log(
    `${red ? "red  " : "green"} ${name}: cases ${failed.length}/${Object.keys(CASES).length}` +
      `${failed[0] ? ` (${failed[0].name})` : ""}; history ${history ? `seed ${history.seed} step ${history.step ?? "threw"}` : "-"}`,
  );
}
process.exitCode = wrong ? 1 : 0;
