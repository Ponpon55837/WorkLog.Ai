// Runs the questions of a round, and grades its kept runs again. A round is its suites: which questions it has, how a
// subject of each is started, and what is true of each.
import console from "node:console";
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { runTrials, transcript } from "../comprehension-p3/subject.mjs";

/** A fixed shuffle: by the hash of the id. */
const place = ({ id }) => createHash("sha256").update(id).digest("hex");
const shown = ({ verdict, first, indirect }) => [verdict, first, indirect].filter(Boolean).join("/");

/** `<trees> <worlds> <raw> <results.jsonl> <models, least capable first, empty to leave a tier out> [questions] [version]
 * [repeats]`. Finished trials are not run again. A record names a model by its tier. */
export async function runRound({ ASKED_QUESTIONS, GRADERS, subjectOf }) {
  const [trees, worlds, raw, results] = process.argv.slice(2, 6).map((path) => resolve(path));
  const [small, medium, large] = process.argv[6].split(",");
  const modelOf = { small, medium, large };
  const questions = process.argv[7]?.split(",") ?? ASKED_QUESTIONS;
  const version = process.argv[8] ?? "new";
  const repeats = Number(process.argv[9] ?? 5);
  const trials = questions
    .flatMap((question) =>
      Object.keys(modelOf)
        .filter((tier) => modelOf[tier])
        .flatMap((tier) =>
          Array.from({ length: repeats }, (_, index) => ({
            id: `${version}-${question}-${tier}-${index + 1}`,
            version,
            question,
            tier,
            repeat: index + 1,
          })),
        ),
    )
    .sort((a, b) => place(a).localeCompare(place(b)));
  await runTrials({
    trials,
    results,
    raw,
    graders: GRADERS,
    subjectOf: ({ question, tier }) => ({
      ...subjectOf({ trees, worlds, question, version }),
      model: modelOf[tier],
    }),
  });
}

/** `<worlds> <raw> <results.jsonl> <out.jsonl>`: writes the verdicts of the graders as they are now, without the models'
 * names, and prints those that changed. */
export function regradeRound({ GRADERS, worldOf }) {
  const [worlds, raw, results, out] = process.argv.slice(2, 6).map((path) => resolve(path));
  const models = new Set();
  function regraded({ served, ...record }) {
    if (served) models.add(served);
    if (record.verdict === "error") return record;
    const scratch = join(raw, scenarioFolder(record.id));
    const run = { ...transcript(readFileSync(join(scratch, "stream.jsonl"), "utf8")), scratch };
    const graded = GRADERS[record.question](run, {
      world: worldOf(worlds, record.question, record.version),
      version: record.version,
    });
    const now = { ...record, ...(typeof graded === "string" ? { verdict: graded } : graded) };
    if (shown(now) !== shown(record)) console.log(`${record.id}: ${shown(record)} → ${shown(now)}`);
    return now;
  }
  const records = readFileSync(results, "utf8")
    .trim()
    .split("\n")
    .map((line) => regraded(JSON.parse(line)))
    .sort((a, b) => a.id.localeCompare(b.id));
  writeFileSync(out, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
  console.log(`${records.length} graded; served by ${[...models].join(", ")}`);
}
