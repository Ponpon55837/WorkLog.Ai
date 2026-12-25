// Is the dashboard's number the list's total? Every verification filter of the list against every count of the report
// and of the timeline, over stored texts a client, an import or an older build can leave. Synthetic data, in memory.
// Usage: node same-set.mjs --build=<repository root with dist, at or after a2f18fc8>
import console from "node:console";
import process from "node:process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const build = resolve(process.argv.slice(2).find((a) => a.startsWith("--build="))?.slice(8) ?? "../../..");
const load = (path) => import(pathToFileURL(join(build, path)).href);
const { WorkIntelligenceStore } = await load("packages/storage/dist/index.js");
const { SESSION_VERIFICATION_FILTERS } = await load("packages/core/dist/index.js");
if (!SESSION_VERIFICATION_FILTERS) throw new Error("This build has no verification filter.");

/** Stored text → the label a person would give it, written by hand: [text, label, what a Session list shows]. */
const gaps = { array: '["x"]', many: '["x","y"]', empty: "[]", null: "null", text: '"x"', object: '{"a":1}', number: "3" };
const TEXTS = [
  ...["passed", "failed", "not_run"].flatMap((status) => [
    [`{"status":"${status}"}`, status],
    ...Object.entries(gaps).map(([kind, value]) => [
      `{"status":"${status}","gaps":${value}}`,
      status === "passed" && (kind === "array" || kind === "many") ? "partial" : status,
    ]),
  ]),
  ['{"status":"in_progress"}', "in_progress"],
  ['{"status":"in_progress","gaps":["x"]}', "in_progress"],
  [null, "not_supplied"],
  ["{}", "not_supplied"],
  ["null", "not_supplied"],
  ['{"gaps":["x"]}', "not_supplied"],
  ['{"status":null,"gaps":["x"]}', "not_supplied"],
  // An unknown status, and texts that are no JSON.
  ['{"status":"maybe","gaps":["x"]}', "not_supplied", "unknown"],
  ['{"status":"PASSED","gaps":["x"]}', "not_supplied", "unknown"],
  ["", "not_supplied", "unreadable"],
  ["{", "not_supplied", "unreadable"],
  ["{status:'passed',gaps:['x']}", "not_supplied", "unreadable"], // JSON5: json_extract reads it, json_valid refuses it.
];
// Taipei weeks: before, first and last instant, after.
const EDGES = ["2026-09-06T15:59:59.999Z", "2026-09-06T16:00:00.000Z", "2026-09-13T15:59:59.999Z", "2026-09-13T16:00:00.000Z"];
const ZONE = "Asia/Taipei";
const root = mkdtempSync(join(tmpdir(), "wi-same-"));

function world(texts) {
  const store = new WorkIntelligenceStore(":memory:");
  const update = store.databaseHandle.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?");
  const projects = ["alpha", "beta", "paused"].map((name) => {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    const { id } = store.addProject(name, path);
    store.updateProject(id, { status: "tracked" });
    return { name, path, id };
  });
  const rows = [];
  for (const project of projects)
    for (const [edge, completedAt] of EDGES.entries())
      for (const [text, label] of texts)
        for (const voided of [false, true]) {
          const saved = store.finalizeSession({
            projectRoot: project.path,
            idempotencyKey: `s${rows.length}`,
            title: "Fictional",
            summary: "Synthetic work.",
            completedAt,
          });
          if (saved.outcome !== "finalized") throw new Error(saved.outcome);
          update.run(text, saved.session.id);
          if (voided) store.setSessionVoid({ sessionId: saved.session.id, voided, reason: "Synthetic" });
          const live = !voided && project.name !== "paused" && (edge === 1 || edge === 2);
          rows.push({ id: saved.session.id, project: project.id, label, live });
        }
  store.updateProject(projects[2].id, { status: "paused" });
  return { store, projects, rows };
}

function list(store, verification, projectId) {
  const ids = [];
  for (let page = 1; ; page += 1) {
    const result = store.listSessionsPage({
      verification, projectId, from: "2026-09-07", to: "2026-09-13", timeZone: ZONE, trackedOnly: true, page, pageSize: 7,
    });
    if (result.outcome !== "sessions") throw new Error(result.outcome);
    ids.push(...result.items.map((item) => item.id));
    if (!result.pageInfo.hasNext) return { ids, total: result.pageInfo.total };
  }
}

let wrong = 0;
const say = (name, truth, values) => {
  const same = Object.values(values).every((value) => value === truth);
  console.log(`${same ? "same     " : "DIFFERENT"} ${name}: truth ${truth}, ${Object.entries(values).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  return same;
};
const groups = {
  "texts a client can store": TEXTS.filter(([, , odd]) => !odd),
  "with an unknown status": TEXTS.filter(([, , odd]) => odd !== "unreadable"),
  "with unreadable texts": TEXTS,
};
try {
  for (const [group, texts] of Object.entries(groups)) {
    const { store, projects, rows } = world(texts);
    console.log(`--- ${group}: ${texts.length} texts, ${rows.length} Sessions`);
    for (const project of [undefined, projects[0], projects[1]]) {
      const id = project?.id;
      const scope = project?.name ?? "all projects";
      const report = store.getReport({ language: "en-US", period: "week", date: "2026-09-10", timeZone: ZONE, projectId: id });
      if (report.outcome !== "report") throw new Error(report.outcome);
      const count = report.totals;
      const v = count.verification;
      const number = {
        partial: count.passedWithGaps,
        passed: v.passed - count.passedWithGaps, // The report's `passed` includes the partial ones.
        failed: v.failed, not_run: v.not_run, not_supplied: v.not_supplied,
      };
      for (const filter of ["partial", "passed", "failed", "not_run", "not_supplied"]) {
        const truth = rows.filter((row) => row.live && row.label === filter && (!id || row.project === id)).map((row) => row.id);
        const listed = list(store, filter, id);
        const exact = listed.ids.length === truth.length && truth.every((each) => listed.ids.includes(each));
        if (!exact) console.log("  the list is not the true set");
        const same = say(`${scope}, ${filter}`, truth.length, { number: number[filter], list: listed.total });
        if (filter === "partial" && (!same || !exact)) wrong += 1;
      }
    }
    const progress = list(store, "in_progress").total;
    console.log(`          in_progress: the list has ${progress}, the week's counts leave them out`);
    try {
      const timeline = store.getTimeline({ from: "2026-09-07", to: "2026-09-13", timeZone: ZONE });
      const partial = JSON.stringify(timeline).match(/"partial":\d+/g);
      const flagged = JSON.stringify(timeline).match(/"partiallyVerified":true/g)?.length ?? 0;
      console.log(`          timeline ${timeline.outcome}: ${partial?.join(" ")}, rows flagged ${flagged}, list ${list(store, "partial").total}`);
    } catch (error) {
      console.log(`          timeline throws: ${error.message}`);
    }
    store.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`partially verified: ${wrong} differences`);
process.exitCode = wrong ? 1 : 0;
