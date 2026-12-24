// 用 full-clone 已建置的 dist（HEAD ae004f71，不是基準）開一個全新資料庫，只為了拿到真實 schema。
import { join } from "node:path";
const [dist, out] = process.argv.slice(2);
const { WorkIntelligenceStore } = await import(join(dist, "index.js"));
const store = new WorkIntelligenceStore(out);
store.close?.();
console.log("made", out);
