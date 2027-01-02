// Grades the kept runs again: `node regrade.mjs <worlds> <raw> <results.jsonl> <out.jsonl>`.
import { regradeRound } from "../comprehension-p4-3/round.mjs";
import * as suites from "./suites.mjs";

regradeRound(suites);
