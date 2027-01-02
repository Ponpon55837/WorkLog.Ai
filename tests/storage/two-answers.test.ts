import { describe, expect, it } from "vitest";
import { both, not, told, UNTOLD, type TwoAnswers } from "../../packages/storage/src/two-answers.js";

/** A question over three facts, each told or not, as a program of the product would put it together. */
type Question =
  { kind: "fact"; index: number } | { kind: "not"; of: Question } | { kind: "both"; one: Question; other: Question };

const FACTS: readonly Question[] = [0, 1, 2].map((index) => ({ kind: "fact", index }));
const grow = (from: readonly Question[]): Question[] => [
  ...from,
  ...from.map((of): Question => ({ kind: "not", of })),
  ...from.flatMap((one) => from.map((other): Question => ({ kind: "both", one, other }))),
];
const QUESTIONS = grow(grow(FACTS));

const truth = (question: Question, facts: readonly boolean[]): boolean =>
  question.kind === "fact"
    ? facts[question.index]!
    : question.kind === "not"
      ? !truth(question.of, facts)
      : truth(question.one, facts) && truth(question.other, facts);

const answer = (question: Question, facts: readonly TwoAnswers[], turned = not): TwoAnswers =>
  question.kind === "fact"
    ? facts[question.index]!
    : question.kind === "not"
      ? turned(answer(question.of, facts, turned))
      : both(answer(question.one, facts, turned), answer(question.other, facts, turned));

const WORLDS = Array.from({ length: 8 }, (_, mask) => [0, 1, 2].map((bit) => (mask & (1 << bit)) !== 0));
const READABLE = WORLDS;

/** The questions whose two answers some reading of the unreadable facts belies. */
function belied(turned = not): number {
  let wrong = 0;
  for (const question of QUESTIONS)
    for (const readable of READABLE)
      for (const world of WORLDS) {
        const { sure, possible } = answer(
          question,
          world.map((holds, index) => (readable[index] ? told(holds) : UNTOLD)),
          turned,
        );
        const holds = truth(question, world);
        if ((sure && !holds) || (holds && !possible)) wrong += 1;
      }
  return wrong;
}

describe("the two answers of a question that rests on an unreadable text", () => {
  it("hold for every reading of it: sure is never belied, and what holds is possible", () => {
    expect(QUESTIONS.length).toBeGreaterThan(200);
    expect(belied()).toBe(0);
  });

  it("are one where every text reads", () => {
    for (const question of QUESTIONS)
      for (const world of WORLDS) expect(answer(question, world.map(told))).toEqual(told(truth(question, world)));
  });

  it("are belied where an answer is turned over without changing the two places", () => {
    expect(belied(({ sure, possible }) => ({ sure: !sure, possible: !possible }))).toBeGreaterThan(0);
    expect(belied(({ possible }) => told(!possible))).toBeGreaterThan(0);
    expect(belied(({ sure }) => told(!sure))).toBeGreaterThan(0);
  });
});
