import console from "node:console";
import process from "node:process";
import { OPENINGS, SEARCHES } from "./cases.mjs";
import { runCases } from "./checks.mjs";

const failures = runCases();
failures.forEach((failure) => console.error(failure));
console.log(`${SEARCHES.length} searches and ${OPENINGS.length} openings: ${failures.length} differences`);
process.exitCode = failures.length > 0 ? 1 : 0;
