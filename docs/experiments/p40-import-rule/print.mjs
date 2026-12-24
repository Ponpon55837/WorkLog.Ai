// Sums and lines shared by the runners.
const add = (into, from) => {
  for (const [name, n] of Object.entries(from ?? {})) if (n) into[name] = (into[name] ?? 0) + n;
};
/** `silent`: edits that vanished in no list. `split`: rows that ended apart with nobody told. */
export function total(answers) {
  const sum = { histories: 0, silent: 0, later: 0, split: 0, twoActive: 0, needless: 0, open: 0, listed: {}, walked: {}, rounds: 0, blockRounds: 0, columns: [] };
  for (const each of answers) {
    sum.histories += each.histories ?? 1;
    // An exhaustive job counts its histories; the others are one history each.
    sum.silent += each.histories ? each.silent : Number(each.silent > 0);
    sum.later += each.histories ? each.later : Number(each.later > 0);
    sum.split += each.end["other content, not listed"];
    sum.twoActive += each.twoActive;
    sum.needless += each.needless;
    sum.open += each.stays ?? Number(each.lastLists > 0);
    add(sum.listed, each.reasons ?? each.listed);
    add(sum.walked, each.walked);
    sum.rounds = Math.max(sum.rounds, each.rounds);
    sum.blockRounds = Math.max(sum.blockRounds, each.blockRounds);
    for (const column of each.columns) if (!sum.columns.includes(column)) sum.columns.push(column);
  }
  return sum;
}
export const pairs = (counts) => Object.entries(counts).map(([name, n]) => `${name} ${n}`).join(", ") || "none";
export const line = (sum) =>
  `${sum.histories} histories, lost in no list ${sum.silent}, lost later though listed once ${sum.later}, apart and not listed ${sum.split}, two active ${sum.twoActive}, open at the end ${sum.open}, at most ${sum.rounds} rounds to stop, ${sum.blockRounds} rounds of the rule | listed: ${pairs(sum.listed)}${sum.columns.length ? ` | columns apart: ${sum.columns.join(", ")}` : ""}`;
export const clean = (sum) => sum.silent === 0 && sum.split === 0 && sum.twoActive === 0 && Number.isFinite(sum.rounds) && sum.columns.length === 0;
export const group = (answers, keyOf) => {
  const groups = new Map();
  for (const each of answers) groups.set(keyOf(each), [...(groups.get(keyOf(each)) ?? []), each]);
  return groups;
};
export const shortest = (answers, name = "example") => answers.filter((each) => each[name]).sort((x, y) => x[name].length - y[name].length)[0];
