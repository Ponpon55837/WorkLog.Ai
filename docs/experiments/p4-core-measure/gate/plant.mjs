/*
 * Makes a built checkout answer both imports and the project data export twice as slowly, to show that a gate goes red.
 * Build again to undo.
 * node plant.mjs <built checkout> <twice|spin>
 *   twice  the whole operation runs twice: time and every count double
 *   spin   as long again is spent doing nothing: only the time doubles
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const [root, variant] = process.argv.slice(2);
const path = join(root, "apps/server/dist/http.js");
let source = readFileSync(path, "utf8");
const names = ["previewProjectDataImportUpload", "importProjectDataUpload"];
for (const name of names) source = source.replace(`export function ${name}(`, `function ${name}Once(`);
writeFileSync(path, source);
for (const name of names) {
  const body =
    variant === "twice"
      ? `${name}Once(store, upload); return ${name}Once(store, upload);`
      : `const begun = performance.now(); const answer = ${name}Once(store, upload); const end = 2 * performance.now() - begun; while (performance.now() < end); return answer;`;
  appendFileSync(path, `\nexport function ${name}(store, upload) { ${body} }\n`);
}

const store = join(root, "packages/storage/dist/store.js");
const again =
  variant === "twice"
    ? "once.apply(this, args); return once.apply(this, args);"
    : "const begun = performance.now(); const answer = once.apply(this, args); const end = 2 * performance.now() - begun; while (performance.now() < end); return answer;";
appendFileSync(
  store,
  `\n{ const once = WorkIntelligenceStore.prototype.writeProjectDataExport; WorkIntelligenceStore.prototype.writeProjectDataExport = function (...args) { ${again} }; }\n`,
);
