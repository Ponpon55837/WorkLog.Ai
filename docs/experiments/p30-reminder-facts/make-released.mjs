// Writes, with a released build, one database per reminder and per change after the hide, with what that build's list
// said last. run-conversion.mjs then upgrades them. Usage: WI_PRODUCT_ROOT=<checkout of v1.7.36 with
// packages/storage built> node --no-warnings make-released.mjs <empty folder>
import { copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { Machine, tick } from "./world.mjs";
import { REMINDERS } from "./scenarios.mjs";

const [target] = process.argv.slice(2);
if (!target || !process.env.WI_PRODUCT_ROOT) throw new Error("Usage: WI_PRODUCT_ROOT=<checkout> make-released.mjs <folder>");
const CHANGES = {
  "隱藏後沒有變": () => undefined,
  "隱藏後有相關的新紀錄": (m, r) =>
    r.rule ? m.session({ files: ["src/hive/frame.ts"], contradicts: [r.rule] }) : m.session({ files: ["src/hive/frame.ts"] }),
};
const files = [];
for (const [before, change] of Object.entries(CHANGES)) {
  for (const [name, setUp] of Object.entries(REMINDERS)) {
    const m = new Machine().addProject();
    const r = setUp(m);
    m.prefer(r.kind, r.sourceId);
    change(m, r);
    const key = { kind: r.kind, projectId: m.projectId, sourceId: r.sourceId };
    const { hidden } = m.item(r.kind, r.sourceId);
    m.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    m.close();
    const file = `${files.length}.sqlite`;
    copyFileSync(m.path, join(target, file));
    files.push({ file, before, name, key, hidden, now: tick() });
  }
}
writeFileSync(join(target, "truth.json"), JSON.stringify({ files }));
console.log(`${files.length} 個檔`);
