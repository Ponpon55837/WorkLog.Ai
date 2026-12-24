// C: on a Session write, the pages whose basis files meet its files. Two joins over what is stored, or a reverse table.
// Truth: a brute-force walk of the generated data in JavaScript, never SQL.
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import console from "node:console";
import process from "node:process";
import { withReadProbe } from "../../../packages/storage/dist/query/read-probe.js";
import { check, finish, mutant } from "./lib.mjs";

const TIERS = { S: [5_000, 100], M: [20_000, 400], L: [100_000, 2_000] };
const HOT = "src/shared/hot-file.ts";
const [FILES_PER_SESSION, SOURCES_PER_PAGE] = [20, 20];
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Sessions of one project: `hot` of them changed the hot file; the other files come from 40 areas. */
function world(sessions, pages, hot) {
  const next = random(20261224);
  const pick = (n) => Math.floor(next() * n);
  const data = { sessions: [], pages: [] };
  for (let id = 0; id < sessions; id += 1) {
    const area = pick(40);
    const files = new Set(id % Math.floor(sessions / hot) === 0 && id / Math.floor(sessions / hot) < hot ? [HOT] : []);
    while (files.size < FILES_PER_SESSION)
      files.add(`src/area-${area}/module-${pick(20)}/file-${pick(sessions / 100)}.ts`);
    data.sessions.push({ id, files, voided: pick(50) === 0 });
  }
  for (let id = 0; id < pages; id += 1) {
    const sources = new Set();
    while (sources.size < SOURCES_PER_PAGE) sources.add(pick(sessions));
    data.pages.push({ id, sources });
  }
  return data;
}

