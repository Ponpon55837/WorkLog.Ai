// 幾台電腦：每個操作都走產品，每個檔案都走產品的匯出與匯入。真值（truth.mjs）在旁邊跟著走。
/* global structuredClone */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { columnsOf, FIELDS, REFS, VERSIONED } from "./fields.mjs";
import { mismatches } from "./held.mjs";
import { scratch, TODAY, whole, WorkIntelligenceStore } from "./lab.mjs";
import { install, listedOf, setAuthor, startImport, takeBack, vectorsOf } from "./rules.mjs";
import {
  afterEdit,
  alike,
  blockedByTruth,
  confirmation,
  differing,
  History,
  idOf,
  idsOf,
  mergeReport,
  read,
  reportsOf,
  shows,
} from "./truth.mjs";

const RealDate = Date;
export const clock = { now: RealDate.UTC(2030, 0, 1), skew: 0 };
/** 只在被讀時前進的時鐘；可以讓一台慢或快。 */
globalThis.Date = class extends RealDate {
  constructor(...given) {
    super(...(given.length > 0 ? given : [(clock.now += 1) + clock.skew]));
  }
  static now() {
    return (clock.now += 1) + clock.skew;
  }
};
export const realNow = () => RealDate.now();
export function random(seed) {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}
const OPEN = "PRAGMA synchronous = OFF; PRAGMA wal_autocheckpoint = 0";
const template = () => {
  const made = join(
    scratch,
    `empty-${[...whole.asRuled, ...whole.off, ...whole.wrong].join("-").replaceAll(/[^a-z0-9-]/gi, "_")}.sqlite`,
  );
  if (!existsSync(made)) {
    const store = new WorkIntelligenceStore(made);
    if (!TODAY) install(store.db);
    store.close();
  }
  return made;
};
const copyTruth = ({ rows, reports, gone }) => ({
  rows: new Map(rows),
  reports: new Map(reports),
  gone: new Map(gone),
});
/** 每一列的內容，不含搜尋索引與紀錄匯入本身的表。 */
const SHADOW =
  /^(sqlite_|.*(_fts|_trigram).*|.*search.*|import_|backup_|database_|record_|projection|agent_read|project_data_import|related_work|path_stats)/;
export function digest(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all()
    .map(({ name }) => name)
    .filter((name) => !SHADOW.test(name));
  return tables
    .map(
      (name) =>
        `${name}${JSON.stringify(
          db
            .prepare(`SELECT * FROM "${name}"`)
            .all()
            .map((row) => JSON.stringify(row))
            .sort(),
        )}`,
    )
    .join("\n");
}

