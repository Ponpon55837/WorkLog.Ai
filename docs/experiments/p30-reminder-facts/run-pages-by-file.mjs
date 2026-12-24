// D: the Knowledge pages a file is about, found from the file: file -> Sessions that changed it -> pages citing one of
// them or one linked to them. The truth goes the other way, page by page over the raw rows, and never reads the two
// lookup tables. Sizes are the largest project of S, M and L in packages/storage/bench/lib/synthetic-scale.mjs, with the
// pages of the whole tier in it. Usage: node --no-warnings run-pages-by-file.mjs
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { load } from "./world.mjs";

const { pageBasis } = await load("knowledge-page-progress.js");
const started = performance.now();
const problems = [];
const expect = (holds, text) => {
  if (!holds) problems.push(text);
};

const SIZES = {
  S: { sessions: 1_000, pages: 100 },
  M: { sessions: 4_000, pages: 400 },
  L: { sessions: 20_000, pages: 2_000 },
};
const FILES = 20;
const HOT = "docs/hot.md";
const id = (kind, at) => `${kind}-${String(at).padStart(8, "0")}`;

/** Raw rows only: what the product stores today. The same numbers every run. */
function build({ sessions, pages }) {
  let seed = 7;
  const random = (below) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, files_json TEXT NOT NULL,
      confirmed INTEGER NOT NULL, voided_at TEXT) WITHOUT ROWID;
    CREATE TABLE session_links (session_id TEXT NOT NULL, related_session_id TEXT NOT NULL, live INTEGER NOT NULL,
      PRIMARY KEY (session_id, related_session_id)) WITHOUT ROWID;
    CREATE INDEX links_back ON session_links (related_session_id, session_id, live);
    CREATE TABLE pages (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, sections_json TEXT NOT NULL) WITHOUT ROWID;
    BEGIN`);
  const addSession = db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)");
  const addPage = db.prepare("INSERT INTO pages VALUES (?, ?, ?)");
  const addLink = db.prepare("INSERT OR IGNORE INTO session_links VALUES (?, ?, ?)");
  // A twentieth of the Sessions and pages belong to a second project that changes the same paths.
  const projectOf = (at) => (at % 20 === 19 ? "other" : "hive");
  const own = { hive: [], other: [] };
  for (let at = 0; at < sessions; at += 1) {
    const files = new Set(Array.from({ length: FILES - 1 }, () => `src/file-${random(sessions * 2)}.ts`));
    if (at % 3 === 0) files.add(HOT);
    // One in 16 has unknown files, one in 50 is voided, one in 40 confirmed that it changed none.
    const none = at % 40 === 7;
    addSession.run(
      id("session", at),
      projectOf(at),
      none ? "[]" : JSON.stringify([...files]),
      at % 16 === 5 ? 0 : 1,
      at % 50 === 9 ? "2030-01-01T00:00:00.000Z" : null,
    );
    own[projectOf(at)].push(id("session", at));
  }
  for (let at = 0; at < sessions / 10; at += 1) {
    const [left, right] = [own.hive[random(own.hive.length)], own.hive[random(own.hive.length)]];
    if (left !== right) addLink.run(left, right, at % 9 === 4 ? 0 : 1);
  }
  for (let at = 0; at < pages; at += 1) {
    const list = own[projectOf(at)];
    const sections = Array.from({ length: at % 25 === 3 ? 0 : 3 }, () => ({
      sourceSessionIds: Array.from({ length: at % 25 === 4 ? 0 : 2 }, () => list[random(list.length)]),
    }));
    addPage.run(id("page", at), projectOf(at), JSON.stringify(sections));
  }
  db.exec("COMMIT");
  return db;
}

/** The two lookup tables and the pages whose sources cannot rule a file out, all derived from the raw rows. */
const DERIVED = `
  CREATE TABLE session_paths (project_id TEXT NOT NULL, path TEXT NOT NULL, session_id TEXT NOT NULL,
    PRIMARY KEY (project_id, path, session_id)) WITHOUT ROWID;
  CREATE TABLE page_sources (session_id TEXT NOT NULL, page_id TEXT NOT NULL,
    PRIMARY KEY (session_id, page_id)) WITHOUT ROWID;
  CREATE TABLE page_gaps (project_id TEXT NOT NULL, page_id TEXT NOT NULL,
    PRIMARY KEY (project_id, page_id)) WITHOUT ROWID;
  INSERT INTO session_paths SELECT DISTINCT s.project_id, f.value, s.id FROM sessions s, json_each(s.files_json) f
    WHERE s.confirmed = 1 AND s.voided_at IS NULL ORDER BY 1, 2, 3;
  INSERT INTO page_sources SELECT DISTINCT c.value, p.id
    FROM pages p, json_each(p.sections_json) x, json_each(x.value, '$.sourceSessionIds') c ORDER BY 1, 2;
  INSERT INTO page_gaps SELECT p.project_id, p.id FROM pages p WHERE p.sections_json = '[]' OR EXISTS (
    SELECT 1 FROM json_each(p.sections_json) x WHERE NOT EXISTS (
      SELECT 1 FROM json_each(x.value, '$.sourceSessionIds') c JOIN sessions s ON s.id = c.value
      WHERE s.confirmed = 1 AND s.voided_at IS NULL AND s.files_json <> '[]')) OR EXISTS (
    SELECT 1 FROM page_sources c JOIN sessions s ON s.id = c.session_id
    WHERE c.page_id = p.id AND (s.confirmed = 0 OR s.voided_at IS NOT NULL));`;

const LINKED = `
    UNION SELECT l.related_session_id FROM hit CROSS JOIN session_links l ON l.session_id = hit.session_id WHERE l.live = 1
    UNION SELECT l.session_id FROM hit CROSS JOIN session_links l INDEXED BY links_back
      ON l.related_session_id = hit.session_id WHERE l.live = 1`;
const GAPS = `
  UNION ALL SELECT page_id, 0 FROM page_gaps WHERE project_id = :project AND page_id NOT IN (SELECT page_id FROM related)`;
const fileFirst = ({ scope = "project_id = :project AND", linked = LINKED, gaps = GAPS } = {}) => `
  WITH hit AS MATERIALIZED (SELECT session_id FROM session_paths WHERE ${scope} path = :path),
    near AS MATERIALIZED (SELECT session_id FROM hit${linked}),
    related AS MATERIALIZED (SELECT DISTINCT c.page_id FROM near CROSS JOIN page_sources c ON c.session_id = near.session_id)
  SELECT page_id, 1 AS related FROM related${gaps}`;

/** The same answer without the lookup tables: every page of the project, its sources and theirs. */
const PAGE_FIRST = `
  SELECT p.id AS page_id, 1 AS related FROM pages p WHERE p.project_id = :project AND EXISTS (
    SELECT 1 FROM json_each(p.sections_json) x, json_each(x.value, '$.sourceSessionIds') c
    WHERE EXISTS (SELECT 1 FROM (SELECT c.value AS id
        UNION ALL SELECT related_session_id FROM session_links WHERE session_id = c.value AND live = 1
        UNION ALL SELECT session_id FROM session_links WHERE related_session_id = c.value AND live = 1) n
      JOIN sessions s ON s.id = n.id AND s.confirmed = 1 AND s.voided_at IS NULL
      WHERE EXISTS (SELECT 1 FROM json_each(s.files_json) f WHERE f.value = :path)))`;

/** Page by page in plain code: the raw rows, the words of the brief, and no lookup table. */
function truthOf(db) {
  const sessions = new Map(db.prepare("SELECT * FROM sessions").all().map((row) => [row.id, row]));
  const vouched = new Map();
  for (const row of sessions.values())
    vouched.set(row.id, row.confirmed === 1 && row.voided_at === null ? new Set(JSON.parse(row.files_json)) : undefined);
  const beside = new Map();
  const add = (from, to) => beside.set(from, [...(beside.get(from) ?? []), to]);
  for (const link of db.prepare("SELECT * FROM session_links WHERE live = 1").all()) {
    add(link.session_id, link.related_session_id);
    add(link.related_session_id, link.session_id);
  }
  const pages = db.prepare("SELECT * FROM pages").all().map((page) => ({ ...page, sections: JSON.parse(page.sections_json) }));
  const byHand = (project, path) => {
    const answer = [];
    for (const page of pages) {
      if (page.project_id !== project) continue;
      const cited = page.sections.flatMap(({ sourceSessionIds }) => sourceSessionIds);
      const around = [...cited, ...cited.flatMap((one) => beside.get(one) ?? [])];
      const about = around.some((one) => vouched.get(one)?.has(path));
      const blind =
        page.sections.length === 0 ||
        cited.some((one) => vouched.get(one) === undefined) ||
        page.sections.some(({ sourceSessionIds }) => sourceSessionIds.every((one) => !vouched.get(one)?.size));
      if (about || blind) answer.push(`${page.id}:${about ? 1 : 0}`);
    }
    return answer.sort();
  };
  /** The product's own basis of a page, asked for the same file. */
  const byProduct = (project, path) =>
    pages
      .filter((page) => page.project_id === project)
      .flatMap((page) => {
        const { basis, evidence } = pageBasis(
          page.sections,
          (one) => vouched.get(one),
          (one) => beside.get(one) ?? [],
        );
        const about = basis.files.includes(path) || basis.linked.some((one) => vouched.get(one)?.has(path));
        return about || evidence !== "full" ? [`${page.id}:${about ? 1 : 0}`] : [];
      })
      .sort();
  return { byHand, byProduct, pages, vouched };
}

const WRONG = {
  "漏掉以連結相關的頁": fileFirst({ linked: "" }),
  "漏掉依據不足的頁": fileFirst({ gaps: "" }),
  "不分專案": fileFirst({ scope: "" }),
};
/** Wrong ways to fill the lookup table, not to read it. */
const WRONG_ROWS = {
  "未確認的檔案清單也收": "confirmed = 0 AND voided_at IS NULL",
  "作廢的紀錄也收": "confirmed = 1 AND voided_at IS NOT NULL",
};

console.log("| 規模 | 檔案 | 改過它的 Session | 相關頁 | 無法判定的頁 | 檔案先（步） | 其中只找相關頁（步） | 逐頁找相關頁（步） |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- |");
const sizes = [];
const wrongCount = Object.fromEntries([...Object.keys(WRONG), ...Object.keys(WRONG_ROWS)].map((name) => [name, 0]));
let compared = 0;
const steps = {};
for (const [size, spec] of Object.entries(SIZES)) {
  const db = build(spec);
  db.exec(DERIVED);
  const truth = truthOf(db);
  const run = (sql, path, project = "hive") => {
    const statement = db.prepare(sql);
    const bound = sql.includes(":project") ? { project, path } : { path };
    const rows = statement.all(bound);
    return { rows, answer: rows.map((row) => `${row.page_id}:${row.related}`).sort(), steps: statement.stat("vmStep") };
  };
  const changed = db.prepare("SELECT COUNT(*) AS n FROM session_paths WHERE project_id = 'hive' AND path = ?");
  // A file a page is about, one only a linked Session changed, one no Session changed, and the one a third changed.
  const cited = truth.pages.find(({ sections }) => sections.some(({ sourceSessionIds: ids }) => ids.some((one) => truth.vouched.get(one)?.size)));
  const [first] = truth.vouched.get(cited.sections.flatMap(({ sourceSessionIds: ids }) => ids).find((one) => truth.vouched.get(one)?.size));
  const named = { 一般的檔: first, 沒人改過的檔: "src/nobody.ts", 三分之一的紀錄都改過的檔: HOT };
  for (const [name, path] of Object.entries(named)) {
    const quick = run(fileFirst(), path);
    const slow = run(PAGE_FIRST, path);
    const related = quick.rows.filter((row) => row.related === 1).length;
    const only = run(fileFirst({ gaps: "" }), path).steps;
    (steps[name] ??= []).push(only);
    console.log(
      `| ${size} | ${name} | ${changed.get(path).n} | ${related} | ${quick.rows.length - related} | ${quick.steps} | ${only} | ${slow.steps} |`,
    );
    expect(slow.rows.length === related, `兩種查法的相關頁不同：${size}／${name}`);
  }
  const sample = [...Object.values(named), ...Array.from({ length: 200 }, (_, at) => `src/file-${at * 7}.ts`)];
  for (const project of ["hive", "other"]) {
    for (const path of sample) {
      const right = truth.byHand(project, path).join();
      compared += 1;
      expect(run(fileFirst(), path, project).answer.join() === right, `與逐頁的真值不同：${size}／${project}／${path}`);
      expect(truth.byProduct(project, path).join() === right, `產品的依據與逐頁的真值不同：${size}／${project}／${path}`);
      for (const [name, sql] of Object.entries(WRONG))
        if (run(sql, path, project).answer.join() !== right) wrongCount[name] += 1;
    }
  }
  if (size === "S") {
    for (const [name, where] of Object.entries(WRONG_ROWS)) {
      db.exec(`SAVEPOINT wrong; INSERT OR IGNORE INTO session_paths SELECT s.project_id, f.value, s.id
        FROM sessions s, json_each(s.files_json) f WHERE ${where}`);
      for (const path of sample)
        if (run(fileFirst(), path).answer.join() !== truth.byHand("hive", path).join()) wrongCount[name] += 1;
      db.exec("ROLLBACK TO wrong; RELEASE wrong");
    }
  }
  const rows = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  db.exec("CREATE VIRTUAL TABLE temp.space USING dbstat(main, 1)");
  const bytes = (table) => db.prepare("SELECT SUM(pgsize) AS n FROM temp.space WHERE name = ?").get(table).n;
  const add = db.prepare("INSERT INTO session_paths SELECT 'hive', value, 'session-new' FROM json_each(?)");
  add.run(JSON.stringify(Array.from({ length: FILES }, (_, at) => `src/new-${at}.ts`)));
  sizes.push(
    `| ${size} | ${["session_paths", "page_sources", "page_gaps"].map((table) => `${rows(table)} 列、${bytes(table)} 位元組`).join(" | ")} | ${bytes("sessions")} 位元組 | ${add.stat("vmStep")} |`,
  );
  db.close();
}
// The number of Sessions that changed an ordinary file does not grow with the project here, so neither may the search.
expect(Math.max(...steps.一般的檔) < 3 * Math.min(...steps.一般的檔), `一般的檔的步數隨規模成長：${steps.一般的檔}`);
expect(new Set(steps.沒人改過的檔).size === 1, `沒人改過的檔的步數隨規模成長：${steps.沒人改過的檔}`);
console.log("\n| 規模 | session_paths | page_sources | page_gaps | 對照：sessions 表 | 收下一筆 20 個檔的紀錄（步） |\n| --- | --- | --- | --- | --- | --- |");
for (const line of sizes) console.log(line);
console.log(`\n與逐頁的真值、產品的 pageBasis 比對 ${compared} 次`);
console.log("\n| 錯版 | 答案不同的次數 |\n| --- | --- |");
for (const [name, count] of Object.entries(wrongCount)) {
  console.log(`| ${name} | ${count} |`);
  expect(count > 0, `錯版沒有變紅：${name}`);
}
console.log(`\n（時間 ${((performance.now() - started) / 1000).toFixed(1)} 秒，Node ${process.version}；只供參考）`);
for (const problem of problems.slice(0, 20)) console.log(`✗ ${problem}`);
console.log(problems.length === 0 ? "通過" : `失敗：${problems.length} 項`);
process.exitCode = problems.length === 0 ? 0 : 1;
