// Runs the truth of truth.mjs against a built product. Synthetic data, in-memory databases.
// Usage: node drive.mjs --build=<repository root with dist> [--part=567|579] [--shard=i/n]
// On the baseline it shows what is missing; on a patched build, or for #579 one with the list's filter, it requires the truth.
import console from "node:console";
import process from "node:process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { marksOf } from "./formula.mjs";
import { SESSIONS, STORIES, truthOf } from "./truth.mjs";

const option = (name) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const build = resolve(option("build") ?? "../../..");
const load = (path) => import(pathToFileURL(join(build, path)).href);
const { WorkIntelligenceStore } = await load("packages/storage/dist/index.js");
const core = await load("packages/core/dist/index.js");
const root = mkdtempSync(join(tmpdir(), "wi-drive-"));
const directory = (name) => {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  return path;
};
const need = (result, outcome) => {
  if (result?.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result)?.slice(0, 200)}`);
  return result;
};
const trackedProject = (store, name) => {
  const project = store.addProject(name, directory(name));
  store.updateProject(project.id, { status: "tracked" });
  return { id: project.id, path: directory(name) };
};
let failed = false;

function blocksToReview() {
  const [shard, shards] = (option("shard") ?? "0/1").split("/").map(Number);
  const patched = typeof core.blockSourceNoticesOf === "function";
  // A voided Session is not in an Agent's context, so no report of the product cites one voided before its reading.
  const names = Object.keys(STORIES).filter((name) => !/^v\|/.test(STORIES[name]));
  const tuples = names.flatMap((x) => names.flatMap((y) => names.map((z) => [x, y, z]))).filter((_, i) => i % shards === shard);
  const subsets = [[0], [1], [2], [0, 1], [0, 2], [1, 2], [0, 1, 2]];
  let states = 0;
  let marked = 0;
  const bad = [];
  // One database for many reports: each world has three projects of its own, and its report cites only their Sessions.
  // A file, because a permanent deletion makes a backup first.
  const store = new WorkIntelligenceStore(join(root, "drive.sqlite"), { backup: { directory: directory("backups") } });
  const db = store.databaseHandle;
  const perform = (event, { session, project }) => {
    if (event === "e") store.updateSessionVerification(session, { status: "failed", summary: `Edit ${Math.random()}` });
    else if (event === "v") store.setSessionVoid({ sessionId: session, voided: true, reason: "Synthetic" });
    else if (event === "r") store.setSessionVoid({ sessionId: session, voided: false, reason: "Synthetic" });
    else if (event === "d") need(store.deleteSession(session), "session_deleted");
    else store.updateProject(project, { status: event === "p" ? "paused" : "tracked" });
  };
  const slots = [0, 1, 2].map((i) => trackedProject(store, `slot-${i}`));
  tuples.forEach((tuple, world) => {
    const sources = slots.map(({ id, path }, i) => {
      const saved = store.finalizeSession({
        projectRoot: path,
        idempotencyKey: `w${world}-${i}`,
        title: `Fictional ${world}-${i}`,
        summary: "Synthetic work.",
        completedAt: "2026-09-10T04:00:00.000Z",
        verification: { status: "passed" },
      });
      return { session: need(saved, "finalized").session.id, project: id };
    });
    const parts = tuple.map((name) => STORIES[name].split("|"));
    parts.forEach(([before], i) => [...before].forEach((event) => perform(event, sources[i])));
    const { request } = need(store.createReportSynthesisRequest({ period: "week", date: "2026-09-10" }), "report_synthesis_request");
    store.getReportSynthesisContext({ requestId: request.id });
    // Half of the worlds change while the Agent still reads, half after the report is saved.
    const change = () => parts.forEach(([, after], i) => [...after].forEach((event) => perform(event, sources[i])));
    const early = world % 2 === 0 && !tuple.some((name) => /[dpv]/.test(STORIES[name].split("|")[1]));
    if (early) change();
    const ids = sources.map((source) => source.session);
    const saved = store.saveReportSummary({
      requestId: request.id,
      title: "Fictional week",
      executiveSummary: "Synthetic.",
      themes: subsets.map((subset) => ({
        title: `B${subset.join("")}`,
        detail: "Synthetic.",
        sourceSessionIds: subset.map((i) => ids[i]),
      })),
      highlights: [],
      verification: [],
      comparison: [],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: ids,
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    });
    const summaryId = need(saved, "report_summary_saved").summary.id;
    if (!early) change();
    for (const hasRead of [true, false]) {
      if (!hasRead) db.prepare("UPDATE report_synthesis_requests SET read_revision = NULL WHERE id = ?").run(request.id);
      const { sources: notices } = store.getReportPresentation(summaryId);
      const { content } = store.exportReportPresentation({ summaryId, revision: 0, locale: "en-US" });
      const parts = content.split("\n### ").slice(1).map((part) => part.split("\n## ")[0]);
      const truth = tuple.map((name) => truthOf(STORIES[name], hasRead));
      const said = (content.match(/blocks without a mark cannot be confirmed either/g) ?? []).length;
      const saidRight = said === (truth.includes("unknown") ? 1 : 0);
      subsets.forEach((subset, i) => {
        states += 1;
        const cited = subset.map((k) => ids[k]);
        const expected = subset.filter((k) => truth[k] === "differs").map((k) => ids[k]);
        const line = parts[i].split("\n").find((text) => text.startsWith("Sources to review: "));
        const shown = line ? line.slice(19).split("; ").map((item) => item.split(" — ")[0]) : [];
        const byProduct = patched ? core.blockSourceNoticesOf(notices)({ sourceSessionIds: cited }).map((n) => n.sessionId) : [];
        const byFormula = marksOf(notices.map((n) => ({ id: n.sessionId, reason: n.reason })), cited).map((m) => m.id);
        if (line) marked += 1;
        const same = [shown, byProduct, byFormula].every((list) => list.join() === expected.join());
        if (!same || !saidRight) bad.push({ tuple, hasRead, subset, expected: expected.length, shown: shown.length, said });
      });
    }
    // Out of the next world's week, so its request reads three Sessions, and the projects back to tracked.
    for (const { id } of slots) store.updateProject(id, { status: "tracked" });
    db.prepare("UPDATE sessions SET completed_at = '2020-01-01T00:00:00.000Z' WHERE completed_at > '2026-09-01'").run();
  });
  store.close();
  console.log(`#567 ${patched ? "patched" : "baseline"} shard ${shard}/${shards}: reports ${tuples.length * 2}, blocks ${states}, blocks with a review line ${marked}, blocks not as the truth ${bad.length}`);
  if (bad.length) console.log(`  first ${JSON.stringify(bad[0])}`);
  if (patched && bad.length) failed = true;
}

