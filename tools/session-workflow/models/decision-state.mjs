// 決定的交代跟著工作版本走、狀態由資料算（claude/decision-followup 6e8e81dc 的模型，加上「離開再放回」與「改字」兩種動作，在 models/decision-state/）。
// 收據只認這個檔的雜湊，所以在這裡釘住原檔的雜湊。
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { compare } from "./decision-state/compare.mjs";
import { SCHEMES } from "./decision-state/schemes.mjs";
const dir = new URL("./decision-state/", import.meta.url);
const digest = createHash("sha256");
for (const name of readdirSync(dir).sort()) digest.update(readFileSync(new URL(name, dir)));
if (digest.digest("hex") !== "9326f1903f7d22918ca8348e098faded0c02c190b6b6e11ec8d1c813ca38b236") throw new Error("模型原檔改過，先核對再更新雜湊");
const n = 20_000;
const totals = compare(SCHEMES, Array.from({ length: n }, (_, at) => at + 1));
console.log(`隨機 ${n}`);
let lost = 0;
for (const [name, { kind }] of Object.entries(SCHEMES)) {
  const { wrongHistories, apart } = totals[name];
  if (kind === "right") lost += wrongHistories + apart;
  const label = name.replace(/^錯版：/, "").replaceAll(" ", "");
  // 現在沒有狀態欄位：讀的人只能看同一件工作還有沒有未結項，這就是現行做法。
  if (label === "看同一筆工作的任何未結項") console.log(`基準 現況（${label}） ${wrongHistories ? "紅" : "綠"}`);
  else if (kind === "wrong") console.log(`錯版 ${label} ${wrongHistories ? "紅" : "綠"}`);
}
console.log(`遺失 ${lost}`);
