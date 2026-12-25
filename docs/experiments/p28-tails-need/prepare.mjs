// node prepare.mjs <資料夾> <筆數> <general|same-name>：建一個量測用的庫（已存在就不重建）。
import { performance } from "node:perf_hooks";
import console from "node:console";
import process from "node:process";
import { scaleDatabase } from "./data.mjs";

const [directory, count, kind] = process.argv.slice(2);
const started = performance.now();
const path = await scaleDatabase(directory, Number(count), kind);
console.log(`${kind} ${count}: ${((performance.now() - started) / 1000).toFixed(1)} s ${path}`);
