// E. The upgrade gives every row `{this computer: 1}`: the histories around an upgrade of the last round again.
//   node run-start.mjs
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { clean, group, line, total } from "./print.mjs";
import { runAll } from "./pool.mjs";

const PAST = ["", "a", "b", "ab", "a>", "b<", "ab>", "ab<"];
const letters = [..."ab<>o"];
const NEXT = ["", ...letters, ...letters.flatMap((first) => letters.map((second) => first + second))];
const histories = PAST.flatMap((past) => NEXT.map((next) => ({ kind: "upgrade", past, next, rule: "causes" })));
const answers = await runAll([
  ...["own", "empty", "shared"].flatMap((start) => histories.map((each) => ({ ...each, start }))),
  ...histories.map((each) => ({ ...each, start: "empty", emptyDecides: true })),
]);
const NAMES = { own: "{this computer: 1}", empty: "empty", shared: "wrong: one vector for all", "empty decides": "wrong: empty compared like any other" };
const groups = group(answers, ({ start, emptyDecides }) => (emptyDecides ? "empty decides" : start));
console.log(`${PAST.length} histories before the upgrade × ${NEXT.length} after (a, b: an edit; <, >: a file; o: a file from before)`);
const said = ({ past, next }) => `"${past}" upgrade "${next}"`;
for (const [start, own] of groups) {
  const red = own.filter((each) => !clean(total([each])));
  console.log(`  ${NAMES[start]}: ${line(total(own))}; lists a row at an import where keeping it missed no edit in ${own.filter(({ needless }) => needless > 0).length}${red[0] ? `; first red: ${said(red.sort((x, y) => (x.past + x.next).length - (y.past + y.next).length)[0])}` : ""}`);
}
// The same history with the two starts: which one lists a row at any import, and which one leaves one open.
const at = new Map(groups.get("empty").map((each) => [said(each), each]));
for (const [name, listed] of [["at any import", (each) => Object.keys(each.listed).length > 0], ["at the end", (each) => each.lastLists > 0]]) {
  const more = groups.get("own").filter((each) => listed(each) && !listed(at.get(said(each))));
  const fewer = groups.get("own").filter((each) => !listed(each) && listed(at.get(said(each))));
  console.log(`  listed ${name}: ${groups.get("own").filter(listed).length} histories with {this computer: 1}, ${groups.get("empty").filter(listed).length} with empty; more in ${more.length}${more[0] ? ` (${said(more[0])})` : ""}, fewer in ${fewer.length}${fewer[0] ? ` (${said(fewer[0])})` : ""}`);
}
console.log("");
for (const start of ["own", "empty"]) check(`${NAMES[start]}: nothing overwritten, missed or silently apart; every history stops`, clean(total(groups.get(start))));
for (const start of ["shared", "empty decides"]) check(`${NAMES[start]}: caught, ${total(groups.get(start)).silent} histories lose an edit in no list, ${total(groups.get(start)).split} rows end apart`, !clean(total(groups.get(start))));
finish();
