// node --no-warnings docs/experiments/p40-request-rows/run-exchange.mjs [--count 4]
// C. Two machines that hold one written page with one waiting request do every sequence of up to 4 operations, then send
// files back and forth until nothing changes.
// Truth: sets kept by the script. A machine knows the requests made on it and those of every file it took; a read
// shows what the machine knows; an answer that succeeded settles what its read showed. No id, token, row or stored
// answer is read for it.
import { spawn } from "node:child_process";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { backup } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { patchedProduct, TODAY } from "./setup.mjs";
import { FLAGS, Report } from "../exit-open-requests/report.mjs";
import { exchange, folder, Machine, onDisk, product, resetClock, seedIds, tick } from "./world.mjs";

const WORKERS = 4;
const ANSWERS = "SCX";
const HOUR = 3_600_000;
const OPEN_LENGTH = Number(FLAGS.count ?? 3);
const COLD_LENGTH = Math.min(OPEN_LENGTH + 1, 4);
/** R request, r read, S save, C still correct, X withdraw, I take the other machine's file. */
const PASSES = {
  [`up to ${COLD_LENGTH} steps, newer-wins, b one hour behind`]: { length: COLD_LENGTH, open: false, behind: HOUR, ops: "RrSCXI" },
  [`up to ${OPEN_LENGTH} steps with both pages open, merge`]: {
    length: OPEN_LENGTH,
    open: true,
    behind: 0,
    strategy: "merge",
    ops: "RrSCXI",
  },
  "today's product, up to 3 steps with both pages open": { length: 3, open: true, behind: 0, ops: "RrSCI", today: true },
};
const DONE = new Set(["knowledge_page_saved", "knowledge_page_checked"]);

/**
 * Every sequence of up to `length` steps, less those that are another one of them: the two machines start alike, so the
 * first step is a's; a read writes nothing, so it changes places with a step of the other machine and is worth a step
 * only when an answer uses it.
 */
function sequences({ length, ops, open }) {
  const steps = ["a", "b"].flatMap((name) => [...ops].map((op) => name + op));
  let grown = [[]];
  const all = [];
  for (let i = 0; i < length; i += 1) {
    grown = grown.flatMap((begun) => steps.map((step) => [...begun, step]));
    all.push(...grown.filter((sequence) => counts(sequence, open)));
  }
  return all;
}

function counts(sequence, open) {
  return (
    sequence[0][0] === "a" &&
    sequence.every(([name, op], place) => {
      const before = sequence.slice(0, place);
      if (ANSWERS.includes(op) && !open && !before.includes(`${name}r`)) return false;
      if (op === "r") {
        const next = sequence.slice(place + 1).find((step) => step[0] === name && (ANSWERS + "r").includes(step[1]));
        if (next === undefined || next[1] === "r") return false;
      }
      const last = before.at(-1);
      return !(last?.[0] === "b" && name === "a" && (op === "r" || last[1] === "r"));
    })
  );
}

/** Two machines at the start, and `start()`: the pair put back there. A pair stays open, so its statements stay warm. */
function template(made, behind) {
  seedIds(3);
  resetClock();
  const a = new Machine(made, onDisk()).start();
  a.request();
  tick();
  a.save(a.read().reviewToken);
  tick();
  a.request();
  tick();
  const b = new Machine(made, onDisk()).adopt(a);
  for (const machine of [a, b]) machine.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const first = a.pending();
  const open = (machine) => {
    const path = join(folder("db"), "work.db");
    copyFileSync(machine.path, path);
    const opened = new Machine(made, path, machine);
    opened.db.exec("PRAGMA synchronous = OFF");
    return opened;
  };
  const sides = (left, right) => ({
    a: { machine: left, late: 0, knows: new Set(first), read: undefined },
    b: { machine: right, late: behind, knows: new Set(first), read: undefined },
  });
  const warm = [open(a), open(b)];
  return {
    start: async () => {
      await backup(a.db, warm[0].path);
      await backup(b.db, warm[1].path);
      return sides(...warm);
    },
    fresh: () => sides(open(a), open(b)),
  };
}

