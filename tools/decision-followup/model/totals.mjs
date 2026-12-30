// The case this came from, step by step: "the totals of the web and the Agent are the real numbers", with only the web done.
// `node totals.mjs` prints what each scheme answers after each step.
import console from "node:console";
import { answersOf } from "./compare.mjs";
import { Computer } from "./records.mjs";
import { SCHEMES } from "./schemes.mjs";

const TOTALS = "totals";
const web = (left) => ({ rule: true, left });
const write = (session, nextSteps, says, closes = []) => ({
  kind: "write",
  session,
  decisions: session === "web-half" ? [{ id: TOTALS, says }] : [],
  nextSteps,
  closes,
});

export const STEPS = [
  {
    says: "第 1 天：網頁那半做完，存檔時指到「Agent 那半」",
    step: write("web-half", ["agent-half"], web(["agent-half"])),
  },
  { says: "第 2 天：別的工作存檔，沒提到它", step: write("other", [], undefined) },
  {
    says: "第 4 天：Agent 那半做完，關掉那一筆",
    step: write("agent-half-done", [], undefined, [{ item: "agent-half", status: "completed" }]),
  },
];
/** The same first day, as an Agent that did not look answers. */
export const UNSEEN = [
  { says: "第 1 天：Agent 沒交代", step: write("web-half", [], undefined) },
  { says: "第 1 天：Agent 誤填沒剩了（公式救不了）", step: write("web-half", [], web([])) },
];

export function replay(name, steps) {
  const { rules, read } = SCHEMES[name];
  const computer = new Computer(rules);
  return steps.map(({ step }, at) => {
    computer.take({ ...step, at: at + 1 });
    return answersOf(computer, read).get(TOTALS);
  });
}

if (import.meta.main) {
  const names = ["不做（一律分不出來）", "初步想法", "顧問方案", "建議方案"];
  console.log(`| 那一刻 | ${names.join(" | ")} |\n|---|---|---|---|---|`);
  const line = (says, answers) => console.log(`| ${[says, ...answers].join(" | ")} |`);
  const told = names.map((name) => replay(name, STEPS));
  STEPS.forEach(({ says }, at) =>
    line(
      says,
      told.map((answers) => answers[at]),
    ),
  );
  for (const one of UNSEEN)
    line(
      one.says,
      names.map((name) => replay(name, [one])[0]),
    );
}
