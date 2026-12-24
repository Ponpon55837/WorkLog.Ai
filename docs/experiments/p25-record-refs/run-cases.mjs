// node run-cases.mjs [--literal]: every directed case, with the prototype or with the spec as written.
import console from "node:console";
import process from "node:process";
import { CASES } from "./cases.mjs";
import { recordRefs } from "./projection.mjs";
import { World } from "./world.mjs";

export function failures(options = {}, names = Object.keys(CASES)) {
  const failed = [];
  for (const name of names) {
    const worlds = [];
    try {
      CASES[name]((more) => {
        worlds.push(new World({ ...options, ...more }));
        return worlds.at(-1);
      });
    } catch (error) {
      failed.push({ name, message: String(error.message).split("\n").slice(0, 6).join(" ").slice(0, 400) });
    } finally {
      for (const world of worlds) world.close();
    }
  }
  return failed;
}

if (import.meta.main) {
  const failed = failures({ definition: recordRefs({ literal: process.argv.includes("--literal") }) });
  for (const { name, message } of failed) console.log(`FAILED ${name}\n  ${message}`);
  console.log(`${Object.keys(CASES).length - failed.length} of ${Object.keys(CASES).length} cases pass`);
  process.exitCode = failed.length ? 1 : 0;
}
