// The search the two models share: breadth first over whole states, so the first history that breaks a claim is a
// shortest one. `steps(state)` yields [label, next state, the claims this step breaks]; `claimsOf(state)` names those a
// state breaks by itself.

import { performance } from "node:perf_hooks";

export function explore({ start, steps, claimsOf }, limit) {
  const seen = new Set([JSON.stringify(start)]);
  const broken = new Map();
  let transitions = 0;
  const note = (claim, path) => {
    const known = broken.get(claim);
    if (known) known.count += 1;
    else broken.set(claim, { count: 1, path });
  };
  let frontier = [{ state: start, path: [] }];
  for (let step = 1; step <= limit; step += 1) {
    const next = [];
    for (const { state, path } of frontier) {
      for (const [label, after, claims] of steps(state)) {
        transitions += 1;
        const taken = [...path, label];
        for (const claim of claims) note(claim, taken);
        const key = JSON.stringify(after);
        if (seen.has(key)) continue;
        seen.add(key);
        for (const claim of claimsOf(after)) note(claim, taken);
        if (step < limit) next.push({ state: after, path: taken });
      }
    }
    frontier = next;
  }
  return { states: seen.size, transitions, broken };
}

/** Explores and prints one line for the model and one for each claim it breaks; answers what was broken. */
export function report(title, model, limit) {
  const began = performance.now();
  const { states, transitions, broken } = explore(model, limit);
  const seconds = ((performance.now() - began) / 1000).toFixed(1);
  console.log(`\n${title} | steps ${limit}, states ${states}, transitions ${transitions}, ${seconds}s`);
  if (broken.size === 0) console.log("  0 broken");
  for (const [claim, { count, path }] of broken) console.log(`  ${claim}: ${count}  shortest: ${path.join("; ")}`);
  return broken;
}
