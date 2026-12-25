// node docs/experiments/w2-item-revisit/run-mutants.mjs
// Every wrong version of the prototype must differ from the truth within the same histories the prototype passes.
import { runHistory } from "./history.mjs";

const MUTANTS = {
  noRevision: "the date outlives a close, so a reopened item is still hidden",
  revisionOfText: "correcting the words of an item takes its date away",
  revisionOfProject: "today's rule for the whole project: another item's change brings this one back",
  keyedByProject: "one date per project, as the home page has today",
  dueDayStillHidden: "the item is still hidden at the first instant of its day",
  utcDay: "the day starts at midnight UTC and not in the person's zone",
  clockAtOpen: "now is read once, when the store opens",
  filtersAfterPaging: "the view is applied to a page already cut",
  selectAllIgnoresView: "select-all takes items outside the view",
  noGuard: "a stale selection closes an item that was put off meanwhile",
  guardsAll: "a choice made in the full list is refused for items put off",
  countsClosed: "closed items that had a date are still counted as waiting",
  hidesFromAll: "the full list, which Agents read, leaves out what waits",
  touchesItem: "setting a date is written to the item, so an open cleanup snapshot turns stale",
};
const HISTORIES = 12;

let survived = 0;
for (const [name, meaning] of Object.entries(MUTANTS)) {
  let found;
  for (let seed = 1; seed <= HISTORIES && !found; seed += 1) {
    try {
      found = runHistory(seed, 80, { [name]: true })[0];
    } catch (error) {
      found = `seed ${seed}: threw ${String(error.message).slice(0, 120)}`;
    }
  }
  if (!found) survived += 1;
  console.log(`${found ? "RED " : "GREEN (survived)"} ${name}: ${meaning}\n     ${found ?? ""}`);
}
console.log(JSON.stringify({ mutants: Object.keys(MUTANTS).length, survived }));
if (survived > 0) process.exitCode = 1;
