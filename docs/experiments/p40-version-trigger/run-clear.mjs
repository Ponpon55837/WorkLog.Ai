// B. Tries every order of actions of `clearing-model.mjs` up to a depth, for the rules and for wrong versions of them.
// Each case runs in a thread of its own, as many at once as there are processors (at most four).
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { check, finish } from "./lib.mjs";

const LOST = "leaves a citation empty although the Session is here";
const EMPTIED = "empties the citation of a Session this computer has";
const OVERWRITES = "overwrites a write the file does not contain";
const CONFLICT = "reports a conflict between a copy and its successor";
const NEVER = "never settles: a conflict on every later import";
const OTHER = "holds another confirmation than its history";

const order = "last version of another";
const BRIEF = { order, fill: "file ?? local" };
const FILLED = { order, fill: "file ?? local Session", fillWhenSame: true };
const RECORDED = { order, fill: "file as it is", recorded: true };

const cases = [];
const run = (name, rule, setting, expected) => cases.push({ name, rule, setting, expected });
const title = (text) => cases.push({ title: text });

let states = 0;
function judge({ name, expected }, result) {
  states += result.states;
  console.log(`\n${name}: ${result.states} states, ${result.imports} imports judged, settles within ${result.rounds} rounds`);
  for (const [kind, { count, trace, detail }] of result.faults) console.log(`     ${count} x ${kind}\n       ${trace.join(" > ")} | ${detail}`);
  const kinds = [...result.faults.keys()];
  check(
    `${name}: ${expected.length === 0 ? "no fault" : `shows "${expected.join('", "')}"`}`,
    expected.length === 0 ? kinds.length === 0 : expected.every((kind) => kinds.includes(kind)),
    kinds.join("; "),
  );
}

title("== the rule of the brief, both computers start with everything");
run("brief, depth 6", BRIEF, { depth: 6 }, []);

title("== where the rule of the brief fails, by its own shortest trace");
run("brief, trust not confirmed at the start, depth 5", BRIEF, { depth: 5, confirmed: false }, [LOST]);
run("brief, B starts empty, depth 5", BRIEF, { depth: 5, empty: true }, [LOST]);
run("brief, a withdrawn confirmation by hand, depth 6", BRIEF, { depth: 6, confirmed: false, names: ["trust"], deletes: false }, [OTHER]);

title("== the rule with only a Session filled in, also at the same version");
run("filled, depth 6", FILLED, { depth: 6 }, []);
run("filled, B starts empty, depth 6", FILLED, { depth: 6, empty: true }, [LOST]);
run("filled, a withdrawn confirmation by hand, depth 7", FILLED, { depth: 7, confirmed: false, names: ["trust"], deletes: false }, []);
run("filled, trust not confirmed at the start, depth 5", FILLED, { depth: 5, confirmed: false }, [LOST]);

title("== the deletion records what it emptied and a file sends `value ?? record`: nothing is left to guess");
run("recorded, depth 6", RECORDED, { depth: 6 }, []);
run("recorded, trust not confirmed at the start, depth 5", RECORDED, { depth: 5, confirmed: false }, []);
run("recorded, trust alone, not confirmed at the start, depth 7", RECORDED, { depth: 7, confirmed: false, names: ["trust"] }, []);
run("recorded, B starts empty, depth 6", RECORDED, { depth: 6, empty: true }, []);

title("== which copy is newer");
const edits = { depth: 6, names: ["made"], deletes: false };
run("previous version, two computers", { ...RECORDED, order: "previous version" }, edits, [CONFLICT, NEVER]);
run("last version of another, two computers", RECORDED, edits, []);
const three = { depth: 6, names: ["made"], deletes: false, computers: ["A", "B", "C"] };
run("last version of another, three computers", RECORDED, three, [CONFLICT]);
run("version vector, three computers", { ...RECORDED, order: "version vector" }, three, []);

title("== wrong versions of the rule");
run("wrong: a clearing gives a version", { ...BRIEF, clearingCounts: true }, { depth: 5 }, [CONFLICT]);
run("wrong: the file's empty value is written", { ...BRIEF, fill: "file as it is" }, { depth: 5 }, [EMPTIED]);
run("wrong: an empty value differs from a value", { ...BRIEF, strict: true }, { depth: 5 }, [CONFLICT]);
run("wrong: a conflict takes the file", { ...BRIEF, fileWins: true }, { depth: 5 }, [OVERWRITES]);
run("wrong: the pair filled in column by column", { ...BRIEF, fill: "file ?? local, each column" }, { depth: 5 }, [OTHER]);


  const waiting = cases.filter((item) => item.rule);
  const work = async (worker) => {
    for (let item = waiting.shift(); item; item = waiting.shift()) {
      worker.postMessage({ rule: item.rule, setting: item.setting });
      item.result = await new Promise((resolve, reject) => {
        worker.once("message", resolve);
        worker.once("error", reject);
      });
    }
    await worker.terminate();
  };
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, () => work(new Worker(join(import.meta.dirname, "clearing-worker.mjs")))));
  for (const item of cases) {
    if (item.title) console.log(`\n${item.title}`);
    else judge(item, item.result);
  }
  check("the brief's rule: at least 1,000 states at a depth of at least 5", cases.find((item) => item.rule).result.states >= 1000);
  console.log(`\n${states} states in all`);
  finish();
