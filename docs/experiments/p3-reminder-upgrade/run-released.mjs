// A database 1.7.36 wrote (tests/fixtures/time-hashes): the frozen formula has to give the hashes that build gave over
// the same rows, and what it had put away has to stay away through migrations 57 and 78. node run-released.mjs
import { copyFileSync } from "node:fs";
import process from "node:process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { folder, open, patched } from "./world.mjs";

// STANDARD.attention of tests/storage/stored-times-upgrade-and-import.test.ts, obtained by running 1.7.36.
const RELEASED = {
  decision: "4d730f4766bef784fa125d815d8887b5442d123dd943f642c751e7925e08ed05",
  knowledge: "4b5b8abf5eba304d2e312237fd78ce85c6f426a2429513ff8e116ea0527a12b4",
  metadata: "49bb0c5c721b7f0be3d8b3d0bbc97834ac35d68164d1a6df1f6d762ed75d9b3e",
  outstanding: "97f4a962300374a2b503059b807d9ddf6d383802a121e0cf625a9e683d57f42d",
};
const { WI_PATCHED_ROOT } = process.env;
const { DatabaseSync } = await import("node:sqlite");
const { legacyRevisions } = await import(
  pathToFileURL(join(WI_PATCHED_ROOT, "packages/storage/dist/attention-legacy-revisions.js")).href
);
const path = join(folder("released"), "work.db");
copyFileSync(join(WI_PATCHED_ROOT, "tests/fixtures/time-hashes/schema-46.sqlite"), path);
const raw = new DatabaseSync(path);
const before = raw
  .prepare("SELECT id, kind, project_id, source_id, state FROM attention_preferences ORDER BY kind")
  .all();
raw.close();

const store = open(patched, path);
let red = 0;
for (const { id, kind, project_id: projectId, source_id: sourceId, state } of before) {
  const services = { knowledge: store.knowledgeService, pages: store.knowledgePages };
  const same = legacyRevisions(store.db, services, kind, projectId, [sourceId]).get(sourceId) === RELEASED[kind];
  const { source_revision: stored } = store.db
    .prepare("SELECT source_revision FROM attention_preferences WHERE id = ?")
    .get(id);
  const suppressed = store
    .getAttention({ projectId, kind, view: "suppressed" })
    .items?.some((item) => item.sourceId === sourceId);
  const expired = state === "snoozed";
  const ok =
    same &&
    (state === "visible" ? !stored.startsWith("2:") : stored.startsWith("2:")) &&
    (expired || suppressed === (state === "hidden"));
  if (!ok) red += 1;
  console.log(
    `${ok ? "綠" : "紅"}：${kind}（${state}）：凍結公式與 1.7.36 ${same ? "一致" : "不一致"}，存值 ${stored.slice(0, 10)}…，${suppressed ? "仍隱藏" : "顯示中"}`,
  );
}
store.close();
process.exitCode = red ? 1 : 0;
