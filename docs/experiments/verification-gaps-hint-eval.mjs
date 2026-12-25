// Compares the v1.7.0 rule, the working-tree rule and the candidates on tests/storage/verification-gaps-cases.ts.
// Run from the repository root (the v1.7.0 tag must be fetched): node docs/experiments/verification-gaps-hint-eval.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { GAP_CASES } from "../../tests/storage/verification-gaps-cases.ts";
import { hasOpenGap } from "./verification-gaps-hint-candidates.mjs";

const SOURCE = "packages/storage/src/verification-gaps-hint.ts";

async function load(source) {
  const code = stripTypeScriptTypes(source);
  const module = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  return module.findVerificationGapsHint;
}

function sessions(text) {
  return [
    { verification: { status: "passed", summary: text } },
    { verification: { status: "passed" }, workSummary: { verification: [text], nextSteps: [] } },
  ];
}

function candidate(variant) {
  return ({ verification, workSummary }) =>
    [verification.summary ?? "", ...(workSummary?.verification ?? [])].some((text) => hasOpenGap(text, variant))
      ? "hint"
      : undefined;
}

const rules = {
  "v1.7.0": await load(execFileSync("git", ["show", `v1.7.0:${SOURCE}`], { encoding: "utf8" })),
  current: await load(readFileSync(SOURCE, "utf8")),
  ...Object.fromEntries(["full", "scoped", "ab"].map((variant) => [variant, candidate(variant)])),
};

const rows = new Map();
const wrong = new Map(Object.keys(rules).map((name) => [name, []]));
for (const item of GAP_CASES) {
  for (const [name, rule] of Object.entries(rules)) {
    const [inSummary, inWorkSummary] = sessions(item.text).map((session) => rule(session) !== undefined);
    if (inSummary !== inWorkSummary) throw new Error(`${name} depends on placement: ${item.id}`);
    const key = `${item.set} | ${item.lang} | ${item.category} | ${name}`;
    const row = rows.get(key) ?? { cases: 0, hit: 0, falseHint: 0, missed: 0 };
    row.cases += 1;
    if (inSummary && item.expectHint) row.hit += 1;
    if (inSummary && !item.expectHint) row.falseHint += 1;
    if (!inSummary && item.expectHint) row.missed += 1;
    rows.set(key, row);
    if (inSummary !== item.expectHint) wrong.get(name).push(`${item.id}: ${item.text}`);
  }
}

console.log("set | lang | category | rule | cases | correct hints | false hints | missed");
for (const [key, row] of [...rows].sort(([a], [b]) => a.localeCompare(b))) {
  console.log(`${key} | ${row.cases} | ${row.hit} | ${row.falseHint} | ${row.missed}`);
}
for (const set of ["dev", "holdout"]) {
  for (const name of Object.keys(rules)) {
    const total = { hit: 0, falseHint: 0, missed: 0 };
    for (const [key, row] of rows) {
      if (!key.startsWith(`${set} |`) || !key.endsWith(`| ${name}`)) continue;
      for (const field of Object.keys(total)) total[field] += row[field];
    }
    console.log(
      `TOTAL ${set} ${name}: correct hints ${total.hit}, false hints ${total.falseHint}, missed ${total.missed}`,
    );
  }
}
for (const [name, list] of wrong) console.log(`\n${name} wrong (${list.length}):\n${list.join("\n")}`);
