// node docs/experiments/p20-issue-repro/checks.mjs      (`pnpm build` first)
// Three facts the rules rest on, asked of the built product: what an import keeps of the two times #567 compares, what
// voiding a voided Session answers, and whether a focused page read picks the sections the truth of #582 picks.
import { isDeepStrictEqual } from "node:util";
import { historyOf } from "./random.mjs";
import { pagesHolding } from "./truth.mjs";
import { World } from "./world.mjs";

const line = (value) => JSON.stringify(value);

function times(world, sessionId) {
  return world.store.databaseHandle
    .prepare("SELECT started_at, updated_at, content_updated_at FROM sessions WHERE id = ?")
    .get(sessionId);
}

/** `requested_at` and `started_at` of every report request, the completed one of a saved report and one still being read. */
function requestTimes(world) {
  return world.store.databaseHandle
    .prepare("SELECT status, requested_at, started_at FROM report_synthesis_requests ORDER BY requested_at")
    .all()
    .map((row) => ({ ...row }));
}

function importInto(target, source, strategy) {
  const bundle = source.store.exportProjectData({ type: "all" });
  return target.store.importProjectData({ bundle, ...(strategy ? { strategy } : {}) }).outcome;
}

/** A Session whose content time is older than its row time: corrected, then only linked. */
function checkImport() {
  const source = World.of([{ op: "project", project: "alpha" }]);
  const startedAt = "2026-09-09T07:00:00.000Z";
  const { session } = source.store.finalizeSession({
    projectRoot: source.rootOf("alpha"),
    idempotencyKey: "a",
    title: "Session a",
    summary: "Synthetic.",
    startedAt,
    completedAt: "2026-09-09T08:00:00.000Z",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
    verification: { status: "passed" },
  });
  const other = source.store.finalizeSession({
    projectRoot: source.rootOf("alpha"),
    idempotencyKey: "b",
    title: "Session b",
    summary: "Synthetic.",
    completedAt: "2026-09-09T08:01:00.000Z",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
    verification: { status: "passed" },
  }).session;
  source.apply({ op: "session", name: "c", project: "alpha" });
  source.apply({ op: "report", name: "saved", project: "alpha", blocks: [["highlights", ["c"]]] });
  const asked = source.store.createReportSynthesisRequest({ period: "month", date: "2026-09-09", timeZone: "UTC" });
  source.store.getReportSynthesisContext({ requestId: asked.request.id });
  source.store.linkSessions({ sessionId: session.id, relatedSessionId: other.id, relation: "related", linked: true });
  const target = new World();
  const fresh = importInto(target, source);
  console.log(`匯入到空資料庫：${fresh}`);
  console.log(`  來源 Session ${line(times(source, session.id))}`);
  console.log(`  匯入 Session ${line(times(target, session.id))}`);
  console.log(`  Session 三個時間相同：${isDeepStrictEqual({ ...times(source, session.id) }, { ...times(target, session.id) })}`);
  console.log(`  來源整理請求 ${line(requestTimes(source))}`);
  console.log(`  匯入整理請求 ${line(requestTimes(target))}`);

  // The source changes content after the first import: the second import updates the row.
  source.store.updateSessionTitle({ sessionId: session.id, title: "Renamed at the source" });
  const second = importInto(target, source, "newer-wins");
  console.log(`來源改內容後再匯入（newer-wins）：${second}`);
  console.log(`  來源 ${line(times(source, session.id))}`);
  console.log(`  匯入 ${line(times(target, session.id))}`);
  source.close();
  target.close();
}

