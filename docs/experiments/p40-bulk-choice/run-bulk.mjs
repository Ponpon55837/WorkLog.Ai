// What one press for all does: the same as one press a question, on both computers, and what is gone afterwards.
//   node run-bulk.mjs [seeds=6] [rate=4] [upgrade] [from=1]
import { bulk, content, inQuestion, lib, questionsOf, rowOf, rowsOfFile } from "./bulk.mjs";
import * as lab from "./bulk.mjs";
import { apart, dump, fork, settled, unlike } from "./apart.mjs";
import { clock, fileOf, on, random, take } from "./use.mjs";

const { check, finish } = lib;
const seeds = Number(process.argv.slice(2).find((each) => each.startsWith("seeds="))?.split("=")[1] ?? 6);
// Every import runs at the same moment, so what differs between two of them is not the time.
const apply = (machine, file, choices) => ((clock.now = MOMENT), on(machine), lab.apply(machine, file, choices));
const preview = (machine, file, choices) => (on(machine), lab.preview(machine, file, choices));
const rate = Number(process.argv.slice(2).find((each) => each.startsWith("rate="))?.split("=")[1] ?? 4);
const from = Number(process.argv.slice(2).find((each) => each.startsWith("from="))?.split("=")[1] ?? 1);
const upgrade = process.argv.slice(2).includes("upgrade");
const shuffled = (list, r) => list.map((each) => [r(), each]).sort(([x], [y]) => x - y).map(([, each]) => each);
const MOMENT = Date.UTC(2031, 0, 1);
const sum = { questions: 0, rows: 0, texts: 0, found: 0 };
const bad = { order: 0, spread: 0, back: 0, unequal: 0, missed: 0, asksAgain: 0, dryWrites: 0, outside: {}, leftNoVersion: 0, opened: 0 };
const kept = {};
const TEXTS = new Set(["title", "summary", "work_summary_json", "body", "review_reason", "void_reason", "question", "changed_files_json"]);

for (let seed = from; seed < from + seeds; seed += 1) {
  const { a, b, file } = apart(seed, { rate, upgrade });
  const before = dump(b.store.db);
  const first = preview(b, file);
  const keys = inQuestion(first.listed);
  const questions = questionsOf(b.store.db, file, keys);
  const theirs = rowsOfFile(file);
  sum.questions += questions.length;
  sum.rows += keys.length;
  for (const side of ["file", "local"]) {
    const all = bulk(keys, side);
    const seen = preview(b, file, all);
    if (Object.keys(unlike(before, dump(b.store.db))).length > 0) bad.dryWrites += 1;
    bad.opened += [...seen.listed.keys()].filter((key) => !first.listed.has(key)).length;
    bad.missed += inQuestion(seen.listed).length;
    bad.leftNoVersion += [...seen.listed.values()].filter(({ why }) => why === "no version left").length;

    const once = fork(b);
    apply(once, file, all);
    // One press a question, all in one import: the same map, whatever the order of the presses.
    const pressed = fork(b);
    apply(pressed, file, new Map(shuffled(questions, random(seed)).flatMap((question) => [...bulk(question, side)])));
    if (settled(pressed.store.db) !== settled(once.store.db)) bad.order += 1;
    // The questions spread over three imports of the same file.
    const spread = fork(b);
    const order = shuffled(questions, random(seed + 1));
    for (const part of [0, 1, 2]) apply(spread, file, new Map(order.filter((_, at) => at % 3 === part).flatMap((question) => [...bulk(question, side)])));
    if (settled(spread.store.db) !== settled(once.store.db)) bad.spread += 1;
    spread.store.close();

    const stored = dump(once.store.db);
    // What one press for all changes, next to an import without any answer.
    const none = fork(b);
    apply(none, file);
    const changes = (bad.outside[side] ??= {});
    for (const [name, n] of Object.entries(unlike(dump(none.store.db), stored))) changes[name] = (changes[name] ?? 0) + n;
    // Is a replaced text still anywhere in the database?
    for (const key of keys) {
      const table = key.split(" ")[0];
      const [mine, other] = [rowOf(b.store.db, key), theirs.get(key)];
      const [stays, goes] = side === "file" ? [other, mine] : [mine, other];
      for (const column of content.contentColumns(table)) {
        if (goes[column] === stays[column] || goes[column] === null || typeof goes[column] !== "string") continue;
        if (!TEXTS.has(column)) continue;
        const where = [...stored].filter(([, rows]) => [...rows.values()].some((row) => Object.values(row).some((each) => typeof each === "string" && each.includes(goes[column])))).map(([name]) => name);
        const own = ((kept[side] ??= {})[`${table}.${column}`] ??= { texts: 0, still: 0, in: {} });
        own.texts += 1;
        if (where.length > 0) own.still += 1;
        for (const name of where) own.in[name] = (own.in[name] ?? 0) + 1;
      }
    }
    // The other computer takes the answers, and this one its file.
    const other = fork(a);
    const back = fileOf(once);
    // A held row may be told again; that is a notice, not a question.
    const asks = inQuestion(preview(other, back).listed);
    bad.back += asks.length;
    bad.why = [...(bad.why ?? []), ...asks.map((key) => `${side} ${key.split(" ")[0]}`)];
    apply(other, back);
    const last = take(once, other);
    if (inQuestion(last.listed).length > 0) bad.asksAgain += 1;
    const alike = (machine) => JSON.stringify([...lab.versions.contentsOf(machine.store.db)].filter(([key]) => keys.includes(key)).sort());
    if (alike(once) !== alike(other)) bad.unequal += 1;
    for (const machine of [once, pressed, none, other]) machine.store.close();
  }
  a.store.close();
  b.store.close();
}
console.log(`${seeds} pairs, 30 days apart, rate ${rate}${upgrade ? ", just upgraded" : ""}: ${sum.questions} questions, ${sum.rows} rows`);
console.log("changed beside an import without answers, rows by column:", JSON.stringify(bad.outside));
for (const [side, columns] of Object.entries(kept)) for (const [name, { texts, still, in: where }] of Object.entries(columns)) console.log(`  ${side}: ${name}: ${texts} replaced, still in the database ${still} ${still ? JSON.stringify(where) : ""}`);
check("one press for all = one press a question, in any order", bad.order === 0, `${bad.order} differ`);
check("and the same when they are spread over three imports", bad.spread === 0, `${bad.spread} differ`);
check("a preview with all answered writes nothing", bad.dryWrites === 0);
check("after one press nothing of S is open", bad.missed === 0, `${bad.missed} open`);
check("the other computer is asked nothing by the file that goes back", bad.back === 0, `${bad.back} listed ${[...new Set(bad.why ?? [])].join(", ")}`);
check("and nothing when its file comes here again", bad.asksAgain === 0);
check("the answered rows are the same on both", bad.unequal === 0, `${bad.unequal} pairs`);
console.log(`rows listed only after the press: ${bad.opened}, of them "no version left": ${bad.leftNoVersion}`);
finish();
