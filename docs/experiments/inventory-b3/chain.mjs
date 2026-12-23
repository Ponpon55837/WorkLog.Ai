// Design section 6 on two computers: an old chain c → b → a with every version still active, the upgrade that archives
// what a later version replaces (rank + 1 ms), the edits people make, and the import, whose tail archives again with
// `max(now, rank + 1 ms)` as archiveKnowledge does today. `body` is the time of the last
// thing a person did to the item: an edit, an archive or a restore.
import { clone } from "./engine.mjs";

const REPLACES = { b: "a", c: "b" };
const behind = (rows) => {
  const reached = new Set();
  for (const [id, row] of Object.entries(rows)) if (row.active) for (let at = REPLACES[id]; at; at = REPLACES[at]) reached.add(at);
  return [...reached].filter((id) => rows[id]?.active);
};
const timesOf = (state) => [...state.at.map(({ rows }) => rows), ...state.files].flatMap((rows) => Object.values(rows ?? {}).flatMap(({ rank, body }) => [rank, body]));

export const chainModel = (flags) => {
  const archive = (rows, now) => {
    for (const id of behind(rows)) Object.assign(rows[id], { active: false, rank: Math.max(now ?? 0, rows[id].rank + 1) });
    return rows;
  };
  const wins = (a, b) => a.rank > b.rank || (a.rank === b.rank && JSON.stringify([a.active, a.body]) > JSON.stringify([b.active, b.body]));
  const imported = (ours, file, now) => {
    const rows = clone(ours);
    const written = Object.keys(file).filter((id) => !rows[id] || wins(file[id], rows[id]));
    for (const id of written) rows[id] = clone(file[id]);
    // The tail walks the chains of the rows this import writes; here there is one chain.
    return flags.noTail || written.length === 0 ? rows : archive(rows, flags.tailRank ? undefined : now);
  };
  const next = (state) => {
    const out = [];
    const at = 10 + 10 * Math.ceil(Math.max(...timesOf(state)) / 10);
    state.at.forEach((machine, m) => {
      const step = (name, change) => {
        const after = clone(state);
        change(after.at[m], after);
        out.push([`${"AB"[m]} ${name}`, after]);
      };
      if (!machine.up) step("升級", (self) => void Object.assign(self, { up: true, rows: flags.noUpgrade ? self.rows : archive(self.rows, flags.upgradeNow ? at : undefined) }));
      for (const [id, row] of Object.entries(machine.rows)) {
        step(`改 ${id} 的內文`, (self) => void Object.assign(self.rows[id], { body: at, rank: at }));
        if (row.active) step(`封存 ${id}`, (self) => void Object.assign(self.rows[id], { active: false, body: at, rank: at }));
        else if (behind({ ...machine.rows, [id]: { ...row, active: true } }).includes(id) === false)
          step(`還原 ${id}`, (self) => {
            Object.assign(self.rows[id], { active: true, body: at, rank: at });
            // What a restore archives, the person archived; the upgrade and the tail act for nobody.
            for (const old of behind(self.rows)) self.rows[old].body = at;
            archive(self.rows, at);
          });
      }
      step("匯出存檔", (self, after) => void (after.files[m] = clone(self.rows)));
      step("匯入對方的新檔", (self) => void (self.rows = imported(self.rows, state.at[1 - m].rows, at)));
      state.files.forEach((file, f) => file && step(`匯入 ${"AB"[f]} 的舊檔`, (self) => void (self.rows = imported(self.rows, file, at))));
    });
    return out;
  };
  const check = (state) => {
    const bad = [];
    const at = 10 + 10 * Math.ceil(Math.max(...timesOf(state)) / 10);
    state.at.forEach(({ rows, up }, m) => {
      if (up && behind(rows).length > 0) bad.push("一條鏈兩筆有效");
      for (const file of [...state.files, state.at[1 - m].rows]) {
        if (!file) continue;
        const once = imported(rows, file, at);
        if (JSON.stringify(imported(once, file, at + 10)) !== JSON.stringify(once)) bad.push("同檔第二次匯入仍寫入");
      }
    });
    if (!state.at.every(({ up }) => up)) return bad;
    let [a, b] = state.at.map(({ rows }) => rows);
    const last = Object.fromEntries(Object.keys(a).map((id) => [id, Math.max(a[id].body, b[id].body)]));
    for (let round = 1; round < 4; round += 1) {
      a = imported(a, b, at + round * 20);
      b = imported(b, a, at + round * 20 + 10);
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) bad.push("雙向匯入後取代鏈不同");
    if (Object.keys(a).some((id) => a[id].body < last[id])) bad.push("較晚的編輯被封存蓋掉");
    return bad;
  };
  const key = (state) => {
    const tens = [...new Set(timesOf(state).map((time) => Math.floor(time / 10)))].sort((x, y) => x - y);
    const short = (time) => tens.indexOf(Math.floor(time / 10)) * 10 + (time % 10);
    const rows = (list) => list && Object.values(list).map(({ active, rank, body }) => [active, short(rank), short(body)]);
    return JSON.stringify([state.at.map((machine) => [machine.up, rows(machine.rows)]), state.files.map(rows)]);
  };
  const old = { a: { active: true, rank: 10, body: 10 }, b: { active: true, rank: 20, body: 20 }, c: { active: true, rank: 30, body: 30 } };
  const sides = (...up) => ({ at: up.map((done) => ({ up: done, rows: clone(old) })), files: [null, null] });
  const oneUpgraded = () => {
    const state = sides(true, false);
    archive(state.at[0].rows);
    return state;
  };
  return { roots: [["兩台都未升級，a、b、c 都有效", sides(false, false)], ["只有 A 升級，B 的 a、b、c 都有效", oneUpgraded()]], next, check, key };
};
