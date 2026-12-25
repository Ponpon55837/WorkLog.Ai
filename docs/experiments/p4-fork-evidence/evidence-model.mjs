// #615: one reference of one Session on two computers. `truth` is folded from what users and Agents did, never from rows.
const TEXTS = ["passed", "failed"];
const start = () => ({ n: 1, t: 1, c: [0, 1].map(() => ({ rows: [], notes: [], truth: null, done: [], fixes: [] })) });
const clone = (s) => JSON.parse(JSON.stringify(s));
const add = (list, x) => { if (!list.some((y) => JSON.stringify(y) === JSON.stringify(x))) list.push(x); };

/** Shape A: the row keeps its id; the earlier text and the reason go to a note of the Session. */
export const IN_PLACE = {
  attach(w, s, text, plan) {
    const row = w.rows[0];
    if (!row) { w.rows.push({ id: `e${s.n++}`, text, void: 0, t: s.t }); return "attached"; }
    if (row.void) { plan.revive?.(row, s); return plan.voidedAnswer ?? "voided"; }
    return row.text === text ? "duplicate" : "conflict";
  },
  correct(w, s, { id, at, text }, plan) {
    const row = w.rows.find((r) => r.id === id);
    if (!row) return "not_found";
    if (!row.void && row.text === text) return plan.resendAnswer ?? "duplicate";
    if (!row.void && !plan.overLive) return "conflict";
    if (row.void !== at && !plan.anyVoid && !(plan.overLive && !row.void)) return "voided";
    if (!plan.noNote) add(w.notes, { id, from: plan.newTextOnly ? text : row.text, to: text, why: row.void });
    Object.assign(row, { text, void: 0 }, plan.sameTime ? {} : { t: s.t });
    return "attached";
  },
  carry(from, to, plan, strategy) {
    let conflicts = 0;
    for (const r of from.rows) {
      const mine = to.rows[0];
      if (!mine) to.rows.push({ ...r });
      else if (mine.id !== r.id) conflicts += 1;
      else if (JSON.stringify(mine) !== JSON.stringify(r) && (plan.anyAge ? true : r.t > mine.t))
        if (strategy === "newer-wins") Object.assign(mine, r); else conflicts += 1;
    }
    if (!plan.notesStay) for (const n of from.notes) add(to.notes, n);
    return conflicts;
  },
};
/** Shape B: a new row that names the voided one; at most one live row per reference, whichever way it comes in. */
export const NEW_ROW = {
  attach(w, s, text, plan) {
    const live = w.rows.find((r) => !r.void);
    if (live) return live.text === text ? "duplicate" : w.rows.some((r) => r.void && r.text === text) ? "voided" : "conflict";
    if (w.rows.length && !plan.attachAnyway) return "voided";
    w.rows.push({ id: `e${s.n++}`, text, void: 0, t: s.t, made: s.t, of: null });
    return "attached";
  },
  correct(w, s, { id, at, text }, plan) {
    const old = w.rows.find((r) => r.id === id);
    if (!old) return "not_found";
    const live = w.rows.find((r) => !r.void);
    if (live?.text === text) return plan.resendAnswer ?? "duplicate";
    if (!plan.forgetsVoided && w.rows.some((r) => r.of === id && r.text === text && (plan.anyVoid || r.made > at))) return "voided";
    if (live && !plan.secondLive) return "conflict";
    w.rows.push({ id: `e${s.n++}`, text, void: 0, t: s.t, made: s.t, of: id });
    add(w.notes, { id, from: old.text, to: text, why: old.void });
    return "attached";
  },
  carry(from, to, plan, strategy) {
    let conflicts = 0;
    // Voided rows first: one of them can free the place a live row needs.
    const order = plan.idOrder ? from.rows : [...from.rows].sort((a, b) => Number(!a.void) - Number(!b.void));
    for (const r of order) {
      const mine = to.rows.find((x) => x.id === r.id);
      const crowded = !r.void && to.rows.some((x) => x.id !== r.id && !x.void) && !plan.importCrowds;
      if (mine && JSON.stringify(mine) === JSON.stringify(r)) continue;
      if (mine && r.t <= mine.t && !plan.anyAge) continue;
      if (crowded || (mine && strategy !== "newer-wins")) { conflicts += 1; continue; }
      if (mine) Object.assign(mine, r); else to.rows.push({ ...r });
    }
    for (const n of from.notes) if (to.rows.some((r) => r.of === n.id)) add(to.notes, n);
    return conflicts;
  },
};

