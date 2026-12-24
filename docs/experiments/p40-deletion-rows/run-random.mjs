// C, once more: random histories of one Knowledge on two computers, in place of scenarios somebody thought of.
//
//   node docs/experiments/p40-deletion-rows/run-random.mjs [histories] [seed]
//
// After each step both computers exchange files until nothing is written, so the history is one line and its truth is a
// stack: a confirmation is pushed, a withdrawal takes the last one off, nothing else changes it. The Session the
// Knowledge was recorded in never changes. A column holds its value where that Session is, and is empty elsewhere.
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { History, exported, imported } from "./history.mjs";
import * as lib from "./refs-lib.mjs";
import { rules } from "./rules.mjs";

const histories = Number(process.argv[2] ?? 40);
const seed = Number(process.argv[3] ?? 1);
const STEPS = 9;

function randomOf(start) {
  let state = start;
  return (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
}

function play(number) {
  const random = randomOf(number * 7919 + 17);
  const h = new History(lib.mode());
  const steps = [];
  try {
    const x = h.register(h.computer("x"));
    const s = h.session(x, "origin").id;
    const k = h.knowledge(x, "rule", { sessionId: s }).id;
    const y = lib.join2(h, x, "y");
    const both = [x, y];
    const has = new Map([
      [x, new Set([s])],
      [y, new Set([s])],
    ]);
    const files = [];
    const stack = [];
    for (let step = 0; step < STEPS; step += 1) {
      const at = both[random(2)];
      const name = at === x ? "x" : "y";
      const top = stack.at(-1);
      const kind = ["session", "hand", "withdraw", "delete", "delete", "edit", "old file"][random(7)];
      if (kind === "session") {
        const c = lib.confirmBySession(at, `c${step}`, k);
        stack.push({ text: `${c.id} @ ${c.at}`, session: c.id });
        for (const each of both) has.get(each).add(c.id);
      } else if (kind === "hand") {
        const when = lib.confirmByHand(at, k);
        stack.push({ text: `by hand @ ${when}`, when });
      } else if (kind === "withdraw") {
        if (!top?.when) continue;
        lib.withdraw(at, k, top.when);
        stack.pop();
      } else if (kind === "delete") {
        const mine = [...has.get(at)];
        if (mine.length === 0) continue;
        const id = mine[random(mine.length)];
        lib.deleteSession(at, id);
        has.get(at).delete(id);
      } else if (kind === "edit") lib.edit(at, k, `Text ${step}.`);
      else {
        if (files.length === 0) continue;
        imported(at, files[random(files.length)]);
      }
      steps.push(`${name} ${kind}`);
      if (!Number.isFinite(lib.settle(x, y))) return { steps, failed: "the two never stop writing" };
      files.push(exported(at));
      const confirmed = stack.at(-1);
      for (const each of both) {
        const origin = lib.said(each, "knowledge", k);
        const last = lib.confirmation(each, k);
        const wanted = confirmed?.text ?? "empty";
        const here = has.get(each);
        if (origin.logical !== s || origin.column !== (here.has(s) ? s : "empty"))
          return { steps, failed: `${each.name}: recorded in: ${JSON.stringify(origin)}` };
        if (
          last.logical !== wanted ||
          last.column !== (confirmed?.session && !here.has(confirmed.session) ? "empty" : wanted)
        )
          return { steps, failed: `${each.name}: confirmed: ${JSON.stringify(last)}, not ${wanted}` };
      }
    }
    return { steps };
  } catch (error) {
    return { steps, failed: error.message.slice(0, 200) };
  } finally {
    h.close();
  }
}

for (const [version, what] of [
  ["rules", "the rule"],
  ["now", "the product as it is"],
  ["export the column", "wrong: the file gets the column"],
]) {
  rules.off = version === "now";
  rules.wrong = new Set(version === "export the column" ? [version] : []);
  const results = Array.from({ length: version === "rules" ? histories : Math.ceil(histories / 4) }, (_, index) =>
    play(seed * 1000 + index),
  );
  const failed = results.filter((r) => r.failed);
  const steps = results.reduce((n, r) => n + r.steps.length, 0);
  const shortest = failed.toSorted((a, b) => a.steps.length - b.steps.length)[0];
  if (shortest)
    console.log(`${what}: the shortest history that fails: ${shortest.steps.join(", ")}: ${shortest.failed}`);
  check(
    `${what}: ${failed.length} of ${results.length} histories fail (${steps} steps)`,
    (failed.length === 0) === (version === "rules"),
  );
}
finish();