function listBehindNumber() {
  const patched = Boolean(core.SESSION_VERIFICATION_FILTERS); // The list has the filter: from a2f18fc8 on.
  const store = new WorkIntelligenceStore(":memory:");
  const db = store.databaseHandle;
  const projects = Object.fromEntries(["A", "B", "paused"].map((name) => [name, trackedProject(store, name)]));
  const ids = SESSIONS.map((session, i) => {
    const saved = store.finalizeSession({
      projectRoot: projects[session.project].path,
      idempotencyKey: `s${i}`,
      title: `Fictional ${i}`,
      summary: "Synthetic work.",
      completedAt: session.completedAt,
    });
    const { id } = need(saved, "finalized").session;
    db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(session.verification, id);
    if (session.voided) store.setSessionVoid({ sessionId: id, voided: true, reason: "Synthetic" });
    return id;
  });
  store.updateProject(projects.paused.id, { status: "paused" });
  for (const project of [undefined, "A", "B"]) {
    const projectId = project && projects[project].id;
    const report = need(store.getReport({ language: "en-US", period: "week", date: "2026-09-10", timeZone: "Asia/Taipei", projectId }), "report");
    const truth = SESSIONS.flatMap((s, i) => (s.truth && (!project || s.project === project) ? [ids[i]] : []));
    for (const pageSize of [1, 3, 100]) {
      const listed = [];
      let total;
      for (let page = 1; ; page += 1) {
        const result = need(store.listSessionsPage({
          verification: "partial", // 6132d54d has no such filter and ignores it.
          from: report.range.from,
          to: report.range.to,
          timeZone: "Asia/Taipei",
          projectId,
          trackedOnly: true,
          page,
          pageSize,
        }), "sessions");
        listed.push(...result.items.map((item) => item.id));
        total = result.pageInfo.total;
        if (!result.pageInfo.hasNext) break;
      }
      const number = report.totals.passedWithGaps;
      const right = number === truth.length && total === number && listed.length === number && truth.every((id) => listed.includes(id));
      console.log(`#579 ${patched ? "filter   " : "no filter"} project ${project ?? "all"}, page size ${pageSize}: truth ${truth.length}, number ${number}, list total ${total}, listed ${listed.length}${right ? "" : " NOT THE SAME"}`);
      if (patched && !right) failed = true;
    }
  }
  store.close();

  // More than the 200 Sessions a report lists: the risk's sources are not the number.
  const many = new WorkIntelligenceStore(":memory:");
  const { path } = trackedProject(many, "many");
  for (let i = 0; i < 250; i += 1)
    many.finalizeSession({
      projectRoot: path,
      idempotencyKey: `m${i}`,
      title: `Fictional ${i}`,
      summary: "Synthetic work.",
      completedAt: "2026-09-10T04:00:00.000Z",
      verification: { status: "passed", gaps: ["Synthetic gap"] },
    });
  const report = need(many.getReport({ language: "en-US", period: "week", date: "2026-09-10", timeZone: "Asia/Taipei" }), "report");
  const risk = Math.max(0, ...report.risks.map((item) => item.sourceSessionIds?.length ?? 0));
  console.log(`#579 250 partially verified in one week: number ${report.totals.passedWithGaps}, most sources on one risk ${risk}`);
  if (patched) {
    const list = many.listSessionsPage({ verification: "partial", from: report.range.from, to: report.range.to, timeZone: "Asia/Taipei", trackedOnly: true });
    console.log(`#579 the list then: ${list.pageInfo.total}`);
    if (list.pageInfo.total !== 250) failed = true;
  }
  many.close();
}

try {
  if (option("part") !== "579") blocksToReview();
  if (option("part") !== "567") listBehindNumber();
} finally {
  rmSync(root, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
