// `node run.mjs <trees> <worlds> <raw> <results.jsonl> <models> [questions] [version new|old] [repeats]`, as
// comprehension-p4-3/round.mjs says.
import { runRound } from "../comprehension-p4-3/round.mjs";
import * as suites from "./suites.mjs";

await runRound(suites);