export class World {
  constructor(name, count, { skew = 0, ownProjects = false } = {}) {
    Object.assign(this, {
      count,
      ownProjects,
      history: new History(),
      faults: new Map(),
      log: [],
      tally: { listed: 0, imports: 0, edits: 0 },
    });
    this.folder = join(scratch, name);
    this.roots = { P: join(this.folder, "p"), Q: join(this.folder, "q") };
    for (const root of Object.values(this.roots)) mkdirSync(root, { recursive: true });
    this.machines = Array.from({ length: count }, (_, i) => {
      const file = join(this.folder, `${"ABC"[i]}.sqlite`);
      copyFileSync(template(), file);
      const m = {
        name: "ABC"[i],
        file,
        skew: i === 1 ? skew : 0,
        truth: { rows: new Map(), reports: new Map(), gone: new Map() },
        listed: new Map(),
        backups: [],
      };
      this.open(m);
      if (!TODAY) setAuthor(m.store.db);
      return m;
    });
    for (const m of ownProjects ? this.machines : this.machines.slice(0, 1))
      for (const [label, root] of Object.entries(this.roots)) {
        clock.skew = m.skew;
        const { id } = m.store.addProject(`Fictional ${label}`, root);
        m.store.updateProject(id, { status: "tracked" });
      }
  }
  open(m) {
    m.store = new WorkIntelligenceStore(m.file);
    m.store.db.exec(OPEN);
  }
  project(m, label) {
    return m.store.db
      .prepare("SELECT id, name, root_path AS root FROM projects WHERE root_path LIKE ?")
      .get(`%/${label.toLowerCase()}`);
  }
  fault(kind, detail) {
    if (!this.faults.has(kind)) this.faults.set(kind, []);
    this.faults.get(kind).push(`[${this.log.length}] ${detail}`);
  }
  begin(m) {
    clock.now += 1000;
    clock.skew = m.skew;
  }
  edit(m, run, { deletes } = {}) {
    const { db } = m.store;
    const before = read(db);
    const had = deletes ? idsOf(db) : undefined;
    this.begin(m);
    this.tally.edits += 1;
    const result = run(m.store, m);
    const after = read(db);
    afterEdit(this.history, m.truth, before, after, deletes);
    if (deletes) {
      const now = idsOf(db);
      for (const key of had) if (!now.has(key)) m.truth.gone.set(key, deletes);
    }
    // 本機的回報就是歷史本身；看過什麼由人那一刻看到的反駁決定。
    const stored = TODAY ? new Map() : reportsOf(db);
    for (const [id, r] of stored) {
      const mine = m.truth.reports.get(id);
      if (!mine) {
        const seen =
          r.kind === "manual_confirm"
            ? [...stored.values()]
                .filter(
                  (x) =>
                    x.knowledge === r.knowledge &&
                    x.kind === "contradicted" &&
                    !x.withdrawn &&
                    after.get(`sessions ${x.session}`)?.voided_at === false,
                )
                .map((x) => x.session)
                .sort()
            : null;
        m.truth.reports.set(id, { ...r, seen: seen && [...new Set(seen)] });
      } else if (r.withdrawn && !mine.withdrawn) m.truth.reports.set(id, { ...mine, withdrawn: r.withdrawn });
    }
    for (const id of [...m.truth.reports.keys()]) if (!TODAY && !stored.has(id)) m.truth.reports.delete(id);
    this.audit(m, `edit on ${m.name}`);
    return result;
  }
  export(m, { legacy = false } = {}) {
    clock.skew = m.skew;
    const { db } = m.store;
    const bundle = m.store.exportProjectData({ type: "all" });
    const file = {
      from: m.name,
      bundle,
      vectors: TODAY ? new Map() : vectorsOf(db),
      truth: copyTruth(m.truth),
      legacy,
    };
    if (!legacy) return file;
    // 1.7 的檔案：沒有版本、沒有看過的反駁、沒有請求列；狀態是顯示的，引用是欄位裡的。
    bundle.schemaVersion = 77;
    delete bundle.tables.knowledge_page_update_requests;
    for (const row of bundle.tables.knowledge_feedback) delete row.seen_json;
    for (const row of bundle.tables.knowledge)
      row.status = db.prepare("SELECT status FROM knowledge WHERE id = ?").get(row.id).status;
    for (const { table, column } of REFS)
      for (const row of bundle.tables[table])
        row[column] = db.prepare(`SELECT ${column} AS v FROM ${table} WHERE id = ?`).get(row.id).v;
    file.vectors = new Map();
    for (const [key, cells] of read(db)) {
      if (key.startsWith("knowledge "))
        cells.status = db.prepare("SELECT status FROM knowledge WHERE id = ?").get(idOf(key)).status;
      // 舊檔說不出一列是從哪一份改來的：對收到的人來說，它是一個來歷不明的節點。
      const heads = this.history.node([]);
      this.history.unknown.add([...heads][0]);
      file.truth.rows.set(key, { heads, cells });
    }
    for (const [id, r] of file.truth.reports) file.truth.reports.set(id, { ...r, seen: null });
    return file;
  }
  write(m, file, { strategy = "newer-wins", choices = new Map() } = {}) {
    const bundle = structuredClone(file.bundle);
    if (!TODAY) startImport(m.store.db, { ...file, bundle }, { strategy, choices, keep: true });
    const result = m.store.importProjectData({ bundle, strategy });
    if (result.outcome !== "project_data_imported") throw new Error(JSON.stringify(result).slice(0, 300));
    this.last = result;
    if (!TODAY) return listedOf(whole.import);
    return new Map(
      (result.conflictDetails ?? result.conflicts?.details ?? []).map(({ table, id }) => [`${table} ${id}`, "unknown"]),
    );
  }
  import(m, file, { strategy, choices = new Map(), again = false } = {}) {
    const { db } = m.store;
    const { truth } = m;
    const where = `${file.from}${file.legacy ? "(1.7)" : ""}->${m.name}`;
    const barred = blockedByTruth(db, truth.gone, file.bundle.tables);
    this.begin(m);
    this.tally.imports += 1;
    const owner = new Map(
      ["session_decisions session_id", "outstanding_items source_session_id"]
        .map((each) => each.split(" "))
        .flatMap(([table, column]) =>
          db
            .prepare(`SELECT id, ${column} AS session FROM ${table}`)
            .all()
            .map(({ id, session }) => [`${table} ${id}`, `sessions ${session}`]),
        ),
    );
    const listed = this.write(m, file, { strategy, choices });
    m.listed = listed;
    this.tally.listed += listed.size;
    const present = idsOf(db);
    const after = read(db);
    for (const key of present)
      if (truth.gone.has(key))
        this.fault(
          "came back",
          `${where} ${key} (${truth.gone.get(key)}) ${JSON.stringify(file.bundle.tables[key.split(" ")[0]].find((each) => each.id === idOf(key)))}`,
        );
    const took = (sessionKey) => {
      const [mine, sent] = [truth.rows.get(sessionKey), file.truth.rows.get(sessionKey)];
      return mine && sent && !alike(sessionKey, mine.cells, sent.cells);
    };
    const parentOf = (key) => {
      const row = [...(file.bundle.tables[key.split(" ")[0]] ?? [])].find((each) => each.id === idOf(key));
      return `sessions ${row?.session_id ?? row?.source_session_id}`;
    };
    const inList = (key) => key.startsWith("session_decisions ") || key.startsWith("outstanding_items ");
    const next = new Map();
    for (const [key, sent] of file.truth.rows) {
      if (barred.has(key)) continue;
      const mine = truth.rows.get(key);
      const now = after.get(key);
      const take = () =>
        next.set(key, { heads: sent.heads, cells: mine ? filled(sent.cells, mine.cells) : sent.cells });
      if (!mine) {
        if (!now) {
          // 一個 Session 有哪些決策與項目，跟著 Session 走；保留本機的 Session 就沒有這一筆。
          if (!inList(key) || !truth.rows.has(parentOf(key))) this.fault("not added", `${where} ${key}`);
        } else {
          if (!shows(key, now, sent.cells, present))
            this.fault("added with other content", `${where} ${key} ${differing(key, now, sent.cells)}`);
          take();
        }
        continue;
      }
      if (!now) {
        if (!inList(key) || !took(parentOf(key))) this.fault("lost here", `${where} ${key} is gone`);
        next.set(key, undefined);
        continue;
      }
      const both = new Set([...mine.heads, ...sent.heads]);
      const [up, down] = [this.history.includes(sent.heads, mine.heads), this.history.includes(mine.heads, sent.heads)];
      if (choices.has(key)) {
        const cells = choices.get(key) === "file" ? filled(sent.cells, mine.cells) : filled(mine.cells, sent.cells);
        if (!shows(key, now, cells, present))
          this.fault("the choice was not written", `${where} ${key} ${differing(key, now, cells)}`);
        next.set(key, { heads: this.history.node(both), cells });
        continue;
      }
      const verdict = listed.get(key);
      if (alike(key, mine.cells, sent.cells)) {
        // 舊檔裡一樣的內容沒有多告訴這台什麼。
        next.set(key, { heads: this.history.union(mine.heads, sent.heads), cells: filled(mine.cells, sent.cells) });
        if (verdict) this.fault("asked although the same", `${where} ${key} ${verdict}`);
        if (!shows(key, now, filled(mine.cells, sent.cells), present))
          this.fault("changed", `${where} ${key} ${differing(key, now, mine.cells)}`);
        continue;
      }
      if (verdict) {
        if (verdict === "diverged" && (up || down))
          this.fault(
            "needless question",
            `${where} ${key} ${differing(key, mine.cells, sent.cells)} ${JSON.stringify([whole.import.local.get(key).vv, whole.import.theirs.get(key).vv])} ${up ? "file" : "local"} is newer`,
          );
        if (verdict === "equal")
          this.fault("equal vectors, other content", `${where} ${key} ${differing(key, mine.cells, sent.cells)}`);
        if (!shows(key, now, filled(mine.cells, sent.cells), present))
          this.fault("listed, yet changed", `${where} ${key} ${differing(key, now, mine.cells)}`);
        next.set(key, { ...mine, cells: filled(mine.cells, sent.cells) });
      } else if (shows(key, now, sent.cells, present) && !shows(key, now, mine.cells, present)) {
        if (!up) this.fault("lost here", `${where} ${key} ${differing(key, mine.cells, sent.cells)}`);
        take();
      } else if (shows(key, now, filled(mine.cells, sent.cells), present)) {
        // 差別只在一個這台沒有對象的引用時，資料庫看不出取了哪一份；用樹決定。
        if (shows(key, now, sent.cells, present) && up) take();
        else if (up) this.fault("not taken", `${where} ${key} ${differing(key, mine.cells, sent.cells)}`);
        else if (!down)
          this.fault("a conflict nobody sees", `${where} ${key} ${differing(key, mine.cells, sent.cells)}`);
      } else {
        this.fault("changed", `${where} ${key} ${differing(key, now, mine.cells)}`);
        next.set(key, { ...mine, cells: { ...now } });
      }
    }
    for (const [key, row] of next) row ? truth.rows.set(key, row) : truth.rows.delete(key);
    // 換成檔案那一份的 Session：它有哪些決策與項目跟著換。
    const replaced = new Set(
      [...next].filter(([key, row]) => key.startsWith("sessions ") && row && !barred.has(key)).map(([key]) => key),
    );
    for (const [key, mine] of [...truth.rows]) {
      if (next.has(key)) continue;
      const now = after.get(key);
      if (!now) {
        // 同一句話有兩列、清單只有一格時，產品依 ID 留一列；沒有人審過的那一列換 ID，文字沒有少。
        const sameWords =
          key.startsWith("session_decisions ") &&
          !mine.cells.reviewed_by &&
          [...after].some(
            ([other, row]) =>
              other.startsWith("session_decisions ") &&
              row.session_id === mine.cells.session_id &&
              row.text === mine.cells.text &&
              !row.retired_at,
          );
        if (!sameWords && (!inList(key) || !replaced.has(owner.get(key))))
          this.fault("lost here", `${where} ${key} is gone, not in the file`);
        truth.rows.delete(key);
      } else if (!shows(key, now, mine.cells, present) && !file.truth.rows.has(key)) {
        this.fault("changed without being in the file", `${where} ${key} ${differing(key, now, mine.cells)}`);
        truth.rows.set(key, { ...mine, cells: { ...now } });
      }
    }
    if (!TODAY)
      for (const [id, r] of file.truth.reports)
        if (!barred.has(`knowledge_feedback ${id}`)) truth.reports.set(id, mergeReport(truth.reports.get(id), r));
    this.audit(m, `import ${where}`);
    if (again) {
      const was = digest(db);
      this.begin(m);
      this.write(m, file, { strategy });
      if (digest(db) !== was) this.fault("importing again wrote", where);
    }
    return listed;
  }
  /** 每次寫入後都要成立的：回報、推導三欄、旗標、該放回的引用。 */
  audit(m, when) {
    if (TODAY) return;
    const { db } = m.store;
    const stored = reportsOf(db);
    for (const [id, r] of m.truth.reports) {
      const now = stored.get(id);
      if (!now) this.fault("a report is missing", `${when} ${id}`);
      else if (JSON.stringify(now) !== JSON.stringify(r))
        this.fault("a report differs", `${when} ${JSON.stringify(now)} / ${JSON.stringify(r)}`);
    }
    const live = new Set(
      db
        .prepare("SELECT id FROM sessions WHERE voided_at IS NULL")
        .all()
        .map(({ id }) => id),
    );
    const byNote = Map.groupBy(m.truth.reports.values(), (r) => r.knowledge);
    for (const { id, at, review } of db
      .prepare("SELECT id, last_confirmed_at AS at, review_json AS review FROM knowledge")
      .all()) {
      const want = confirmation(byNote.get(id) ?? [], (s) => live.has(s));
      if (want.at !== at || want.open !== (review !== null))
        this.fault("the review state is wrong", `${when} ${id} ${at}/${review} want ${want.at}/${want.open}`);
    }
    for (const row of mismatches(db)) this.fault("the shown status is wrong", `${when} ${row.id}`);
  }
  backup(m) {
    m.store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const file = `${m.file}.${m.backups.length}`;
    copyFileSync(m.file, file);
    m.backups.push({ file, truth: copyTruth(m.truth) });
  }
  restore(m, backup) {
    m.store.close();
    copyFileSync(backup.file, m.file);
    this.open(m);
    m.truth = copyTruth(backup.truth);
    if (!TODAY && !whole.wrong.has("restore keeps the author")) setAuthor(m.store.db);
  }
  takeBack(m, file, projectId) {
    takeBack(m.store.db, file, projectId);
    for (const [key, why] of [...m.truth.gone]) if (why === `project ${projectId}`) m.truth.gone.delete(key);
    return this.import(m, file);
  }
  /** 互匯到整輪都沒有寫入。 */
  settle(limit = 12) {
    const state = () => this.machines.map(({ store }) => digest(store.db)).join();
    const lists = new Map();
    for (let round = 1; round <= limit; round += 1) {
      const before = state();
      for (const from of this.machines)
        for (const to of this.machines)
          if (from !== to) lists.set(from.name + to.name, this.import(to, this.export(from)));
      if (state() === before) return { rounds: round - 1, lists };
    }
    this.fault("never settles", `${limit} rounds`);
    return { rounds: Infinity, lists };
  }
  compare({ lists }) {
    const kept = Object.fromEntries(
      Object.keys(FIELDS).map((t) => [
        t,
        columnsOf(t, "content", "derived", "ref", "parent", "state", "place").filter((c) => !SKIP.has(`${t}.${c}`)),
      ]),
    );
    for (let i = 0; i < this.count; i += 1)
      for (let j = i + 1; j < this.count; j += 1) {
        const [x, y] = [this.machines[i], this.machines[j]];
        const listed = new Set([
          ...(lists.get(x.name + y.name)?.keys() ?? []),
          ...(lists.get(y.name + x.name)?.keys() ?? []),
        ]);
        const [bx, by] = [x, y].map((m) => m.store.exportProjectData({ type: "all" }).tables);
        const [gx, gy] = [blockedByTruth(x.store.db, x.truth.gone, by), blockedByTruth(y.store.db, y.truth.gone, bx)];
        for (const table of Object.keys(FIELDS)) {
          const left = new Map(bx[table].map((row) => [row.id, row]));
          const right = new Map(by[table].map((row) => [row.id, row]));
          for (const id of new Set([...left.keys(), ...right.keys()])) {
            const [l, r] = [left.get(id), right.get(id)];
            const key = `${table} ${id}`;
            const row = l ?? r;
            // 沒做完的請求留在提出它的電腦；兩台各自登記的專案有兩個 ID。
            if (
              isOpen(table, row) ||
              (row.request_id &&
                REQUESTS.some((t) =>
                  [...bx[t], ...by[t]].some((each) => each.id === row.request_id && isOpen(t, each)),
                ))
            )
              continue;
            if (table === "projects" && this.ownProjects) continue;
            if (
              listed.has(key) ||
              (l && r && (gx.has(key) || gy.has(key))) ||
              (["session_decisions", "outstanding_items", "outstanding_item_events"].includes(table) &&
                listed.has(
                  `sessions ${row.session_id ?? row.source_session_id ?? [...bx.outstanding_items, ...by.outstanding_items].find((o) => o.id === row.item_id)?.source_session_id}`,
                ))
            )
              continue;
            if (!l || !r) {
              // 產品既有：一組報告的報告都刪了，那台就不再送出這一組的取代紀錄。
              if (
                table === "report_summary_replacements" &&
                ![bx, by].every((t) =>
                  t.report_summaries.some((each) =>
                    ["project_id", "period", "range_from", "range_to", "calendar_key"].every((c) => each[c] === row[c]),
                  ),
                )
              )
                continue;
              // 產品既有：離開清單的決策在一台是「已退場」、在另一台沒有這一列；報告刪了以後，做完的請求不再帶到別台。
              if (
                row.retired_at ||
                (table === "report_synthesis_requests" &&
                  ![bx, by].every((t) => t.report_summaries.some((each) => each.request_id === id)))
              )
                continue;
              if (!(l ? gy : gx).has(key))
                this.fault(
                  "on one computer only",
                  `${x.name}${y.name} ${key} only on ${l ? x.name : y.name} ${table.startsWith("session") || table.startsWith("know") ? "" : JSON.stringify(row).slice(-420)}`,
                );
              continue;
            }
            // 回報的 Session 在兩台不同（等人裁決，或一台刪掉了），推導的答案就不同。
            const apart =
              table === "knowledge" &&
              [...bx.knowledge_feedback, ...by.knowledge_feedback].some(
                (f) =>
                  f.knowledge_id === id &&
                  (listed.has(`sessions ${f.session_id}`) ||
                    x.truth.gone.has(`sessions ${f.session_id}`) ||
                    y.truth.gone.has(`sessions ${f.session_id}`)),
              );
            const columns = kept[table].filter(
              (c) =>
                !(apart && columnsOf("knowledge", "derived").includes(c)) &&
                JSON.stringify(l[c] ?? null) !== JSON.stringify(r[c] ?? null) &&
                !(isTime(table, c) && !l[c] === !r[c]),
            );
            if (columns.length > 0)
              this.fault(
                "other content after settling",
                `${x.name}${y.name} ${key} ${columns
                  .map((c) => `${c}: ${JSON.stringify(l[c])} / ${JSON.stringify(r[c])}`)
                  .join("; ")
                  .slice(0, 300)}`,
              );
          }
        }
      }
  }
  close() {
    for (const { store } of this.machines) store.close();
  }
}
const REQUESTS = Object.keys(FIELDS).filter((table) => FIELDS[table].merge === "request");
const isOpen = (table, row) =>
  REQUESTS.includes(table) && ["pending", "processing", "awaiting_review"].includes(row.status);
const isTime = (table, column) => column === "retired_at" || columnsOf(table, "state").includes(column);
const SKIP = new Set([
  "knowledge_pages.version",
  "knowledge_pages.sourced_through",
  "knowledge_pages.checked_through_session_id",
  "sessions.redaction_count",
]);
/** 建立時就定的引用，一邊沒有值就用有值的那邊。 */
const filled = (cells, other) => ({
  ...cells,
  ...Object.fromEntries(
    ["session_id", "supersedes_id"]
      .filter((c) => c in cells && cells[c] === null && other[c] !== null)
      .map((c) => [c, other[c]]),
  ),
});
export { VERSIONED };