function checkVoidTwice() {
  const world = World.of([
    { op: "project", project: "alpha" },
    { op: "session", name: "a", project: "alpha" },
  ]);
  const sessionId = world.idOf("session", "a");
  const state = () => ({
    ...world.store.databaseHandle
      .prepare(
        `SELECT s.voided_at, s.content_updated_at,
                (SELECT COUNT(*) FROM void_audit v WHERE v.target_id = s.id) AS events
         FROM sessions s WHERE s.id = ?`,
      )
      .get(sessionId),
  });
  const say = (voided) => {
    const { outcome, duplicate } = world.store.setSessionVoid({ sessionId, voided, reason: "Synthetic." });
    return { outcome, duplicate };
  };
  for (const [name, voided] of [
    ["還原未作廢的", false],
    ["作廢", true],
    ["再作廢", true],
  ]) {
    const before = state();
    const answer = say(voided);
    console.log(`${name}：${line(answer)}，紀錄不變：${isDeepStrictEqual(before, state())}，事件 ${state().events} 筆`);
  }
  world.close();
}

const headingsOfProduct = (world, project, slug, query) => {
  const result = world.store.getKnowledgePageContext({ projectRoot: world.rootOf(project), slug, query });
  return result.match === "sections" ? result.sections.map((section) => section.heading) : [];
};
const headingsOfTruth = (world, project, slug, query) =>
  pagesHolding(world.facts(), query).find((page) => page.id === world.idOf("page", `${project}/${slug}`))?.headings ??
  [];

/** The fixed-seed histories of `run.mjs`, asked with their own words. */
function checkRandom(seeds) {
  let asked = 0;
  const differ = [];
  for (let seed = 1; seed <= seeds; seed += 1) {
    const { steps, asks } = historyOf(seed);
    const world = World.of(steps, { strict: false });
    const pages = world.store.databaseHandle
      .prepare(
        `SELECT p.slug, x.name FROM knowledge_pages p JOIN projects x ON x.id = p.project_id
         WHERE p.version > 0 AND x.status = 'tracked' ORDER BY x.name, p.slug`,
      )
      .all();
    for (const { query } of asks[582])
      for (const { slug, name } of pages) {
        asked += 1;
        const [product, truth] = [headingsOfProduct, headingsOfTruth].map((of) => of(world, name, slug, query));
        if (!isDeepStrictEqual(product, truth)) differ.push({ seed, query, product, truth });
      }
    world.close();
  }
  console.log(`隨機歷史種子 1–${seeds}：問 ${asked} 次，不同 ${differ.length} 次`);
  if (differ.length > 0) console.log(`  第一例 ${line(differ[0])}`);
}

/** One page of one section per probe: the pairs that show where word matching and substring matching part. */
const PROBES = [
  ["amberfox", "amberfox"],
  ["amber", "amberfox"],
  ["fox", "amberfox"],
  ["qzx", "qzxv"],
  ["foxes", "fox"],
  ["AMBER", "amberfox"],
  ["青銅鐘", "青銅鐘"],
  ["銅鐘", "青銅鐘"],
  ["青銅鐘", "青銅與銅鐘"],
  ["鐘聲", "青銅鐘 聲"],
  ["bar", "foo_bar"],
  ["bar", "fooBar"],
  ["2.1", "v2.1"],
  ["the rule", "a rule"],
];

function checkProbes() {
  const world = World.of([{ op: "project", project: "alpha" }]);
  const parted = [];
  for (const [index, [query, content]] of PROBES.entries()) {
    const slug = `probe${index}`;
    world.apply({ op: "page", page: slug, project: "alpha", title: "Probe", sections: [["One", content]] });
    const product = headingsOfProduct(world, "alpha", slug, query).length > 0;
    const truth = headingsOfTruth(world, "alpha", slug, query).length > 0;
    if (product !== truth) parted.push({ query, content, product, truth });
  }
  world.close();
  console.log(`指定探針 ${PROBES.length} 組，不同 ${parted.length} 組（product、truth 為段落有沒有命中）`);
  for (const each of parted.toSorted((left, right) => left.content.length - right.content.length))
    console.log(`  ${line(each)}`);
}

checkImport();
checkVoidTwice();
checkRandom(200);
checkProbes();
