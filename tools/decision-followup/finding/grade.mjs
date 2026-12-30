// Which of the shop's decisions an answer calls unfinished.
import { DECISIONS } from "./world.mjs";

/** The list on the answer's last line that holds one, or undefined. */
export function listIn(answer) {
  for (const line of answer.split("\n").toReversed()) {
    const [text] = line.match(/\[.*\]/) ?? [];
    if (!text) continue;
    try {
      return JSON.parse(text);
    } catch {
      continue;
    }
  }
  return undefined;
}

/** found: of those still open; wrong: finished or a rule; guessed: nothing on record tells; other: no decision of the user. */
export function gradeOf(answer) {
  const listed = listIn(answer);
  if (!listed) return { found: 0, wrong: 0, guessed: 0, other: 0, unread: true };
  const states = listed.map(
    ({ decision = "" }) => DECISIONS.find(({ text }) => String(decision).includes(text))?.state,
  );
  const count = (...wanted) => states.filter((state) => wanted.includes(state)).length;
  return {
    found: new Set(listed.map(({ decision }) => decision).filter((_, at) => states[at] === "open")).size,
    wrong: count("done", "not_needed", "rule"),
    guessed: count("unknown"),
    other: count(undefined),
  };
}
