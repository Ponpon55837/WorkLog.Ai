// `node run.mjs <trees> <worlds> <raw> <results.jsonl> <models> [questions] [version new|old|a|b|c] [repeats]` (round.mjs).
// The worlds are what comprehension-rw/seed.mjs wrote, in a folder per suite (suites.mjs).
import { runRound } from "./round.mjs";
import * as suites from "./suites.mjs";

await runRound(suites);
