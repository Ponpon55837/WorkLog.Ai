// Random trees of nested writes, their shrinking, and how one is printed.
import { LOSES, numbered } from "./model.mjs";

/** mulberry32: a small generator with a 32-bit state, so a seed is a tree. */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function generate(seed) {
  const next = random(seed);
  const below = (bound) => Math.floor(next() * bound);
  const kinds = Object.keys(LOSES);
  // Half of the trees never lose the transaction, so deep trees of P1 and P3 are common too.
  const allowed = seed % 2 ? kinds : kinds.filter((kind) => !LOSES[kind]);
  const quiet = seed % 6 === 0;
  let left = 14;
  const body = (depth) => {
    const steps = [];
    for (let count = 1 + below(4); count > 0 && left > 0; count -= 1) {
      left -= 1;
      const pick = next();
      if (pick < 0.4 && depth < 5) steps.push({ op: "nest", caught: next() < 0.75, steps: body(depth + 1) });
      else if (pick < 0.47 && depth < 5) steps.push({ op: "own", caught: next() < 0.6, steps: body(depth + 1) });
      else if (pick < 0.7) steps.push({ op: "write", key: `k${below(4)}` });
      else if (pick < 0.82) steps.push({ op: "act", ...(next() < 0.2 ? { throws: true } : {}) });
      else if (pick < 0.84 && !quiet) steps.push({ op: "defer" });
      else if (!quiet) {
        const kind = allowed[below(allowed.length)];
        steps.push({ op: "fail", kind, ...(kind !== "throw" && next() < 0.25 ? { caught: true } : {}) });
      }
    }
    return steps;
  };
  return numbered(body(0));
}

/** Every tree one edit smaller: a step gone, or a nest or savepoint replaced by what it holds. */
function* smaller(steps) {
  for (const [index, step] of steps.entries()) {
    const around = (inside) => [...steps.slice(0, index), ...inside, ...steps.slice(index + 1)];
    yield around([]);
    if (!step.steps) continue;
    yield around(step.steps);
    for (const inside of smaller(step.steps)) yield around([{ ...step, steps: inside }]);
  }
}

/** Greedy: takes the first smaller tree that still breaks, until none does. Each step removes one node, so it ends. */
export function shrink(tree, breaks) {
  for (;;) {
    let found;
    for (const candidate of smaller(tree)) {
      const same = numbered(candidate);
      if (breaks(same)) {
        found = same;
        break;
      }
    }
    if (!found) return tree;
    tree = found;
  }
}

export function show(steps, indent = "  ") {
  return steps
    .map((step) => {
      const name = [step.op, step.kind ?? step.key].filter(Boolean).join(" ");
      const line = `${indent}${step.id} ${name}${step.caught ? "  (caught, goes on)" : ""}`;
      return step.steps ? `${line}\n${show(step.steps, `${indent}  `)}` : line;
    })
    .join("\n");
}
