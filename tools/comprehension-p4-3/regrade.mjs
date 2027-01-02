// Grades the kept runs again: `node regrade.mjs <worlds> <raw> <results.jsonl> <out.jsonl>` (round.mjs).
import { regradeRound } from "./round.mjs";
import * as suites from "./suites.mjs";

regradeRound(suites);
