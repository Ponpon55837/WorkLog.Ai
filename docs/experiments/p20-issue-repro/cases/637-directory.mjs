// #637, grouped by directory: the same formula as a file's. A case of its own, so that `--expect-fixed` names each.
import { startCase } from "../harness.mjs";
import { counted, hotspotReads, tied, WRONG } from "./637.mjs";

const FOLDER = "src/rollover";
const NINETY_DAYS = { from: "2026-07-01", to: "2026-09-28" };
const session = (name, day, files, extra = {}) => ({ op: "session", name, project: "alpha", day, files, ...extra });
const inFolder = (...names) => names.map((name) => `${FOLDER}/${name}.ts`);
const projects = ["alpha", "beta"].map((project) => ({ op: "project", project }));
const steps = [
  ...projects,
  session("r1", "2026-09-01", inFolder("window")),
  session("r2", "2026-09-02", inFolder("window", "clock")),
  session("r3", "2026-09-03", inFolder("clock")),
  session("r4", "2026-09-04", inFolder("window")),
  session("r5", "2026-09-05", [...inFolder("clock"), "README.md"]),
  session("r6", "2026-09-06", inFolder("window")),
  session("r7", "2026-09-07", inFolder("window", "clock")),
  session("old", "2026-05-10", inFolder("window")),
  session("deeper", "2026-09-08", [`${FOLDER}/zones/utc.ts`]),
  session("elsewhere", "2026-09-08", inFolder("window"), { project: "beta" }),
  session("batch", "2026-09-08", inFolder(...Array.from({ length: 21 }, (_, index) => `batch-${index}`))),
  session("mistake", "2026-09-08", inFolder("window")),
  { op: "void", session: "mistake" },
];

export const case637Directory = {
  issue: "637-directory",
  contract:
    "從一個目錄熱點能讀到它計入的每一筆 Session，各一次；只算直接在這個目錄的檔案，其餘規則同檔案熱點。",
  ...hotspotReads("directory"),
  wrong: [
    ...WRONG,
    ["同一筆改了兩個檔案就列兩次", ({ right }) => ({ ...right, sessions: right.sessions.flatMap((name) => (["r2", "r7"].includes(name) ? [name, name] : [name])) })],
    ["收進子目錄的檔案", ({ truth }) => truth("direct")],
  ],
  scenarios: [
    {
      kind: "repro",
      name: "近 90 天計入 7 筆",
      steps,
      ask: { path: FOLDER, ...NINETY_DAYS },
      expected: counted("r7", "r6", "r5", "r4", "r3", "r2", "r1"),
    },
    {
      kind: "repro",
      name: "全部期間計入 8 筆",
      steps,
      ask: { path: FOLDER },
      expected: counted("r7", "r6", "r5", "r4", "r3", "r2", "r1", "old"),
    },
    { ...tied(projects, `${FOLDER}/window.ts`), ask: { path: FOLDER } },
    {
      kind: "control",
      name: "只有 5 筆時全部可開啟，改兩個檔案的只列一次",
      steps: [...steps.slice(0, 7), ...steps.slice(-5)],
      ask: { path: FOLDER },
      expected: counted("r5", "r4", "r3", "r2", "r1"),
    },
    { kind: "control", name: "子目錄自己算", steps, ask: { path: `${FOLDER}/zones` }, expected: counted("deeper") },
    { kind: "control", name: "專案根目錄的檔案", steps, ask: { path: "." }, expected: counted("r5") },
  ],
};

startCase(import.meta, case637Directory);