const live = (w) => w.rows.filter((r) => !r.void).map((r) => r.text);
function* steps(shape, plan, s) {
  for (const i of [0, 1]) {
    const act = (name, run) => { const after = clone(s); after.t += 1; const answer = run(after.c[i], after); return { name: `${"AB"[i]}:${name}`, i, after, answer }; };
    const w = s.c[i];
    for (const text of TEXTS) yield { ...act(`attach ${text}`, (x, a) => {
      const answer = shape.attach(x, a, text, plan);
      if (answer === "attached") x.truth = { id: x.rows.at(-1).id, text, on: true, t: a.t };
      return answer;
    }), asked: text, plain: true };
    for (const r of w.rows) {
      if (!r.void) yield act(`void ${r.id}`, (x, a) => { const y = x.rows.find((q) => q.id === r.id); y.void = a.t; y.t = a.t; if (x.truth?.id === r.id || live(x).length === 0) x.truth = { ...x.truth, on: false, t: a.t }; });
      else {
        if (live(w).length === 0) {
          yield act(`restore ${r.id}`, (x, a) => { const y = x.rows.find((q) => q.id === r.id); y.void = 0; y.t = a.t; x.truth = { id: r.id, text: r.text, on: true, t: a.t }; });
          for (const text of TEXTS) {
            if (text === r.text) continue;
            const request = { id: r.id, at: r.void, text };
            yield { ...act(`correct ${r.id}=${text}`, (x, a) => {
              const answer = shape.correct(x, a, request, plan);
              x.truth = { id: x.rows.at(-1).id, text, on: true, t: a.t };
              x.done.push(request);
              x.fixes.push({ from: r.text, to: text });
              return answer;
            }), asked: text, corrected: true, request };
          }
        }
      }
      if (!r.void) for (const text of TEXTS) if (text !== r.text) yield { ...act(`correct live ${r.id}=${text}`, (x, a) => shape.correct(x, a, { id: r.id, at: 0, text }, plan)), refused: true };
    }
    for (const strategy of ["newer-wins", "merge"]) {
      const after = clone(s);
      const [from, to] = [after.c[i], after.c[1 - i]];
      const conflicts = shape.carry(from, to, plan, strategy);
      if (from.truth && (!to.truth || (strategy === "newer-wins" && from.truth.id === to.truth.id && from.truth.t > to.truth.t))) to.truth = { ...from.truth };
      for (const d of from.done) add(to.done, d);
      if (shape === IN_PLACE) for (const f of from.fixes) add(to.fixes, f);
      yield { name: `${"AB"[i]}->${"BA"[i]} ${strategy}`, i: 1 - i, after, from: i, strategy, conflicts };
    }
  }
}
function canon(s) {
  const times = [...new Set(s.c.flatMap((w) => [...w.rows.flatMap((r) => [r.t, r.void, r.made ?? 0]), ...w.done.map((d) => d.at), ...w.notes.map((n) => n.why)]))].sort((a, b) => a - b);
  const at = (t) => times.indexOf(t);
  return JSON.stringify([s.n, s.c.map((w) => [w.rows.map((r) => ({ ...r, t: at(r.t), void: r.void && at(r.void), made: at(r.made ?? 0) })).sort((a, b) => (a.id < b.id ? -1 : 1)), w.notes.map((n) => JSON.stringify({ ...n, why: at(n.why) })).sort(), w.truth && [w.truth.id, w.truth.text, w.truth.on], w.done.map((d) => JSON.stringify({ ...d, at: at(d.at) })).sort(), w.fixes.map((f) => JSON.stringify(f)).sort()])]);
}
const rowsOf = (w) => JSON.stringify([w.rows, w.notes]);
function check(shape, plan, before, step) {
  const w = step.after.c[step.i];
  const now = live(w);
  if (now.length > 1) return "E1 one reference has at most one live text";
  if (shape === IN_PLACE && step.from === undefined && now.join() !== (w.truth?.on ? w.truth.text : "")) return "E2 the live text is the one last set by a person or Agent";
  if (step.refused && rowsOf(before.c[step.i]) !== rowsOf(w)) return "E3 only a voided record is corrected";
  if (step.asked) {
    const held = now.includes(step.asked);
    if ((step.answer === "attached" || step.answer === "duplicate") !== held) return "E4 the answer says whether the text is live";
  }
  if (step.corrected && !w.notes.some((n) => n.to === step.request.text && n.id === step.request.id && n.from !== n.to && n.why === step.request.at)) return "E5 the history holds the earlier text, the void and the new text";
  for (const text of TEXTS) {
    const again = clone(step.after);
    const answer = shape.attach(again.c[step.i], again, text, plan);
    if (w.rows.length && rowsOf(again.c[step.i]) !== rowsOf(w)) return "E6 a plain resend writes nothing";
    if (w.rows.length && !now.length && answer !== "voided") return "E4 the answer says whether the text is live";
  }
  for (const request of w.done) {
    if (!w.rows.some((r) => r.id === request.id)) continue;
    const again = clone(step.after);
    again.t += 1;
    const unheard = step.after.c[step.i].rows.some((r) => r.id === request.id && r.void === request.at) && shape === IN_PLACE;
    if (unheard) continue; // an add-only import kept the voided copy: here the correction was never made
    const answer = shape.correct(again.c[step.i], again, request, plan);
    if (rowsOf(again.c[step.i]) !== rowsOf(w)) {
      if (shape === NEW_ROW && !w.rows.some((r) => r.of === request.id && r.text === request.text && r.made > request.at)) continue;
      return "E7 a late correction request revives nothing";
    }
    if (now.includes(request.text) && answer !== "duplicate") return "E8 a correction sent again names the live record";
  }
  if (step.from !== undefined) {
    const twice = clone(step.after);
    shape.carry(twice.c[step.from], twice.c[step.i], plan, step.strategy);
    if (rowsOf(twice.c[step.i]) !== rowsOf(w)) return "E9 a second import changes nothing";
    if (before.c[step.i].rows.some((r) => w.rows.some((x) => x.id === r.id && x.t < r.t))) return "E11 the later state wins on both computers";
    if (shape === IN_PLACE && w.fixes.some((f) => !w.notes.some((n) => n.from === f.from && n.to === f.to))) return "E10 the history of a correction travels";
    if (shape === IN_PLACE && now.join() !== (w.truth?.on ? w.truth.text : "")) return "E11 the later state wins on both computers";
  }
  return undefined;
}
export function explore(shape, plan, depth, stopAtFirst = false) {
  let level = [{ s: start(), path: [] }];
  const seen = new Set([canon(level[0].s)]);
  const failures = new Map();
  let edges = 0, apart = 0, apartExample;
  for (let d = 0; d < depth; d += 1) {
    const next = [];
    for (const { s, path } of level) for (const step of steps(shape, plan, s)) {
      edges += 1;
      const way = [...path, step.name];
      const bad = check(shape, plan, s, step);
      if (bad) { if (!failures.has(bad)) failures.set(bad, way); if (stopAtFirst) return { states: seen.size, edges, failures }; }
      const key = canon(step.after);
      if (seen.has(key)) continue;
      seen.add(key);
      next.push({ s: step.after, path: way });
      // Same first record on both, all imports done, and still a different live text.
      const x = clone(step.after);
      if (x.c[0].rows[0] && x.c[0].rows[0].id === x.c[1].rows[0]?.id) {
        for (const [f, t] of [[0, 1], [1, 0], [0, 1]]) shape.carry(x.c[f], x.c[t], plan, "newer-wins");
        if (live(x.c[0]).join() !== live(x.c[1]).join()) { apart += 1; apartExample ??= way; }
      }
    }
    level = next;
  }
  return { states: seen.size, edges, failures, apart, apartExample };
}
export const WRONG_IN_PLACE = {
  "a voided match answers attached (today)": { voidedAnswer: "duplicate" },
  "a plain resend revives the voided text": { revive: (row, s) => Object.assign(row, { void: 0, t: s.t }) },
  "a live record can be corrected": { overLive: true },
  "a correction does not name the void it answers": { anyVoid: true },
  "a correction leaves no history": { noNote: true },
  "the history holds the new text only": { newTextOnly: true },
  "a correction does not move the change time": { sameTime: true },
  "a correction sent again is a conflict": { resendAnswer: "conflict" },
  "an import takes the older copy": { anyAge: true },
  "the history stays on this computer": { notesStay: true },
};
export const WRONG_NEW_ROW = {
  "a plain attach ignores the voided row": { attachAnyway: true },
  "a second live row is allowed": { secondLive: true },
  "a voided correction is forgotten": { forgetsVoided: true },
  "an import adds a second live row": { importCrowds: true },
  "a correction does not name the void it answers": { anyVoid: true },
  "an import takes rows in id order": { idOrder: true },
  "an import takes the older copy": { anyAge: true },
  "a correction sent again is a conflict": { resendAnswer: "conflict" },
};
