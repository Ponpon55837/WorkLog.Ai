// The five request tables under design sections 1 to 4, written from the design text and not from the product. A computer
// is its rows; a file is a copy of them. Times are whole tens, so "one millisecond before" is minus one.
import { clone } from "./engine.mjs";

const TABLES = {
  backfill: { open: ["pending", "processing"], consolidated: "failed" },
  candidate: { open: ["pending", "processing", "failed"], consolidated: "cancelled", results: true, counts: true },
  report: { open: ["pending", "processing"], results: true, manyOpen: true },
  review: { open: ["pending", "processing", "failed"], items: true, derivesItems: true },
  cleanup: { open: ["pending"], items: true, noClaim: true },
};
const sorted = (record) => Object.fromEntries(Object.entries(record).sort());
const LEVEL = { cancelled: 1, failed: 1, completed: 2 };

export function requestsModel(table, { machines = 2, ids = ["x", "y"], strategies = ["newer-wins", "merge"] } = {}) {
  const kind = TABLES[table];
  const isOpen = (row) => kind.open.includes(row.st);
  const undecided = (row) => row.items?.some((item) => item === 0) ?? false;
  const row = (id, asked, more = {}) => ({
    id, key: id, st: "pending", asked, start: 0, done: 0, results: {}, count: 0, ...(kind.items && { items: [0, 0] }), ...more,
  });

  return (flags) => {
    const level = (entry) => (isOpen(entry) ? 0 : flags.noLevels ? 1 : LEVEL[entry.st]);
    const rank = (entry) => (entry.st === "completed" ? entry.done : Math.max(entry.asked, entry.start, entry.done));
    // Five candidates a time, as a submission holds, so that the counts compare as text the way stored ones do.
    const text = (entry) => JSON.stringify([entry.st, entry.asked, entry.start, entry.done, flags.countInKey ? String(entry.count * 5) : ""]);
    const wins = (theirs, ours) => {
      const [a, b] = [theirs, ours].map((entry) => [level(entry), rank(entry), text(entry)]);
      for (const i of [0, 1, 2]) if (a[i] !== b[i]) return a[i] > b[i];
      return false;
    };
    /** Section 4: a completion proved by the rows that came of the request. */
    const complete = (entry) => {
      if (entry.st === "completed" || flags.noCompletion) return entry;
      const times = Object.values(entry.results);
      if (kind.derivesItems && entry.st !== "cancelled") {
        const decided = entry.items.filter((item) => item > 0);
        if (decided.length > 0 && !undecided(entry)) times.push(...decided);
      }
      if (times.length === 0) return entry;
      return { ...entry, st: "completed", done: Math.max(...times) - (flags.noMinusOne ? 0 : 1) };
    };
    const recount = (entry) => (kind.counts ? { ...entry, count: Object.keys(entry.results).length } : entry);
    /** What a file says once read: the old statuses rewritten, the completions proved. */
    const read = (rows) =>
      rows.map((entry) => {
        if (entry.st === "awaiting") return { ...entry, st: "completed", done: entry.asked };
        if (entry.old) return { ...entry, old: undefined, st: isOpen(entry) ? "failed" : entry.st };
        return complete(entry);
      });

    /** The rows of `ours` after it imports the file `theirs`; `writes` gets the requests it takes from the file. */
    const imported = (ours, theirs, strategy, writes = []) => {
      const rows = clone(ours);
      for (const entry of read(theirs)) {
        if (isOpen(entry) && !flags.carryOpen) continue;
        const at = rows.findIndex(({ id }) => id === entry.id);
        if (at === -1) {
          if (rows.some(({ key }) => key === entry.key)) continue; // The unique key: a conflict, its results with it.
          rows.push(clone(entry));
          continue;
        }
        const local = rows[at];
        const taken = strategy === "newer-wins" && wins(entry, local) ? { ...local, ...entry } : local;
        if (taken !== local) writes.push(entry.id);
        const results = sorted({ ...local.results, ...entry.results });
        // A child row that is already here is a stored row: only `newer-wins` changes it.
        const items = local.items?.map((item, i) => (strategy === "merge" || item === null || entry.items[i] === null ? item : Math.max(item, entry.items[i])));
        const merged = { ...taken, results, ...(items && { items }) };
        const settled = local.st === "completed" && flags.keepCount ? merged : recount(merged);
        rows[at] = complete(settled);
      }
      return rows.sort((a, b) => (a.id < b.id ? -1 : 1));
    };

    const upgraded = (rows) => {
      const all = rows.map((entry) => recount(complete(entry)));
      if (kind.manyOpen || flags.noConsolidation || !kind.consolidated) return all;
      const [, ...rest] = all.filter(isOpen).sort((a, b) => b.asked - a.asked || (a.id < b.id ? 1 : -1));
      return all.map((entry) => (rest.some(({ id }) => id === entry.id) ? { ...entry, st: kind.consolidated, done: 0 } : entry));
    };

    const now = (state) =>
      10 + 10 * Math.ceil(Math.max(0, ...[...state.at.map(({ rows }) => rows), ...state.files].flatMap((rows) => (rows ?? []).flatMap(timesOf))) / 10);

    const next = (state) => {
      const out = [];
      const at = now(state);
      const step = (name, change) => {
        const after = clone(state);
        if (change(after) !== false) out.push([name, after]);
      };
      state.at.forEach((machine, m) => {
        const on = (name, change) => step(`${"ABC"[m]} ${name}`, (after) => change(after.at[m], after));
        if (!machine.up) return on("升級", (self) => void ((self.rows = upgraded(self.rows)), (self.up = true)));
        const free = ids.find((id) => ![...state.at.map(({ rows }) => rows), ...state.files].some((rows) => rows?.some((entry) => entry.id === id)));
        if (free && (kind.manyOpen || !machine.rows.some(isOpen))) on(`建立 ${free}`, (self) => void self.rows.push(row(free, at)));
        machine.rows.forEach((entry, i) => {
          const set = (name, more) => on(`${name} ${entry.id}`, (self) => void Object.assign(self.rows[i], clone(more)));
          if (isOpen(entry)) {
            if (!kind.noClaim && entry.st !== "processing") set(entry.st === "failed" ? "重開" : "認領", { st: "processing", start: at });
            if (entry.st === "processing") set("逾時", { st: "failed" });
            set("取消", { st: "cancelled", done: at });
            if (kind.items) {
              const open = entry.items.indexOf(0);
              if (open !== -1) {
                const items = entry.items.with(open, at);
                set("裁決一項", { items, ...(items.includes(0) ? {} : { st: "completed", done: at }) });
                const left = entry.items.with(open, null);
                const finished = flags.finishOnDelete && !left.includes(0) && left.some((item) => item > 0);
                set("刪除一項的 Session", { items: left, ...(finished && { st: "completed", done: at }) });
              }
            } else {
              const results = kind.results ? sorted({ ...entry.results, ["ABC"[m]]: at }) : entry.results;
              set("完成", { st: "completed", done: at, results, count: kind.counts ? Object.keys(results).length : 0 });
            }
          } else if (table === "report" && entry.st !== "completed" && !entry.key.startsWith("retry:")) {
            const key = `retry:${entry.id}`;
            if (machine.rows.some((other) => other.key === key)) return;
            on(`重試 ${entry.id}`, (self) => {
              Object.assign(self.rows[i], { st: "cancelled", done: at });
              self.rows.push(row(flags.retryIdFromRequest ? key : `${key}@${"ABC"[m]}`, at, { key }));
            });
          }
        });
        on("匯出存檔", (self, after) => (JSON.stringify(state.files[m]) === JSON.stringify(self.rows) ? false : void (after.files[m] = clone(self.rows))));
        for (const strategy of strategies) {
          state.at.forEach((other, o) => {
            if (o === m || !other.up) return;
            on(`匯入 ${"ABC"[o]} 的新檔（${strategy}）`, (self) => void (self.rows = imported(self.rows, other.rows, strategy)));
          });
          state.files.forEach((file, f) => {
            if (file) on(`匯入 ${"ABC"[f]} 的舊檔（${strategy}）`, (self) => void (self.rows = imported(self.rows, file, strategy)));
          });
        }
      });
      return out;
    };

    const check = (state, before) => {
      const bad = [];
      state.at.forEach(({ rows, up }, m) => {
        const was = before.at[m].rows;
        if (was.some((entry) => entry.st === "completed" && rows.find(({ id }) => id === entry.id)?.st !== "completed")) bad.push("完成的變回未完成");
        if (!up) return;
        if (!kind.manyOpen && rows.filter(isOpen).length > 1) bad.push("一個範圍兩筆進行中");
        if (rows.some((entry) => entry.st !== "completed" && Object.keys(entry.results).length > 0)) bad.push("有產出卻停在未完成");
        if (rows.some((entry) => isOpen(entry) && kind.items && !undecided(entry) && entry.items.some((item) => item > 0))) bad.push("每項都有結論或已刪除，卻停在進行中");
        if (kind.counts && rows.some((entry) => entry.count !== Object.keys(entry.results).length)) bad.push("筆數與候選列不同");
        for (const file of [...state.files, ...state.at.filter((other) => other.up).map((other) => other.rows)]) {
          if (!file) continue;
          for (const strategy of strategies) {
            const once = imported(rows, file, strategy);
            const writes = [];
            const twice = imported(once, file, strategy, writes);
            if (writes.length > 0 || JSON.stringify(twice) !== JSON.stringify(once)) bad.push("同檔第二次匯入仍寫入");
          }
        }
      });
      let sides = state.at.map(({ rows, up }) => (up ? rows : upgraded(rows)));
      for (let round = 0; round < machines + 1; round += 1) {
        for (let from = 0; from < machines; from += 1) sides = sides.map((rows, to) => (to === from ? rows : imported(rows, sides[from], "newer-wins")));
      }
      const terminal = (rows) => JSON.stringify(rows.filter((entry) => !isOpen(entry)).map((entry) => [entry.id, entry.st, entry.asked, entry.start, entry.done, entry.results, entry.count]));
      if (sides.some((rows) => terminal(rows) !== terminal(sides[0]))) bad.push("雙向匯入後終止列不同");
      return bad;
    };

    return { roots: roots(), next, check, key: canonical };
  };

  function timesOf(entry) {
    return [entry.asked, entry.start, entry.done, ...Object.values(entry.results), ...(entry.items ?? []).map((item) => item ?? 0)];
  }

  /** The state with only the order of its times: a later run of the same calls is the same state. */
  function canonical(state) {
    const all = [...state.at.map(({ rows }) => rows), ...state.files].flatMap((rows) => (rows ?? []).flatMap(timesOf));
    const tens = [...new Set(all.map((time) => Math.ceil(time / 10)))].sort((a, b) => a - b);
    const short = (time) => (time ? tens.indexOf(Math.ceil(time / 10)) * 10 - (time % 10 === 0 ? 0 : 1) : time);
    const rows = (list) =>
      list?.map((entry) => [
        entry.id, entry.key, entry.st, entry.old, entry.count, short(entry.asked), short(entry.start), short(entry.done),
        Object.entries(entry.results).sort().map(([name, time]) => [name, short(time)]), entry.items?.map(short),
      ]);
    return JSON.stringify([state.at.map((machine) => [machine.up, rows(machine.rows)]), state.files.map((file) => rows(file))]);
  }

  /** An empty pair, pairs an older version left (one request open on both, two open in one scope), and old files. */
  function roots() {
    const side = (rows, up = true) => ({ up, rows: rows.sort((a, b) => (a.id < b.id ? -1 : 1)) });
    const state = (sides, files = []) => ({
      at: Array.from({ length: machines }, (_, m) => sides[m] ?? side([])),
      files: Array.from({ length: machines }, (_, m) => files[m] ?? null),
    });
    const [x, y] = ids;
    const list = [
      ["空的", state([])],
      ["舊版兩台都有 x 進行中", state([side([row(x, 10)]), side([row(x, 10)])])],
      ["舊版兩台都有 x，未升級", state([side([row(x, 10)], false), side([row(x, 10)], false)])],
    ];
    if (kind.consolidated && y)
      list.push(
        ["舊版各有 x、y 進行中，未升級", state([side([row(x, 10), row(y, 20)], false), side([row(x, 10), row(y, 20)], false)])],
        ["舊版留下 x、y，另一台只有 x", state([side([row(x, 10), row(y, 20)], false), side([row(x, 10)], false)])],
      );
    if (kind.results) list.push(["舊版匯入留下有產出的 x", state([side([row(x, 10, { results: { B: 20 } })], false), side([])])]);
    if (table === "cleanup") list.push(["舊檔有 awaiting_review 的 x", state([side([row(x, 10, { st: "completed", done: 10 })])], [null, [row(x, 10, { st: "awaiting" })]])]);
    if (table === "report") list.push(["舊檔有沒有日曆的 x", state([side([row(x, 10, { st: "failed" })])], [null, [row(x, 10, { old: true })]])]);
    return list;
  }
}
