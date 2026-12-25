// Random histories: writes, backups, one preview, others writing or swapping files at a random point, one restore.
// `play` returns what breaks the three properties, judged by truth.mjs.
import { cpSync } from "node:fs";
import { attempt, content, filesOf, traces, World } from "./world.mjs";
import { RULES } from "./model.mjs";
import { truthOf } from "./truth.mjs";

export function randomOf(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n) => Math.floor(next() * n);
  return { below, pick: (list) => list[below(list.length)] };
}

const STATUSES = ["passed", "failed", "in_progress", "not_run", null];

/** One write; every one but `audit` changes what a person wrote. */
function step(world, random) {
  const ids = world.ids();
  const kind = ids.length < 2 ? "add" : random.pick(["add", "backdate", "verify", "verify", "void", "remove", "retitle"]);
  const id = ids.length ? random.pick(ids) : undefined;
  if (kind === "add") world.add(random.pick(STATUSES));
  else if (kind === "backdate") world.add(random.pick(STATUSES), random.below(500));
  else if (kind === "verify") world.verify(id, random.pick(STATUSES.slice(0, 4)), `s${random.below(1000)}`);
  else if (kind === "void") world.voided(id, random.below(3) > 0);
  else if (kind === "remove") world.remove(id);
  else world.retitle(id, `t${random.below(1000)}`);
}

const POINTS = ["previewing", "confirming", "before-copy", "after-copy"];

export function play(seed, rules = RULES) {
  const random = randomOf(seed);
  const world = new World().seed();
  const steps = (n) => {
    for (let i = 0; i < n; i += 1) step(world, random);
  };
  steps(1 + random.below(5));
  const source = world.backup("chosen");
  steps(random.below(4));
  const other = world.backup("other");
  steps(random.below(4));
  const shownSource = content(source);
  const who = random.pick(["nobody", "nobody", "writer", "swapper", "auditor"]);
  const point = random.pick(who === "swapper" ? POINTS : POINTS.slice(1));
  const act = { writer: () => step(world, random), swapper: () => cpSync(other, source), auditor: () => world.audit() };
  const problems = [];
  const truth = truthOf(world.path, source);
  const shownCurrent = content(world.path);
  let before;
  let atLock;
  const run = attempt(world, source, {
    rules,
    between: {
      ...(act[who] ? { [point]: act[who] } : {}),
      "under-lock": () => {
        before = filesOf(world);
        atLock = content(world.path);
      },
    },
  });
  if (who !== "swapper" || point !== "previewing") {
    const { status, ...counts } = run.seen;
    if (JSON.stringify({ status, ...counts }) !== JSON.stringify({ status: "compared", ...truth })) {
      problems.push(`P1 shown ${JSON.stringify(run.seen)}, true ${JSON.stringify(truth)}`);
    }
  }
  const replaced = run.result !== undefined;
  if (replaced && content(world.path) !== shownSource) problems.push("P2 restored something other than what was shown");
  if (replaced && atLock !== shownCurrent) problems.push("P2 replaced a database other than the one shown");
  if (!replaced && !run.refused) problems.push(`the restore failed: ${run.error}`);
  if (run.refused) {
    if (atLock !== undefined && (traces(world, before).length || content(world.path) !== atLock)) {
      problems.push("P2 a refusal moved something");
    }
    // The swapped file may hold the same data; its bytes are still another file's.
    if (who === "nobody" || who === "auditor") problems.push(`P3 refused though nothing changed (${who} at ${point})`);
  }
  world.stop();
  return { problems, outcome: `${who}/${replaced ? "restored" : "refused"}`, truth };
}
