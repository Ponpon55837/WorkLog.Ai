/* global process, URL */
// Run in its own process, with TZ set, by date-zones.test.ts: a time zone is fixed for a process's dates.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const web = new URL("../../../../apps/web/", import.meta.url);
const { runnerImport } = await import(pathToFileURL(createRequire(new URL("package.json", web)).resolve("vite")).href);

const load = async (name) => (await runnerImport(fileURLToPath(new URL(`src/utils/${name}.ts`, web)))).module;

const { calendarDaysSince, toDateInputValue } = await load("format");

const wrong = { yesterday: [] };
for (let day = 1; day <= 365 * 11; day += 1) {
  const noon = new Date(2020, 0, day, 12);
  const next = new Date(2020, 0, day + 1, 12);
  if (calendarDaysSince(noon.toISOString(), next) !== 1) wrong.yesterday.push(toDateInputValue(next));
}
process.stdout.write(JSON.stringify(wrong));
