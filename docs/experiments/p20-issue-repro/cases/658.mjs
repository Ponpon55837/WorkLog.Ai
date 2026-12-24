// #658: the first page of a file's history costs a page, not the history.
import { startCase } from "../harness.mjs";
import { sessionsOfPath, statusOf } from "../truth.mjs";

const PAGE = 5;
const ATTENTION = 3;
/** The larger history is 4 times the smaller; work that follows the page grows by nothing. */
const ALLOWED_GROWTH = 1.25;

/** What a read makes SQLite and Node exchange: statements run, rows returned, ids sent as a JSON list. */
function workOf(db, read) {
  const work = { statements: 0, rows: 0, ids: 0 };
  const own = Object.getOwnPropertyDescriptor(db, "prepare");
  const prepare = db.prepare;
  const count = (parameters, rows) => {
    work.statements += 1;
    work.rows += rows;
    for (const value of parameters)
      if (typeof value === "string" && value.startsWith("[")) work.ids += JSON.parse(value).length;
  };
  db.prepare = function (sql) {
    const statement = prepare.call(this, sql);
    return new Proxy(statement, {
      get(target, key) {
        const member = Reflect.get(target, key, target);
        if (typeof member !== "function") return member;
        return (...parameters) => {
          const result = member.apply(target, parameters);
          if (key === "all") count(parameters, result.length);
          else if (key === "get") count(parameters, result === undefined ? 0 : 1);
          else if (key === "run") count(parameters, 0);
          else if (key === "iterate") {
            const rows = [...result];
            count(parameters, rows.length);
            return rows.values();
          }
          return result;
        };
      },
    });
  };
  try {
    return { work, result: read() };
  } finally {
    if (own) Object.defineProperty(db, "prepare", own);
    else delete db.prepare;
  }
}

function readHistory(world, { paths, page = 1 }) {
  const { store } = world;
  // Indexing new Sessions is the write's cost, not the read's.
  store.syncSearchIndex();
  const query = { projectRoot: world.rootOf("alpha"), paths, limit: PAGE };
  const names = (items) => items.map((item) => world.nameOf(item.id));
  if (page === 1) {
    const { work, result } = workOf(store.databaseHandle, () => store.getFileHistory(query));
    const files = result.files.map((file) => ({
      path: file.path,
      sessions: file.totals.sessions,
      recent: names(file.recent.items),
      attention: names(file.attention),
    }));
    return { work, files };
  }
  const cursor = store.getFileHistory(query).files[0].recent.completeness.nextCursor;
  const { work, result } = workOf(store.databaseHandle, () => store.getFileHistory({ ...query, cursor }));
  return { work, files: [{ path: result.path, recent: names(result.items) }] };
}

const bounded = { statements: "bounded", rows: "bounded", ids: "bounded" };

function history(count, otherPath = 0) {
  return [
    { op: "project", project: "alpha" },
    ...Array.from({ length: count }, (_, index) => ({
      op: "session",
      name: `s${index}`,
      project: "alpha",
      minute: index,
      files: ["src/a.ts", "src/b.ts", "src/c.ts"],
      status: index < 4 ? "failed" : "passed",
    })),
    ...Array.from({ length: otherPath }, (_, index) => ({
      op: "session",
      name: `other${index}`,
      project: "alpha",
      minute: count + index,
      files: ["src/other.ts"],
    })),
  ];
}
const newest = (from) => Array.from({ length: PAGE }, (_, index) => `s${from - index}`);
const firstPage = (path, count) => ({
  path,
  sessions: count,
  recent: newest(count - 1),
  attention: ["s3", "s2", "s1"],
});

export const case658 = {
  issue: 658,
  contract:
    "檔案歷史的一頁，SQL 次數、傳回 Node 的列數、送回 SQLite 的 ID 數都不隨這個檔案的 Session 總數成長；總數與成員仍與全部歷史一致。",
  read(world, ask, smaller) {
    const [large, small] = [readHistory(world, ask), readHistory(smaller, ask)];
    const growth = Object.fromEntries(
      Object.keys(bounded).map((key) => [
        key,
        Math.max(large.work[key], 1) / Math.max(small.work[key], 1) <= ALLOWED_GROWTH ? "bounded" : "grows",
      ]),
    );
    return { files: large.files, growth, measured: { small: small.work, large: large.work } };
  },
  /** The measured numbers are shown, not judged. */
  judged: ({ files, growth }) => ({ files, growth }),
  truth(world, { paths, page = 1 }, facts) {
    const files = paths.map((path) => {
      const sessions = sessionsOfPath(facts, { projectId: world.idOf("project", "alpha"), path });
      const names = (rows) => rows.map((session) => world.nameOf(session.id));
      const recent = names(sessions.slice((page - 1) * PAGE, page * PAGE));
      if (page > 1) return { path, recent };
      const attention = sessions.slice(PAGE).filter((session) => ["failed", "not_run"].includes(statusOf(session)));
      return { path, sessions: sessions.length, recent, attention: names(attention.slice(0, ATTENTION)) };
    });
    return { files, growth: bounded };
  },
  wrong: [
    ["不再送 ID，但列仍全部傳回", ({ right }) => ({ ...right, growth: { ...bounded, rows: "grows" } })],
    ["列有上限，但 ID 仍全部送回", ({ right }) => ({ ...right, growth: { ...bounded, ids: "grows" } })],
    ["ID 分批送：次數隨歷史成長", ({ right }) => ({ ...right, growth: { ...bounded, statements: "grows" } })],
    [
      "總數只算這一頁",
      ({ right }) => ({
        ...right,
        files: right.files.map((file) => (file.sessions ? { ...file, sessions: file.recent.length } : file)),
      }),
    ],
    [
      "注意紀錄只在讀到的列裡找",
      ({ right }) => ({
        ...right,
        files: right.files.map((file) => (file.attention ? { ...file, attention: [] } : file)),
      }),
    ],
  ],
  scenarios: [
    {
      kind: "repro",
      name: "單一路徑首頁，50 筆與 200 筆",
      scales: [history(50), history(200)],
      ask: { paths: ["src/a.ts"] },
      expected: { files: [firstPage("src/a.ts", 200)], growth: bounded },
    },
    {
      kind: "repro",
      name: "三個路徑首頁，50 筆與 200 筆",
      scales: [history(50), history(200)],
      ask: { paths: ["src/a.ts", "src/b.ts", "src/c.ts"] },
      expected: { files: ["src/a.ts", "src/b.ts", "src/c.ts"].map((path) => firstPage(path, 200)), growth: bounded },
    },
    {
      kind: "control",
      name: "續頁（1.8 已改為游標讀取）",
      scales: [history(50), history(200)],
      ask: { paths: ["src/a.ts"], page: 2 },
      expected: { files: [{ path: "src/a.ts", recent: newest(194) }], growth: bounded },
    },
    {
      kind: "control",
      name: "成長的是別的檔案",
      scales: [history(20, 30), history(20, 180)],
      ask: { paths: ["src/a.ts"] },
      expected: { files: [firstPage("src/a.ts", 20)], growth: bounded },
    },
  ],
};

startCase(import.meta, case658);
