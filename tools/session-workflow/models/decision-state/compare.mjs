import { historyOf } from "./history.mjs";
import { Computer, takeStep } from "./records.mjs";
import { STATES } from "./world.mjs";

/** What a computer answers now: one answer for each decision of a Session that stands. */
export function answersOf(computer, read) {
  const standing = [...computer.sessions].filter(([, { voided }]) => !voided);
  return new Map(
    standing.flatMap(([session, { decisions }]) =>
      decisions.map((decision) => [decision.id, read({ ...decision, session }, computer)]),
    ),
  );
}

const NEW_COUNT = { reads: 0, right: 0, unknown: 0, falseDone: 0, falseOpen: 0, otherWrong: 0, apart: 0 };

function gradeOf(said, truths) {
  if (said === STATES.unknown) return "unknown";
  if (truths.includes(said)) return "right";
  if (truths.includes(STATES.open)) return "falseDone";
  return said === STATES.open ? "falseOpen" : "otherWrong";
}

/** One scheme on one history: every read of a computer that knows what the other knows. */
export function runScheme({ rules, read }, steps) {
  const computers = { A: new Computer(rules), B: new Computer(rules) };
  const count = { ...NEW_COUNT };
  let firstWrong;
  for (const step of steps) {
    takeStep(computers, step);
    if (!step.truths) continue;
    const answers = answersOf(computers.A, read);
    if (answers.size !== step.truths.size) throw new Error("The scheme lists other decisions than there are.");
    for (const [id, truths] of step.truths) {
      const said = answers.get(id);
      const grade = gradeOf(said, truths);
      count.reads += 1;
      count[grade] += 1;
      if (!["right", "unknown"].includes(grade)) firstWrong ??= { at: step.at, id, said, truths, grade };
    }
    if (step.kind !== "sync") continue;
    const other = answersOf(computers.B, read);
    count.apart += [...answers].filter(([id, said]) => other.get(id) !== said).length;
  }
  return { count, firstWrong };
}

const plus = (total, count) => Object.fromEntries(Object.keys(total).map((key) => [key, total[key] + count[key]]));

/** Every scheme on the same histories. */
export function compare(schemes, seeds) {
  const totals = Object.fromEntries(Object.keys(schemes).map((name) => [name, { ...NEW_COUNT, wrongHistories: 0 }]));
  for (const seed of seeds) {
    const steps = historyOf(seed);
    for (const [name, scheme] of Object.entries(schemes)) {
      const { count, firstWrong } = runScheme(scheme, steps);
      const total = totals[name];
      totals[name] = { ...plus({ ...NEW_COUNT, ...total }, { ...count, wrongHistories: firstWrong ? 1 : 0 }) };
      totals[name].firstWrong = total.firstWrong ?? (firstWrong && { seed, ...firstWrong });
    }
  }
  return totals;
}
