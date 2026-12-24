// A small model of the design, to look for counterexamples deeper than the product can be enumerated: every reachable
// state of a chain up to a number of steps, for any shape of chain. It proves nothing by itself: what it finds is
// replayed on the product by `run-model.mjs`, and what it does not have (text, reports, times) is not covered.
// A state: for each computer, for each row, null or [own, ...vector]. Held is always computed.
export const SHAPES = {
  "O<N": { earlier: [null, 0], names: "ON" },
  "O<N<R": { earlier: [null, 0, 1], names: "ONR" },
  "O<N, O<M": { earlier: [null, 0, 0], names: "ONM" },
  "O<N<R, O<M": { earlier: [null, 0, 1, 0], names: "ONRM" },
};
const ancestors = (earlier, i) => (earlier[i] === null ? [] : [earlier[i], ...ancestors(earlier, earlier[i])]);

export function makeModel({ shape, count, given = "answer", choices = false, late = [] }) {
  const { earlier, names } = SHAPES[shape];
  const up = earlier.map((_, i) => ancestors(earlier, i));
  const down = earlier.map((_, i) => earlier.flatMap((__, j) => (up[j].includes(i) ? [j] : [])));
  const size = earlier.length;
  const own = (rows, i) => Boolean(rows[i]?.[0]);
  const held = (rows, i) => own(rows, i) && down[i].some((j) => own(rows, j));
  const shown = (rows, i) => own(rows, i) && !held(rows, i);
  const question = (rows, w) => {
    const line = [w, ...up[w], ...down[w]];
    const asked = line.filter((z) => own(rows, z) && (held(rows, z) || up[z].some((x) => line.includes(x) && held(rows, x))));
    return asked.includes(w) ? asked : [];
  };
  /** One local transaction: `next` gives the states a person's write leaves, by row. */
  function write(rows, me, next) {
    const after = rows.map((row) => row && [...row]);
    const changed = Object.entries(next).filter(([i, value]) => !after[i] || Boolean(after[i][0]) !== value).map(([i]) => Number(i));
    const bump = (i) => (after[i][me + 1] += 1);
    for (const i of changed) {
      after[i] ??= [0, ...Array(count).fill(0)];
      after[i][0] = Number(next[i]);
      bump(i);
    }
    const others = new Set(changed.filter((w) => rows[w]).flatMap((w) => question(rows, w).filter((z) => z !== w)));
    if (given === "answer") others.forEach(bump);
    if (given === "freed") for (const z of others) if (held(rows, z) && !held(after, z)) bump(z);
    return after;
  }
  const active = (rows, list) => Object.fromEntries(list.filter((i) => own(rows, i)).map((i) => [i, false]));
  function edits(rows, me) {
    const found = [];
    for (let i = 0; i < size; i += 1) {
      if (!rows[i]) {
        if (late.includes(i) && rows[earlier[i]]) found.push([`+${names[i]}`, write(rows, me, { ...active(rows, up[i]), [i]: true })]);
      } else if (own(rows, i)) found.push([`${held(rows, i) ? "x" : "-"}${names[i]}`, write(rows, me, { [i]: false })]);
      else if (!down[i].some((j) => shown(rows, j))) found.push([`+${names[i]}`, write(rows, me, { ...active(rows, up[i]), [i]: true })]);
    }
    return found;
  }
  /** `pick`: for each diverged row, "file" or "local"; without one the row stays and is listed. */
  function take(rows, file, me, pick) {
    const listed = [];
    const after = rows.map((here, i) => {
      const sent = file[i];
      if (!sent) return here;
      if (!here) return sent;
      const joined = here.map((n, at) => (at === 0 ? n : Math.max(n, sent[at])));
      if (here[0] === sent[0]) return joined;
      if (sent.every((n, at) => at === 0 || n >= here[at])) return sent;
      if (here.every((n, at) => at === 0 || n >= sent[at])) return here;
      if (pick?.[i]) {
        const value = [...joined];
        value[0] = pick[i] === "file" ? sent[0] : here[0];
        value[me + 1] += 1;
        return value;
      }
      listed.push(i);
      return here;
    });
    return { after, listed, held: after.flatMap((_, i) => (held(after, i) ? [i] : [])) };
  }
  function settle(state) {
    let now = state;
    for (let round = 1; ; round += 1) {
      const before = JSON.stringify(now);
      let listed = 0;
      for (let from = 0; from < count; from += 1)
        for (let to = 0; to < count; to += 1) {
          if (from === to) continue;
          const taken = take(now[to], now[from], to);
          listed += taken.listed.length + taken.held.length;
          now = now.map((rows, at) => (at === to ? taken.after : rows));
        }
      if (JSON.stringify(now) === before) return { state: now, listed };
      if (round > 20) return { state: now, listed, endless: true };
    }
  }
  const view = (rows) => rows.map((_, i) => (rows[i] ? Number(shown(rows, i)) : "-")).join("");
  /** The three rules of the screen, over a state from which every computer takes every file. */
  function judge(state) {
    const end = settle(state);
    const some = (rows) => rows.some((_, i) => shown(rows, i));
    if (end.endless) return "endless";
    if (end.listed === 0 && state.every(some) && !end.state.some(some)) return "none left";
    if (end.listed === 0 && new Set(end.state.map(view)).size > 1) return "apart";
    return undefined;
  }
  function nexts(state, last) {
    const found = [];
    state.forEach((rows, me) => {
      for (const [name, after] of edits(rows, me)) found.push([`${"ABC"[me]}${name}`, state.map((each, at) => (at === me ? after : each))]);
      state.forEach((file, from) => {
        if (from === me || last === `${"ABC"[from]}>${"ABC"[me]}`) return;
        const name = `${"ABC"[from]}>${"ABC"[me]}`;
        const { after, listed } = take(rows, file, me);
        found.push([name, state.map((each, at) => (at === me ? after : each))]);
        if (!choices) return;
        for (let bits = 0; bits < 3 ** listed.length; bits += 1) {
          const pick = {};
          listed.forEach((row, at) => (pick[row] = [undefined, "file", "local"][Math.floor(bits / 3 ** at) % 3]));
          if (Object.values(pick).some(Boolean) && (choices !== "together" || new Set(Object.values(pick)).size === 1))
            found.push([`${name}(${listed.filter((row) => pick[row]).map((row) => `${names[row]}:${pick[row]}`).join(",")})`, state.map((each, at) => (at === me ? take(rows, file, me, pick).after : each))]);
        }
      });
    });
    return found;
  }
  /** Breadth first over states, so the first history found for a fault is a shortest one. `starts`: strings of 0, 1, -. */
  function search(starts, depth, limit = 1_500_000) {
    const seen = new Set();
    const faults = {};
    let level = starts.map((start) => {
      const rows = [...start].map((each) => (each === "-" ? null : [Number(each), 1, ...Array(count - 1).fill(0)]));
      return { state: Array.from({ length: count }, () => rows), path: [start] };
    });
    let states = 0;
    let steps = 0;
    for (; steps <= depth && level.length > 0 && states < limit; steps += 1) {
      const next = [];
      for (const { state, path } of level) {
        const key = JSON.stringify(state);
        if (seen.has(key)) continue;
        seen.add(key);
        states += 1;
        const fault = judge(state);
        if (fault) {
          faults[fault] ??= { n: 0, steps, first: path.join(" ") };
          faults[fault].n += 1;
        }
        if (steps < depth) for (const [name, after] of nexts(state, path.at(-1))) next.push({ state: after, path: [...path, name] });
      }
      level = next;
    }
    return { states, depth: steps - 1, faults };
  }
  return { search };
}
