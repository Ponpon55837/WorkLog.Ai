// B. Computers that hold one Session S and two Knowledge rows citing it: `made` was recorded in S (session_id), `trust`
// was last confirmed by S (the pair last_confirmed_session_id, last_confirmed_at). They edit, delete S for good, write
// files and import any file, their own old one included.
//
// The truth is the history: each row carries the set of content writes it contains. Of two copies, one contains the
// other, or neither does; nothing in a set says anything about versions, NULL or the rule under test. Emptying a
// citation is no content write, so it is in no set. What a row should hold follows from its set and from whether its
// computer still has S.

const { structuredClone } = globalThis;
const NONE = [0, ""];
const S = "S";
const sameVersion = (x, y) => x[0] === y[0] && x[1] === y[1];
const contains = (whole, part) => part.every((event) => whole.includes(event));

/** What the last write of `field` in the history put there. An event reads "<computer><n> <field>=<value>". */
function written(history, field) {
  const last = history.findLast((event) => event.includes(` ${field}=`));
  return last === undefined ? undefined : last.slice(last.indexOf("=") + 1);
}
function shouldHold(name, history, live) {
  if (name === "made") return { text: written(history, "text") ?? "", cites: live ? S : null };
  const trust = written(history, "trust") ?? "";
  return { text: written(history, "text") ?? "", cites: trust === "" || (trust === S && !live) ? null : trust };
}
/** What a confirmation by hand replaced: the product reads it from the audit row and puts it back at a withdrawal. */
function replaced(history) {
  const index = history.findLastIndex((event) => event.includes(" trust="));
  return written(history.slice(0, index), "trust") ?? "";
}

/** Which of two copies is newer, by the versions alone. */
export const ORDERS = {
  /** The brief: prev is the version before; only a direct successor is recognised. */
  "previous version": {
    next: (row, self) => ({ v: [row.v[0] + 1, self], prev: row.v }),
    verdict(file, local) {
      if (sameVersion(file.v, local.v)) return "same";
      if (sameVersion(file.prev, local.v)) return "apply";
      return sameVersion(local.prev, file.v) ? "keep" : "diverged";
    },
  },
  /** prev moves only when another computer wrote v, so it is the last version of the other one this row contains. */
  "last version of another": {
    next: (row, self) => ({ v: [row.v[0] + 1, self], prev: row.v[1] === self ? row.prev : row.v }),
    verdict(file, local) {
      const reaches = (x, y) => [x.v, x.prev].some(([n, a]) => a === y.v[1] && n >= y.v[0]);
      if (sameVersion(file.v, local.v)) return "same";
      if (reaches(file, local)) return "apply";
      return reaches(local, file) ? "keep" : "diverged";
    },
  },
};

const covers = (whole, part) => Object.entries(part).every(([computer, n]) => (whole[computer] ?? 0) >= n);
/** Every computer's last write this row contains: a version vector, exact for any number of computers. */
ORDERS["version vector"] = {
  next: (row, self) => ({ v: [row.v[0] + 1, self], prev: row.v, all: { ...row.all, [self]: row.v[0] + 1 } }),
  verdict(file, local) {
    if (sameVersion(file.v, local.v)) return "same";
    if (covers(file.all, local.all)) return "apply";
    return covers(local.all, file.all) ? "keep" : "diverged";
  },
};

/** What an import puts into an emptied citation. `file` and `local` are the values, null when empty. */
export const FILLS = {
  /** The brief, the pair taken as one value. */
  "file ?? local": (file, local) => file ?? local,
  /** Only the citation of a Session outlives an empty value: a manual confirmation that is gone was withdrawn. */
  "file ?? local Session": (file, local) => file ?? (local === S ? S : null),
  /** The columns of the pair one by one: a confirmation by hand has no Session, so the local Session joins its time. */
  "file ?? local, each column": (file, local) => file !== null && file !== S && local === S ? `S with the time of ${file}` : (file ?? local),
  "file as it is": (file) => file,
};

