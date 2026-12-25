// 合成資料：一個被追蹤的專案，Session 直接複製樣板列，投影由產品自己建。只有合成內容。
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { projectionSettler } from "../../../packages/storage/bench/lib/settle-projections.mjs";
import { copier, mulberry32, templateRow } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";

export const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const dist = (path) => import(pathToFileURL(join(REPOSITORY, "packages", "storage", "dist", path)).href);
const { WorkIntelligenceStore } = await dist("index.js");

export const KINDS = { general: 0.005, "same-name": 0.1 };
const POOL = 20_000;
const FILES = 5;
const TOPICS = ["graph renderer", "report pipeline", "billing sync", "search ranking", "export format", "queue worker"];

const folder = (n) => `src/area-${n % 20}/mod-${Math.floor(n / 20) % 100}`;
/** 一般檔：20,000 條，檔名各不相同。同名檔：2,000 個資料夾各一個 index.ts。 */
export const plainPath = (n) => `${folder(n)}/file-${n}.ts`;
export const indexPath = (n) => `${folder(n)}/index.ts`;

/** 一條改動路徑：`share` 的機率是同名檔，其餘偏向熱門檔（與 scale bench 同一個 2.5 次方）。 */
export function drawPath(random, share) {
  return random() < share
    ? indexPath(Math.floor(2_000 * random()))
    : plainPath(Math.floor(POOL * random() ** 2.5));
}

export async function openStore(path, readOnly = false) {
  return new WorkIntelligenceStore(path, { readOnly });
}

/** 建樣板、複製 `count` 筆，`filesOf(i)` 給每筆的清單。Knowledge 每 50 筆 Session 一則，引用兩條路徑。 */
export async function build({ path, count, filesOf, changesOf = () => [], referencesOf, onReady = () => {} }) {
  mkdirSync(dirname(path), { recursive: true });
  const work = `${path}.building`;
  for (const suffix of ["", "-wal", "-shm"]) rmSync(work + suffix, { force: true });
  const root = join(dirname(path), "workspace-root");
  mkdirSync(root, { recursive: true });
  const store = new WorkIntelligenceStore(work);
  const project = store.addProject("Synthetic", root);
  store.updateProject(project.id, { status: "tracked" });
  const seeded = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "template",
    title: "Template",
    summary: "Synthetic template.",
    completedAt: "2023-01-01T00:00:00.000Z",
    changedFiles: ["src/template.ts"],
    verification: { status: "passed", summary: "synthetic" },
  });
  const noted = store.recordKnowledge({
    projectRoot: root,
    idempotencyKey: "template-knowledge",
    kind: "gotcha",
    title: "Template knowledge",
    body: "Synthetic knowledge body.",
    references: ["src/template.ts"],
  });
  if (seeded.outcome !== "finalized" || noted.outcome !== "knowledge_recorded") throw new Error("seed failed");
  const db = store.databaseHandle;
  const session = copier(db, "sessions", templateRow(db, "SELECT * FROM sessions"));
  const knowledge = copier(db, "knowledge", templateRow(db, "SELECT * FROM knowledge"));
  const start = Date.parse("2023-01-02T00:00:00.000Z");
  const step = Math.floor((3 * 365 * 86_400_000) / count);
  db.exec("PRAGMA synchronous = OFF; BEGIN IMMEDIATE");
  for (let i = 0; i < count; i += 1) {
    const at = new Date(start + i * step).toISOString();
    const files = filesOf(i);
    session({
      id: `s-${i}`,
      idempotency_key: `s-${i}`,
      title: `Synthetic session ${i} ${TOPICS[i % TOPICS.length]}`,
      summary: `Completed synthetic task ${i}.`,
      completed_at: at,
      created_at: at,
      updated_at: at,
      content_updated_at: at,
      changed_files_json: JSON.stringify(files),
      changed_file_changes_json: JSON.stringify(changesOf(i, files)),
      changed_files_provenance_json: "[]",
    });
    if (i % 50 === 0) {
      knowledge({
        id: `k-${i}`,
        idempotency_key: `k-${i}`,
        title: `Synthetic rule ${i}`,
        body: `Synthetic body ${i}.`,
        created_at: at,
        updated_at: at,
        references_json: JSON.stringify(referencesOf(i)),
      });
    }
  }
  db.exec("COMMIT");
  onReady(db);
  (await projectionSettler(REPOSITORY))(store);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  store.close();
  renameSync(work, path);
  return path;
}

/** 量測用的庫：同一組參數只建一次。 */
export async function scaleDatabase(directory, count, kind) {
  const path = join(directory, `${kind}-${count}`, "data.sqlite");
  if (existsSync(path)) return path;
  const random = mulberry32(20261225 + count);
  const share = KINDS[kind];
  const draw = (n) => [...new Set(Array.from({ length: n }, () => drawPath(random, share)))];
  return build({ path, count, filesOf: () => draw(FILES), referencesOf: () => draw(2) });
}
