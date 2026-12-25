// 同一個存檔寫法，在兩份投影裡各成為什麼：不同的那幾種就是「Session 那一半改讀 session_paths」會改答案的來源。
import console from "node:console";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { REPOSITORY, dist } from "./data.mjs";

const { pathExact, pathKey } = await import(pathToFileURL(join(REPOSITORY, "packages/core/dist/index.js")).href);
const { normalizePath } = await dist("search-text.js");
const contexts = [{ name: "Synthetic", rootPath: "/work/root" }];
const cases = {
  一般: "src/ui/Main.ts",
  "開頭 ./": "./src/ui/main.ts",
  反斜線: "src\\ui\\main.ts",
  專案根目錄開頭: "/work/root/src/ui/main.ts",
  專案名稱開頭: "Synthetic/src/ui/main.ts",
  行號結尾: "src/ui/main.ts:12",
  行錨點結尾: "src/ui/main.ts#L3",
  前後空白: " src/ui/main.ts",
  連續斜線: "src//ui/main.ts",
  "NFD 組合字": "src/ui/café.ts".normalize("NFD"),
};
for (const [name, stored] of Object.entries(cases)) {
  const search = normalizePath(stored, contexts);
  const session = pathKey(pathExact(stored));
  console.log(`${search === session ? "相同" : "不同"}  ${name}: search_paths=${JSON.stringify(search)} session_paths=${JSON.stringify(session)}`);
}
