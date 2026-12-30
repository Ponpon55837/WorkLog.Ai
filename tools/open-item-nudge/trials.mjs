// Every trial: three wordings, five questions, three models, five times. The order is a fixed shuffle, by the hash of
// the id.
import { createHash } from "node:crypto";
import { QUESTIONS } from "./questions.mjs";

export const VARIANTS = ["jia", "yi", "bing"];
export const MODELS = ["haiku", "sonnet", "opus"];
const REPEATS = 5;
const place = ({ id }) => createHash("sha256").update(id).digest("hex");

export const TRIALS = VARIANTS.flatMap((variant) =>
  Object.keys(QUESTIONS).flatMap((question) =>
    MODELS.flatMap((model) =>
      Array.from({ length: REPEATS }, (_, index) => ({
        id: `${variant}-${question}-${model}-${index + 1}`,
        variant,
        question,
        model,
        repeat: index + 1,
      })),
    ),
  ),
).sort((a, b) => place(a).localeCompare(place(b)));
