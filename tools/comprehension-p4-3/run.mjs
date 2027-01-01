// `node run.mjs <trees> <worlds> <raw> <results.jsonl> <models, least capable first> [questions] [version new|old|a|b]
// [repeats]`. The worlds are what comprehension-rw/seed.mjs wrote, in a folder per suite (suites.mjs). Finished trials
// are not run again. A record names a model by its tier.
import process from "node:process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { runTrials } from "../comprehension-p3/subject.mjs";
import { ASKED_QUESTIONS, GRADERS, subjectOf } from "./suites.mjs";

const TIERS = ["small", "medium", "large"];
const [trees, worlds, raw, results] = process.argv.slice(2, 6).map((path) => resolve(path));
const models = process.argv[6].split(",");
const questions = process.argv[7]?.split(",") ?? ASKED_QUESTIONS;
const version = process.argv[8] ?? "new";
const repeats = Number(process.argv[9] ?? 5);

/** A fixed shuffle: by the hash of the id. */
const place = ({ id }) => createHash("sha256").update(id).digest("hex");
const trials = questions
  .flatMap((question) =>
    TIERS.flatMap((tier) =>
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
    model: models[TIERS.indexOf(tier)],
  }),
});
