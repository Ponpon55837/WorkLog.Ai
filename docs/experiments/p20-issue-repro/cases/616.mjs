// #616: a path search reaches an older relay, and says when it did not finish.
import { startCase } from "../harness.mjs";
import { pathBetween } from "../truth.mjs";

const projects = ["alpha", "beta"].map((project) => ({ op: "project", project }));
/** Both ends link to `relay`, the oldest of the 51 Sessions of alpha. */
const relayed = [
  ...projects,
  { op: "session", name: "relay", project: "alpha", day: "2026-09-01", files: ["src/relay.ts"] },
  { op: "session", name: "a", project: "alpha", day: "2026-09-02", files: ["src/a.ts"] },
  ...Array.from({ length: 49 }, (_, index) => ({
    op: "session",
    name: `later${index}`,
    project: "alpha",
    minute: index,
    files: [`src/later-${index % 7}.ts`],
  })),
  { op: "session", name: "b", project: "beta", day: "2026-09-02", files: ["src/b.ts"] },
  { op: "link", from: "a", to: "relay" },
  { op: "link", from: "b", to: "relay" },
];
/** Two unconnected projects, each wider than the search's budget. */
const wide = [
  ...projects,
  ...["alpha", "beta"].flatMap((project) =>
    Array.from({ length: 41 }, (_, index) => ({
      op: "session",
      name: index === 0 ? project[0] : `${project}${index}`,
      project,
      minute: index,
      files: Array.from({ length: 20 }, (_, file) => `src/${project}-${index}-${file}.ts`),
    })),
  ),
];
const nodeOf = (world, name) => `session:${world.idOf("session", name)}`;
const nameOf = (world, node) => {
  const [kind, id, ...path] = node.split(":");
  return [kind, world.nameOf(id), ...path].join(":");
};
const ends = { from: "a", to: "b" };

export const case616 = {
  issue: 616,
  contract:
    "搜尋預算內能走到的路徑一定找得到，不受中繼 Session 新舊影響；預算用完要標示未完成，與「確實沒有路徑」分得開；已作廢或範圍外的節點不能當中繼。",
  read(world, { from, to, project }) {
    const result = world.store.getGraphPath({
      from: nodeOf(world, from),
      to: nodeOf(world, to),
      ...(project ? { projectId: world.idOf("project", project) } : {}),
    });
    if (!result.found) return { outcome: result.completeness.state === "complete" ? "no path" : "unfinished" };
    return { outcome: "path", through: result.steps.slice(1).map((step) => nameOf(world, step.from.id)) };
  },
  /** `overBudget` says that the search may stop: the truth itself has no budget. */
  truth(world, { from, to, overBudget }, facts, without) {
    const path = pathBetween(facts, { from: nodeOf(world, from), to: nodeOf(world, to) }, without);
    if (!path) return { outcome: overBudget && without !== "budget" ? "unfinished" : "no path" };
    return { outcome: "path", through: path.slice(1, -1).map((node) => nameOf(world, node)) };
  },
  wrong: [
    ["舊行為：看不到較早的中繼就說沒有", () => ({ outcome: "no path" })],
    ["把未完成說成完成", ({ truth }) => truth("budget")],
    ["每次都說未完成", ({ right }) => (right.outcome === "path" ? right : { outcome: "unfinished" })],
    ["經過已作廢的中繼", ({ truth }) => truth("voided")],
    ["步數對、中繼不對", ({ right }) => (right.through ? { ...right, through: ["session:later48"] } : right)],
  ],
  scenarios: [
    {
      kind: "repro",
      name: "唯一的中繼是第 51 筆",
      steps: relayed,
      ask: ends,
      expected: { outcome: "path", through: ["session:relay"] },
    },
    {
      kind: "repro",
      name: "搜尋沒有走完時有標示",
      steps: wide,
      ask: { ...ends, overBudget: true },
      expected: { outcome: "unfinished" },
    },
    {
      kind: "repro",
      name: "唯一的中繼已作廢：完整找過，沒有路徑",
      steps: [...relayed, { op: "void", session: "relay" }],
      ask: ends,
      expected: { outcome: "no path" },
    },
    {
      kind: "control",
      name: "中繼就在最近的紀錄裡",
      steps: relayed.filter((step) => !step.name?.startsWith("later")),
      ask: ends,
      expected: { outcome: "path", through: ["session:relay"] },
    },
    {
      kind: "control",
      name: "中繼的專案已暫停",
      steps: [
        ...["alpha", "beta", "gamma"].map((project) => ({ op: "project", project })),
        { op: "session", name: "relay", project: "gamma" },
        { op: "session", name: "a", project: "alpha" },
        { op: "session", name: "b", project: "beta" },
        { op: "link", from: "a", to: "relay" },
        { op: "link", from: "b", to: "relay" },
        { op: "project", project: "gamma", status: "paused" },
      ],
      ask: ends,
      expected: { outcome: "no path" },
    },
  ],
};

startCase(import.meta, case616);