function run(sequence, { open, strategy = "newer-wins" }, world) {
  resetClock();
  seedIds(5);
  for (let i = 0; i < 10; i += 1) tick();
  const settled = new Set();
  const act = (side, op, other) => {
    const { machine, knows } = side;
    tick(side.late);
    if (op === "R") knows.add(machine.request());
    else if (op === "I") {
      machine.import(other.machine.file(), { strategy });
      for (const id of other.knows) knows.add(id);
    } else if (op === "r")
      side.read = { token: machine.read().reviewToken, page: machine.page(), shown: new Set(knows) };
    else {
      const { token, page, shown } = side.read;
      const result =
        op === "S"
          ? machine.save(token)
          : op === "C"
            ? machine.check(token)
            : machine.answer(
                page,
                "cancelled",
                (page.updateRequests ?? []).map(({ id }) => id),
              );
      if (DONE.has(result.outcome) || result.answered > 0) for (const id of shown) settled.add(id);
    }
  };
  if (open) for (const side of [world.a, world.b]) act(side, "r");
  for (const [name, op] of sequence) act(world[name], op, world[name === "a" ? "b" : "a"]);
  tick();
  const [a, b] = [world.a.machine, world.b.machine];
  const rounds = exchange(a, b, { strategy });
  const asked = new Set([...world.a.knows, ...world.b.knows]);
  const waits = [...asked].filter((id) => !settled.has(id));
  const pending = [a.pending(), b.pending()];
  const text = (machine) => {
    const { version, sections_json: sections } = machine.db.prepare("SELECT * FROM knowledge_pages").get();
    return `${version} ${sections}`;
  };
  return {
    rows: [a.stored(), b.stored()],
    rounds,
    lost: waits.some((id) => pending.some((ids) => !ids.includes(id))),
    revived: pending.some((ids) => ids.some((id) => settled.has(id))),
    unlike: JSON.stringify(a.stored()) !== JSON.stringify(b.stored()),
    // The template's first request was settled before the start.
    missing: a.rows && a.stored().length !== asked.size + 1,
    bodies: text(a) !== text(b),
    settledSome: settled.size > 0,
  };
}

if (process.env.P40_WORKER !== undefined) {
  const worker = Number(process.env.P40_WORKER);
  const roots = { today: await product(TODAY), next: await product(await patchedProduct()) };
  const answer = {};
  for (const [name, pass] of Object.entries(PASSES)) {
    if (pass.today && OPEN_LENGTH < 3) continue;
    const pair = template(pass.today ? roots.today : roots.next, pass.behind);
    const count = { sequences: 0, settledSome: 0, lost: 0, revived: 0, unlike: 0, missing: 0, bodies: 0, endless: 0, warmDiffers: 0 };
    const first = {};
    let rounds = 0;
    for (const [index, sequence] of sequences(pass).entries()) {
      if (index % WORKERS !== worker) continue;
      const result = run(sequence, pass, await pair.start());
      if (index % 97 === worker) {
        const again = pair.fresh();
        result.warmDiffers = JSON.stringify(run(sequence, pass, again)) !== JSON.stringify(result);
        again.a.machine.close();
        again.b.machine.close();
      }
      result.endless = result.rounds === undefined;
      count.sequences += 1;
      rounds = Math.max(rounds, result.rounds ?? 0);
      for (const key of Object.keys(count)) {
        if (!result[key]) continue;
        count[key] += 1;
        first[key] ??= sequence.join(" ");
      }
    }
    answer[name] = { count, first, rounds };
  }
  process.stdout.write(JSON.stringify(answer));
  process.exit();
}

const report = new Report("run-exchange");
const root = await patchedProduct();
const answers = await Promise.all(
  Array.from({ length: WORKERS }, (_, worker) => {
    const child = spawn(process.execPath, ["--no-warnings", fileURLToPath(import.meta.url), "--count", String(OPEN_LENGTH)], {
      env: { ...process.env, P40_WORKER: String(worker), P40_PRODUCT: root },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let text = "";
    child.stdout.on("data", (part) => (text += part));
    return new Promise((done, fail) =>
      child.on("close", (code) => (code === 0 ? done(JSON.parse(text)) : fail(new Error(`worker ${worker}: ${code}`)))),
    );
  }),
);
const table = {};
for (const [name, pass] of Object.entries(PASSES)) {
  const parts = answers.map((answer) => answer[name]).filter(Boolean);
  if (parts.length === 0) continue;
  const count = {};
  const first = {};
  for (const part of parts) {
    for (const [key, value] of Object.entries(part.count)) count[key] = (count[key] ?? 0) + value;
    for (const [key, sequence] of Object.entries(part.first)) first[key] ??= sequence;
  }
  table[name] = { ...count, "most rounds": Math.max(...parts.map((part) => part.rounds)) };
  const wrong = ["lost", "revived", "unlike", "missing", "endless", "warmDiffers"].filter((key) => count[key] > 0);
  if (pass.today) {
    const { lost, revived } = first;
    report.check(`${name}: requests are lost`, count.lost > 0, first);
    console.log(`          first lost: ${lost}; first settled one that waits again: ${revived}`);
  } else {
    report.check(`${name}: nothing lost, nothing back, both alike`, wrong.length === 0, first);
    report.check(`${name}: every sequence ran`, count.sequences === sequences(pass).length && count.settledSome > 0);
  }
}
console.table(table);
report.finish();