function load(data) {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE sessions(id INTEGER PRIMARY KEY, voided_at TEXT);
    CREATE TABLE session_paths(project INTEGER, path TEXT, session INTEGER, PRIMARY KEY(project, path, session)) WITHOUT ROWID;
    CREATE INDEX paths_of_session ON session_paths(session, path);
    CREATE TABLE page_sources(page INTEGER, session INTEGER, PRIMARY KEY(page, session)) WITHOUT ROWID;
    CREATE INDEX pages_of_session ON page_sources(session, page);
    CREATE TABLE page_paths(project INTEGER, path TEXT, page INTEGER, PRIMARY KEY(project, path, page)) WITHOUT ROWID;
    CREATE INDEX paths_of_page ON page_paths(page, path);
    BEGIN`);
  const session = db.prepare("INSERT INTO sessions VALUES (?, ?)");
  const path = db.prepare("INSERT INTO session_paths VALUES (1, ?, ?)");
  const source = db.prepare("INSERT INTO page_sources VALUES (?, ?)");
  for (const { id, files, voided } of data.sessions) {
    session.run(id, voided ? "voided" : null);
    for (const file of files) path.run(file, id);
  }
  for (const { id, sources } of data.pages) for (const each of sources) source.run(id, each);
  db.exec(`INSERT INTO page_paths ${PAGE_FILES("1 = 1")}; COMMIT`);
  return db;
}
/** The basis files of pages: the files of their cited Sessions that are not voided. */
const PAGE_FILES = (which) => `SELECT DISTINCT p.project, p.path, ps.page FROM page_sources ps
  CROSS JOIN sessions s ON s.id = ps.session AND s.voided_at IS NULL
  CROSS JOIN session_paths p INDEXED BY paths_of_session ON p.session = ps.session WHERE ${which}`;

const LIVE = "CROSS JOIN sessions s ON s.id = p.session AND s.voided_at IS NULL";
const twoJoins = (live = LIVE, cap = "") => `SELECT DISTINCT ps.page FROM json_each(?) f
  CROSS JOIN ${cap ? `(SELECT * FROM session_paths WHERE project = 1 ${cap})` : "session_paths"} p
    ON p.project = 1 AND p.path = f.value
  CROSS JOIN page_sources ps INDEXED BY pages_of_session ON ps.session = p.session ${live} ORDER BY 1`;
const SHAPES = {
  "two joins, file first": twoJoins(),
  "two joins, page first": `SELECT DISTINCT ps.page FROM page_sources ps
    CROSS JOIN sessions s ON s.id = ps.session AND s.voided_at IS NULL
    WHERE EXISTS (SELECT 1 FROM json_each(?) f CROSS JOIN session_paths p
      ON p.project = 1 AND p.path = f.value AND p.session = ps.session) ORDER BY 1`,
  "reverse table": `SELECT DISTINCT r.page FROM json_each(?) f
    CROSS JOIN page_paths r ON r.project = 1 AND r.path = f.value ORDER BY 1`,
};
const run = (db, sql, files) =>
  db
    .prepare(sql)
    .all(JSON.stringify([...files]))
    .map((row) => row.page);
const truth = (data, files) =>
  data.pages
    .filter(({ sources }) =>
      [...sources].some((id) => !data.sessions[id].voided && [...files].some((f) => data.sessions[id].files.has(f))),
    )
    .map(({ id }) => id);

const median = (values) => values.sort((a, b) => a - b)[values.length >> 1];
function measure(db, name, sql, files) {
  const { value, totals } = withReadProbe(db, () => run(db, sql, files));
  const ms = median(
    [0, 1, 2, 3, 4].map(() => {
      const start = performance.now();
      run(db, sql, files);
      return performance.now() - start;
    }),
  );
  return { name, pages: value.length, steps: totals.vmSteps, ms: ms.toFixed(2) };
}
/** One page's rows after its sources, or a cited Session's files or validity, changed: written as a difference. */
function refresh(db, page) {
  db.prepare(
    `DELETE FROM page_paths WHERE page = @page AND (project, path, page) NOT IN (${PAGE_FILES("ps.page = @page")})`,
  ).run({ page });
  db.prepare(`INSERT OR IGNORE INTO page_paths ${PAGE_FILES("ps.page = @page")}`).run({ page });
}

const results = [];
// Tiers can be named, so they can run side by side: `node c-pages.mjs S M` and `node c-pages.mjs L`.
const tiers = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(TIERS);
for (const tier of tiers) {
  const [sessions, pages] = TIERS[tier];
  for (const hot of new Set([2_549, Math.floor(sessions * 0.5)])) {
    if (tier === "S" && hot !== 2_549) continue;
    const data = world(sessions, pages, hot);
    const db = load(data);
    const label = `${tier} (${sessions} Sessions, ${pages} pages, hot file ${hot})`;
    const cold = data.sessions.find((s) => !s.files.has(HOT) && !s.voided).files;
    const withHot = new Set([HOT, ...[...cold].slice(1)]);
    const rowsOf = (files) =>
      db
        .prepare("SELECT COUNT(*) AS n FROM json_each(?) f JOIN session_paths p ON p.project = 1 AND p.path = f.value")
        .get(JSON.stringify([...files])).n;
    console.log(label);
    for (const [kind, files] of [
      ["with the hot file", withHot],
      ["without it", cold],
    ]) {
      const want = JSON.stringify(truth(data, files));
      const pagesOf = db
        .prepare("SELECT COUNT(*) AS n FROM json_each(?) f JOIN page_paths r ON r.project = 1 AND r.path = f.value")
        .get(JSON.stringify([...files])).n;
      const probes = data.pages.length * SOURCES_PER_PAGE * files.size;
      console.log(
        `     ${kind}: rows read: ${rowsOf(files)} (file, Session), up to ${probes} probes page first, ${pagesOf} (file, page)`,
      );
      for (const [name, sql] of Object.entries(SHAPES)) {
        const got = JSON.stringify(run(db, sql, files));
        const m = measure(db, name, sql, files);
        results.push({ tier, hot, kind, ...m });
        check(`  ${name}`, got === want, `${m.pages} pages, ${m.steps} steps, ${m.ms} ms`);
      }
    }
    // Writes. The two tables both shapes read exist either way; these are the rows only the reverse table adds.
    const page = data.pages[0].id;
    const count = (sql, ...values) => db.prepare(sql).get(...values).n;
    const own = count("SELECT COUNT(*) AS n FROM page_paths WHERE page = ?", page);
    const total = count("SELECT COUNT(*) AS n FROM page_paths");
    const cited = data.pages[0].sources.values().next().value;
    const citing = data.pages.filter((p) => p.sources.has(cited)).map((p) => p.id);
    db.exec("BEGIN");
    const added = data.sessions.find((s) => !data.pages[0].sources.has(s.id) && !s.voided).id;
    db.prepare("INSERT INTO page_sources VALUES (?, ?)").run(page, added);
    const save = withReadProbe(db, () => refresh(db, page)).totals;
    db.prepare("UPDATE sessions SET voided_at = CASE WHEN voided_at IS NULL THEN 'voided' END WHERE id = ?").run(cited);
    const voided = withReadProbe(db, () => citing.forEach((id) => refresh(db, id))).totals;
    db.exec("ROLLBACK");
    console.log(
      `     reverse table: ${total} rows, first page ${own}; one source added to a page: ${save.changes} rows, ` +
        `${save.vmSteps} steps; a cited Session voided or restored: ${citing.length} page(s), ${voided.changes} rows, ${voided.vmSteps} steps`,
    );

    if (tier === "S") {
      // Wrong versions, judged by the same truth after a cited Session with the hot file is voided and another changes.
      const broken = (sql, change) => {
        db.exec("BEGIN");
        change();
        const problems = [withHot, cold, new Set(["src/new-name.ts"]), new Set([HOT])].flatMap((files, i) =>
          JSON.stringify(run(db, sql, files)) === JSON.stringify(truth(data, files)) ? [] : [`files ${i}`],
        );
        db.exec("ROLLBACK");
        return problems;
      };
      const none = () => {};
      mutant("voided sources still count", broken(twoJoins(""), none));
      mutant("the newest 200 Sessions per read", broken(twoJoins(LIVE, "ORDER BY session DESC LIMIT 200"), none));
      const changed = data.sessions[[...data.pages[1].sources].find((id) => !data.sessions[id].voided)];
      const old = changed.files;
      changed.files = new Set(["src/new-name.ts"]);
      const metadataUpdate =
        (after = none) =>
        () => {
          db.prepare("DELETE FROM session_paths WHERE session = ?").run(changed.id);
          db.prepare("INSERT INTO session_paths VALUES (1, 'src/new-name.ts', ?)").run(changed.id);
          after();
        };
      const refreshAll = () =>
        db
          .prepare("SELECT page FROM page_sources WHERE session = ?")
          .all(changed.id)
          .forEach((r) => refresh(db, r.page));
      check(
        "  a cited Session's files change: two joins need nothing",
        broken(SHAPES["two joins, file first"], metadataUpdate()).length === 0,
      );
      check(
        "  the reverse table is right when that write also refreshes the page",
        broken(SHAPES["reverse table"], metadataUpdate(refreshAll)).length === 0,
      );
      mutant("the reverse table refreshed at page saves only", broken(SHAPES["reverse table"], metadataUpdate()));
      changed.files = old;
    }
    db.close();
  }
}
// Cost per (file, Session) row of the file-first join, the constant of the flip condition.
for (const r of results.filter((x) => x.name === "two joins, file first" && x.kind === "with the hot file"))
  console.log(
    `     ${r.tier} hot ${r.hot}: ${(r.steps / r.hot).toFixed(1)} steps and ${((r.ms * 1000) / r.hot).toFixed(2)} µs per hot Session`,
  );
finish();