const start = (live, names, confirmed) => ({
  session: live ? "live" : "absent",
  rows: live
    ? Object.fromEntries(
        names.map((name) => {
          const cites = name === "made" || confirmed ? S : null;
          return [name, { v: [1, "A"], prev: NONE, all: { A: 1 }, text: "", cites, record: null, history: name === "trust" && confirmed ? ["A0 trust=S"] : [] }];
        }),
      )
    : {},
  writes: 0,
  files: [],
});

/**
 * Every state within `depth` actions, each import judged. `rule`: { order, fill, clearingCounts, fillWhenSame, recorded }, and for
 * the wrong versions `strict` (another value at the same version is a conflict) and `fileWins` (a conflict takes the file).
 * `recorded`: the deletion keeps the citation it emptied (part D's file does), and an export sends `value ?? record`.
 * Returns the number of states and, per kind of fault, how many imports show it and the first (shortest) trace.
 */
export function explore({ rule, depth, computers = ["A", "B"], names = ["made", "trust"], deletes = true, empty = false, confirmed = true }) {
  const order = ORDERS[rule.order];
  const fill = FILLS[rule.fill];
  const faults = new Map();
  const report = (kind, trace, detail) => {
    const seen = faults.get(kind);
    if (seen) seen.count += 1;
    else faults.set(kind, { count: 1, trace: [...trace], detail });
  };

  function write(world, self, name, field, value) {
    const machine = world[self];
    machine.writes += 1;
    const row = machine.rows[name];
    Object.assign(row, order.next(row, self));
    row.history = [...row.history, `${self}${machine.writes} ${field}=${value}`];
    return row;
  }

  /** Imports `file` on `self`. Returns the verdict per row; judges each when `trace` is given. */
  function take(world, self, file, trace) {
    const machine = world[self];
    if (file.session === "live" && machine.session === "absent") machine.session = "live";
    const live = machine.session === "live";
    const verdicts = {};
    for (const [name, sent] of Object.entries(file.rows)) {
      const local = machine.rows[name];
      // The product empties the file's citations of a Session this computer deleted (`applyDeletedSessions`).
      const said = rule.recorded ? (sent.cites ?? sent.record) : sent.cites;
      const cites = said === S && !live ? null : said;
      const record = rule.recorded && said === S && !live ? S : null;
      if (!local) {
        machine.rows[name] = { ...sent, cites, record };
        verdicts[name] = "added";
        continue;
      }
      const before = local.cites;
      let verdict = order.verdict(sent, local);
      if (rule.strict && verdict === "same" && cites !== before) verdict = "diverged";
      if (rule.fileWins && verdict === "diverged") verdict = "apply";
      verdicts[name] = verdict;
      const [ahead, behind] = [contains(sent.history, local.history), contains(local.history, sent.history)];
      if (trace) {
        if (verdict === "apply" && !ahead) report("overwrites a write the file does not contain", trace, name);
        if ((verdict === "keep" || verdict === "same") && !behind) report("drops a write of the file", trace, name);
        if (verdict === "diverged" && (ahead || behind)) report("reports a conflict between a copy and its successor", trace, name);
      }
      if (verdict === "apply") machine.rows[name] = { ...sent, cites: fill(cites, before), record };
      else if (verdict === "same" && rule.fillWhenSame) local.cites = before ?? cites;
      const row = machine.rows[name];
      if (live && row.record) Object.assign(row, { cites: row.cites ?? row.record, record: null });
      if (!trace || verdict === "diverged") continue;
      const should = shouldHold(name, row.history, live);
      if (should.text !== row.text) report("holds another text than its history", trace, name);
      if (should.cites === row.cites) continue;
      if (should.cites === S && before === S) report("empties the citation of a Session this computer has", trace, name);
      else if (should.cites === S) report("leaves a citation empty although the Session is here", trace, name);
      else report("holds another confirmation than its history", trace, `${name}: ${row.cites}, not ${should.cites}`);
    }
    return verdicts;
  }

  function actions(world) {
    const list = [];
    for (const self of computers) {
      const machine = world[self];
      for (const name of Object.keys(machine.rows)) {
        list.push([`${self} edits ${name}`, (w) => { const row = write(w, self, name, "text", w[self].writes + 1 + self); row.text = written(row.history, "text"); }]);
      }
      const { trust } = machine.rows;
      const byHand = trust?.cites?.startsWith("by hand");
      if (trust && !byHand)
        list.push([`${self} confirms trust by hand`, (w) => { const row = write(w, self, "trust", "trust", `by hand ${self}${w[self].writes + 1}`); row.cites = written(row.history, "trust"); }]);
      if (trust && trust.cites !== S && machine.session === "live")
        list.push([`S confirms trust on ${self}`, (w) => { write(w, self, "trust", "trust", S).cites = S; }]);
      if (byHand)
        list.push([`${self} withdraws the confirmation by hand`, (w) => {
          const back = replaced(w[self].rows.trust.history);
          const row = write(w, self, "trust", "trust", back);
          row.cites = back === S && w[self].session === "live" ? S : null;
          row.record = rule.recorded && back === S && row.cites === null ? S : null;
        }]);
      if (deletes && machine.session === "live")
        list.push([`${self} deletes S`, (w) => {
          w[self].session = "deleted";
          for (const row of Object.values(w[self].rows)) {
            if (row.cites !== S) continue;
            row.cites = null;
            if (rule.recorded) row.record = S;
            if (rule.clearingCounts) Object.assign(row, order.next(row, self));
          }
        }]);
      list.push([`${self} writes a file`, (w) => { const { session, rows, files } = w[self]; files.unshift(structuredClone({ session, rows })); files.length = Math.min(files.length, 2); }]);
      for (const from of computers) {
        // Every computer can take the last two files of any computer, its own included.
        world[from].files.forEach((_, age) =>
          list.push([`${self} imports ${from}'s ${age === 0 ? "latest" : "older"} file`, (w, trace) => take(w, self, w[from].files[age], trace)]));
      }
    }
    return list;
  }

  /** Files back and forth until a whole round changes nothing; then no conflict may stand between comparable copies. */
  function settle(world, trace) {
    const w = structuredClone(world);
    for (let round = 1; round <= 6; round += 1) {
      const before = JSON.stringify(computers.map((self) => [w[self].session, w[self].rows]));
      for (const from of computers)
        for (const self of computers)
          if (self !== from) take(w, self, structuredClone({ session: w[from].session, rows: w[from].rows }));
      if (JSON.stringify(computers.map((self) => [w[self].session, w[self].rows])) !== before) continue;
      const [first, second] = computers.map((self) => w[self].rows);
      for (const name of Object.keys(first)) {
        if (!second[name]) continue;
        const [x, y] = [first[name], second[name]];
        const comparable = contains(x.history, y.history) || contains(y.history, x.history);
        if (comparable && x.text !== y.text) report("never settles: a conflict on every later import", trace, name);
      }
      return round;
    }
    report("goes on changing after 6 rounds", trace, "");
    return Infinity;
  }

  const first = Object.fromEntries(computers.map((self, index) => [self, start(index === 0 || !empty, names, confirmed)]));
  const seen = new Set([JSON.stringify(first)]);
  let layer = [{ world: first, trace: [] }];
  let imports = 0;
  let rounds = 0;
  for (let step = 0; step <= depth && layer.length > 0; step += 1) {
    const next = [];
    for (const { world, trace } of layer) {
      rounds = Math.max(rounds, settle(world, trace));
      if (step === depth) continue;
      for (const [name, run] of actions(world)) {
        const w = structuredClone(world);
        const path = [...trace, name];
        if (name.includes("imports")) imports += 1;
        run(w, path);
        const key = JSON.stringify(w);
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ world: w, trace: path });
      }
    }
    layer = next;
  }
  return { states: seen.size, imports, rounds, faults };
}
