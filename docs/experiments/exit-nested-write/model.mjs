// The transaction the invariants describe, over a tree of steps. It imports nothing of the product and runs no SQL.
//
//   P1  ∀ depth: a nested write that throws leaves nothing, and what it registered is abandoned, each once, before its
//       caller goes on
//   P2  the engine rolled the transaction back ⟹ nothing of the call stays, and the call throws the first reason
//   P3  what succeeds is written, and its after-commit actions run, in the order of the program
//
// Steps (`id` is the step's place in the tree, `numbered`):
//   write key | act | defer | fail kind caught | nest caught steps | own caught steps
// `caught`: the enclosing body catches the error and goes on. `own` is a SAVEPOINT the body opens itself: its rows go
// back when it throws, its registered actions do not. `defer` leaves a violation that only COMMIT reports.

/** Whether the engine rolls the whole transaction back when a statement fails so (run-trees.mjs asks the engine too). */
export const LOSES = {
  throw: false,
  abort: false,
  "full-many": false,
  rollback: true,
  "or-rollback": true,
  "full-one": true,
};
export const BEFORE = { k0: "before" };
export const DEFERRED = "deferred";

export function numbered(steps) {
  let id = 0;
  const visit = (step) => ({ ...step, id: (id += 1), ...(step.steps ? { steps: step.steps.map(visit) } : {}) });
  return steps.map(visit);
}

/**
 * What a call with this body must leave: `rows`, the `error` it throws (null when it returns) and the `trace` of
 * everything a caller can see, in order. `losses` lists each time the engine rolled back, `direct` where it was
 * caught before it left the innermost nested write around the statement (or the outer body), so no boundary saw it.
 */
export function expected(tree) {
  let rows = { ...BEFORE };
  let first; // the first reason of a loss
  const losses = [];
  const trace = [];
  const registered = [];

  let unseen; // a loss on its way out that has crossed no nested write yet

  const attempt = (step, work, failed) => {
    const saved = { ...rows };
    try {
      work();
    } catch (error) {
      rows = saved;
      failed?.();
      trace.push(`${step.op}@${step.id} threw ${error}`);
      if (step.op === "nest") unseen = undefined;
      if (!step.caught) throw error;
      if (unseen) unseen.direct = true;
      unseen = undefined;
      return;
    }
    trace.push(`${step.op}@${step.id} returned`);
  };
  const abandon = (ids) => ids.forEach((id) => trace.push(`abandoned ${id}`));

  const run = (steps) => {
    for (const step of steps) {
      if (step.op === "write") rows[step.key] = `v${step.id}`;
      else if (step.op === "defer") rows[DEFERRED] = "yes";
      else if (step.op === "act") registered.push(step.id);
      else if (step.op === "fail") {
        const reason = `${step.kind}@${step.id}`;
        if (LOSES[step.kind]) {
          losses.push({ reason, direct: Boolean(step.caught) });
          if (!step.caught) unseen = losses.at(-1);
          first ??= reason;
        }
        if (!step.caught) throw reason;
      } else if (step.op === "nest") {
        const mark = registered.length;
        attempt(
          step,
          () => {
            if (first) throw first;
            run(step.steps);
            if (first) throw first;
          },
          () => abandon(registered.splice(mark)),
        );
      } else {
        const openedAfterLoss = Boolean(first);
        attempt(step, () => {
          run(step.steps);
          if (first && !openedAfterLoss) throw "own savepoint gone";
        });
      }
    }
  };

  let error = null;
  try {
    run(tree);
    if (rows[DEFERRED]) throw "commit";
  } catch (thrown) {
    error = thrown;
  }
  error = first ?? error;
  if (error === null) registered.forEach((id) => trace.push(`committed ${id}`));
  else {
    rows = { ...BEFORE };
    abandon(registered);
  }
  return { rows, error, trace, losses };
}

const sorted = (rows) => JSON.stringify(Object.entries(rows).sort());
/** Every action the call registered was abandoned once and none ran. */
const allAbandoned = ({ trace, registered }) =>
  registered.every((id) => trace.filter((line) => line === `abandoned ${id}`).length === 1) &&
  !trace.some((line) => line.startsWith("committed"));

/** The part of the invariants a tree is about, from the model alone. */
export function classOf({ losses, trace, error }) {
  if (losses.some((loss) => loss.direct)) return "boundary";
  if (losses.length > 1) return "P2 (lost again)";
  if (losses.length === 1) return "P2";
  return error === null && !trace.some((line) => line.includes("threw")) ? "P3" : "P1";
}

/** Every property, with what it says; the ones of a class are asked of the trees of that class. */
export const PROPERTIES = {
  "P1 writes": "a nested write that throws leaves nothing, everything else stays",
  "P1 actions": "abandoned once each before the caller goes on; the rest run after COMMIT",
  "P1 error": "the call throws what its body threw",
  "P2 writes": "nothing of the call stays",
  "P2 error": "the call throws the first reason",
  "P2 actions": "every registered action is abandoned once",
  "P2 (lost again) writes": "the same, when the engine rolls back a second time",
  "P2 (lost again) error": "",
  "P2 (lost again) actions": "",
  "P3 writes": "",
  "P3 actions": "in the order of the program",
  "P3 error": "",
  "boundary writes": "the error of a rollback was caught before any nested write saw it: nothing of the call stays",
  "boundary error": "the call throws the first reason",
  "boundary actions": "",
  "boundary throws": "the call does not report success",
  "next call": "the next call on the connection is not touched by this one",
};

/** The properties `seen` breaks. */
export function breaches(tree, seen) {
  const truth = expected(tree);
  const kind = classOf(truth);
  const broken = [];
  const ask = (name, holds) => holds || broken.push(`${kind} ${name}`);
  ask("writes", sorted(seen.rows) === sorted(truth.rows));
  ask("error", seen.error === truth.error);
  ask("actions", truth.losses.length ? allAbandoned(seen) : seen.trace.join("\n") === truth.trace.join("\n"));
  if (kind === "boundary") ask("throws", seen.error !== null);
  if (!seen.next) broken.push("next call");
  return broken;
}
