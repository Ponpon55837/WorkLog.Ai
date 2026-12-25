import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { World, accept, done, note, symptom } from "./lib.mjs";

const w = new World();
const directory = join(w.root, ".openspec/handoffs");
mkdirSync(directory, { recursive: true });
const DATES = ["2026-02-30", "2025-02-29", "2026-06-31", "2026-13-01", "2026-00-10", "9999-99-99", "2026-02-28"];
const paths = DATES.map((date) => `.openspec/handoffs/d-${date}.md`);
DATES.forEach((date, index) => {
  writeFileSync(join(w.root, paths[index]), `# Fictional handoff ${index}\n\nStatus: complete\nRecorded date: ${date}\n\n## Summary\n\nPruned tree ${index}.\n`);
});
const { items } = w.store.previewHandoffImport({ projectRoot: w.root });
const byDate = new Map(DATES.map((date, index) => [date, items.find((item) => item.sourcePath === paths[index])]));
note("preview", [...byDate].map(([date, item]) => [date, item?.decision, item?.reason, item?.detail]));
const bad = DATES.slice(0, -1);
accept(1, "the preview skips the six and quotes each date", bad.filter((date) => byDate.get(date)?.reason === "invalid_date" && byDate.get(date).detail.includes(date)), bad);
accept(2, "the preview shows the date as written", DATES.filter((date) => byDate.get(date)?.recordedDate === date), DATES);
w.store.importHandoffs({ projectRoot: w.root, sourcePaths: paths });
const stored = w.db.prepare("SELECT completed_at FROM sessions ORDER BY completed_at").all().map((row) => row.completed_at);
symptom("only the calendar date becomes a Session", stored, ["2026-02-28T12:00:00.000Z"]);
done(669);
