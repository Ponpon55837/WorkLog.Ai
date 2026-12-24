// #637: from a file hotspot, every Session it counts can be opened.
import { startCase } from "../harness.mjs";
import { HOTSPOT_PREVIEW, previewOf, sessionsOfPath } from "../truth.mjs";

const FILE = "src/rollover/window.ts";
const NINETY_DAYS = { from: "2026-07-01", to: "2026-09-28" };
const session = (name, day, extra = {}) => ({ op: "session", name, project: "alpha", day, files: [FILE], ...extra });
const seven = Array.from({ length: 7 }, (_, index) => session(`r${index + 1}`, `2026-09-0${index + 1}`));
const broad = [FILE, ...Array.from({ length: 20 }, (_, index) => `src/batch-${index}.ts`)];
const projects = ["alpha", "beta"].map((project) => ({ op: "project", project }));
const steps = [
  ...projects,
  ...seven,
  session("old", "2026-05-10"),
  session("elsewhere", "2026-09-08", { project: "beta" }),
  session("batch", "2026-09-08", { files: broad }),
  session("mistake", "2026-09-08"),
  { op: "void", session: "mistake" },
];

/** How a hotspot is read and answered, grouped by file or by directory. */
export const hotspotReads = (groupBy) => ({
  /** Today a hotspot gives at most 5 Sessions and no way on; the reader of the rest goes here when there is one. */
  read(world, { path, from, to }) {
    const { items } = world.store.getHotspots({
      projectId: world.idOf("project", "alpha"),
      groupBy,
      from,
      to,
      timeZone: "UTC",
      limit: 100,
    });
    const hotspot = items.find((item) => item.path === path);
    if (!hotspot) return { total: 0, preview: [], sessions: [] };
    const preview = hotspot.recentSessions.map((item) => world.nameOf(item.id));
    return { total: hotspot.sessionCount, preview, sessions: preview };
  },
  truth(world, ask, facts, without) {
    const projectId = world.idOf("project", "alpha");
    const directory = groupBy === "directory";
    const found = sessionsOfPath(facts, { ...ask, projectId, broad: false, directory }, without);
    const names = (rows) => rows.map((row) => world.nameOf(row.id));
    return { total: found.length, preview: names(previewOf(found, without)), sessions: names(found) };
  },
});

export const WRONG = [
  ["只改數字：總數對，成員仍是 5 筆", ({ right }) => ({ ...right, sessions: right.sessions.slice(0, 5) })],
  ["把 5 筆說成全部", ({ right }) => ({ ...right, total: Math.min(right.total, 5), sessions: right.sessions.slice(0, 5) })],
  ["改列檔案歷史：收進廣泛變更", ({ truth }) => truth("broad")],
  ["忘了期間", ({ truth }) => truth("range")],
  ["收進另一專案的同路徑", ({ truth }) => truth("project")],
  ["收進已作廢的", ({ truth }) => truth("voided")],
  ["預覽用 session_id 排", ({ truth }) => truth("walk")],
];

/** An answer written by hand: the members in order, of which the hotspot shows the first five. */
export const counted = (...sessions) => ({
  total: sessions.length,
  preview: sessions.slice(0, HOTSPOT_PREVIEW),
  sessions,
});

/** Six Sessions completed in the same instant: only the walk orders them. `file` is what each changed. */
export function tied(projects, file) {
  const names = ["t1", "t2", "t3", "t4", "t5", "t6"];
  return {
    kind: "repro",
    name: "6 筆完成時間相同：預覽等於清單前五",
    steps: [
      ...projects,
      ...names.map((name) => ({ op: "session", name, project: "alpha", day: "2026-09-01", files: [file] })),
    ],
    /** The ids are random; the history is one where ordering by id would show other five. */
    needs: (facts) => {
      const walk = facts.sessions.toSorted((left, right) => Number(right.walk_seq) - Number(left.walk_seq));
      const first = (rows) => JSON.stringify(rows.slice(0, HOTSPOT_PREVIEW).map((row) => row.id));
      return first(walk) !== first(previewOf(walk, "walk"));
    },
    expected: counted(...names.toReversed()),
  };
}

export const case637 = {
  issue: 637,
  contract: "從一個檔案熱點能讀到它計入的每一筆 Session：同一專案、同一檔案、同一期間，總數等於成員數，沿用熱點的排除規則。",
  ...hotspotReads("file"),
  wrong: WRONG,
  scenarios: [
    {
      kind: "repro",
      name: "近 90 天計入 7 筆",
      steps,
      ask: { path: FILE, ...NINETY_DAYS },
      expected: counted("r7", "r6", "r5", "r4", "r3", "r2", "r1"),
    },
    {
      kind: "repro",
      name: "全部期間計入 8 筆",
      steps,
      ask: { path: FILE },
      expected: counted("r7", "r6", "r5", "r4", "r3", "r2", "r1", "old"),
    },
    { ...tied(projects, FILE), ask: { path: FILE } },
    {
      kind: "control",
      name: "只有 5 筆時全部可開啟",
      steps: [...projects, ...seven.slice(0, 5), ...steps.slice(-4)],
      ask: { path: FILE },
      expected: counted("r5", "r4", "r3", "r2", "r1"),
    },
    {
      kind: "control",
      name: "沒有人改過的檔案",
      steps,
      ask: { path: "src/none.ts" },
      expected: counted(),
    },
  ],
};

startCase(import.meta, case637);
