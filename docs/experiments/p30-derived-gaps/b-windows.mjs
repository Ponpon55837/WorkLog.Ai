// B: "row N+1" of the two windows, through the built product; what replaces each; and every literal LIMIT classified.
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";
import console from "node:console";
import { tokenize } from "../../../packages/storage/dist/search-text.js";
import { check, Computer, finish, must, mutant } from "./lib.mjs";

const minute = (n) => new Date(Date.UTC(2026, 8, 1, 0, n)).toISOString();

// --- REPORT_SESSION_LIMIT (200) --------------------------------------------------------------------------------------
/** `n` finished Sessions of one month; the oldest failed, and has the only decision and its own evidence. */
function reportWorld(n) {
  const c = new Computer().track();
  const first = c.session(minute(0), {
    title: "Oldest",
    verification: { status: "failed", summary: "Synthetic failure." },
    changedFiles: ["src/oldest.ts"],
    events: [{ type: "note", summary: "The only decision", occurredAt: minute(0) }],
  });
  for (let i = 1; i < n; i += 1) c.session(minute(i), { changedFiles: ["src/other.ts"] });
  const report = must(
    c.store.getReport({
      period: "custom",
      from: "2026-09-01",
      to: "2026-09-30",
      projectId: c.projectId,
      timeZone: "UTC",
      includeAllEvidence: true,
    }),
    "report",
  );
  return { c, first, report };
}
const failedRisk = (report) => report.risks.find((risk) => risk.label === "Verification 失敗");
const seen = ({ first, report }) => ({
  sessions: report.totals.sessions,
  failedInTotals: report.totals.verification.failed,
  failedInRisks: failedRisk(report)?.sourceSessionIds.length ?? 0,
  decisions: report.decisions.length,
  evidenceOfOldest: report.evidence.filter((item) => item.sessionId === first).length,
  listed: report.sessions.length,
  projectSources: report.projects[0].sourceSessionIds.length,
  marked: report.completeness.state !== "complete",
  flag: report.sessionTruncation.currentPeriod,
});
const [at200, at201] = [reportWorld(200), reportWorld(201)];
const [before, after] = [seen(at200), seen(at201)];
console.log("     report at 200", JSON.stringify(before));
console.log("     report at 201", JSON.stringify(after));
check(
  "report, 200 Sessions: the oldest is in risks, decisions and evidence, and nothing is marked",
  before.failedInRisks === 1 && before.decisions === 1 && before.evidenceOfOldest > 0 && !before.marked,
);
check("report, 201 Sessions: the totals still say 1 failed", after.failedInTotals === 1);
check(
  "report, 201 Sessions: risks say none failed; the decision and the evidence are gone",
  after.failedInRisks === 0 && after.decisions === 0 && after.evidenceOfOldest === 0,
);
check("report, 201 Sessions: it is marked as partial", after.marked && after.flag);

/** The replacement: each risk is a predicate over the period, counted by SQL, with a sample a cursor can continue. */
const RISK_SQL = (window = "") => `WITH period AS (
    SELECT s.id, s.completed_at, s.walk_seq,
      CASE WHEN json_valid(s.verification_json) THEN json_extract(s.verification_json, '$.status') END AS status
    FROM sessions s INDEXED BY idx_sessions_project_voided_completed
    WHERE s.project_id = ? AND s.voided_at IS NULL AND s.completed_at >= ? AND s.completed_at < ?
    ORDER BY s.completed_at DESC, s.walk_seq DESC ${window})
  SELECT COUNT(*) AS n, MIN(id) AS sample FROM period WHERE status = 'failed'`;
const riskOf = ({ c }, window) =>
  c.db.prepare(RISK_SQL(window)).get(c.projectId, "2026-09-01T00:00:00.000Z", "2026-10-01T00:00:00.000Z");
const riskProblems = (window) =>
  [at200, at201].flatMap((world, i) => {
    const row = riskOf(world, window);
    return row.n === 1 && row.sample === world.first ? [] : [`${200 + i} Sessions: ${row.n} failed`];
  });
check("report: the risk as an aggregate over the period is right on both sides", riskProblems().length === 0);
mutant("the risk counted over the newest 200", riskProblems("LIMIT 200"));

// --- OVERLAP_SCAN_LIMIT (1,000) --------------------------------------------------------------------------------------
const TITLE = "Quartz lattice resonance needs a cold start";
const BODY = "Synthetic: calibrate the quartz lattice before its first resonance pass.";
/** `n` Knowledge items; the one recorded first is the candidate's exact text. */
function overlapWorld(n) {
  const c = new Computer().track();
  const twin = c.knowledge(TITLE, BODY);
  const until = Date.now() + 5;
  while (Date.now() < until);
  for (let i = 1; i < n; i += 1) c.knowledge(`Unrelated ${i} item${i}`, `Other words w${i} x${i} y${i}.`);
  const source = c.session(minute(5), { changedFiles: ["src/a.ts"] });
  const { request } = must(c.store.requestKnowledgeCandidates(c.root), "knowledge_candidate_request");
  const submitted = must(
    c.store.submitKnowledgeCandidates({
      requestId: request.id,
      candidates: [
        {
          sourceSessionId: source,
          kind: "gotcha",
          title: TITLE,
          body: BODY,
          tags: [],
          references: [],
          appliesTo: [],
          rationale: "Synthetic.",
        },
      ],
    }),
    "knowledge_candidates_submitted",
  );
  const listed = c.store.listKnowledgeCandidates({ projectId: c.projectId });
  return { c, twin, submitted, listed };
}
const overlapSeen = ({ twin, submitted, listed }) => ({
  submitFindsTwin: (submitted.candidates[0].overlaps ?? []).some((overlap) => overlap.id === twin),
  submitMarked: submitted.completeness.state !== "complete",
  listShowsTwin: (listed.items[0].overlaps ?? []).some((overlap) => overlap.id === twin),
  listMarked: listed.completeness.state !== "complete" || JSON.stringify(listed).includes("candidates.overlap"),
});
const worlds = [1000, 1001].map((n) => [n, overlapWorld(n)]);
const [small, large] = worlds.map(([, world]) => overlapSeen(world));
console.log("     overlap at 1,000", JSON.stringify(small));
console.log("     overlap at 1,001", JSON.stringify(large));
check("overlap, 1,000 items: the exact duplicate is found, not marked", small.submitFindsTwin && !small.submitMarked);
check("overlap, 1,001 items: the exact duplicate is not found", !large.submitFindsTwin && !large.listShowsTwin);
check("overlap, 1,001 items: the submitting Agent is told the scan was partial", large.submitMarked);
check("overlap, 1,001 items: the person's list says nothing (complete, no note)", !large.listMarked);

/** The replacement: the same score over every row, one row in memory at a time, the best three kept. */
const tokensOf = (title, body) => {
  const own = new Set(tokenize(title));
  return { title: own, text: new Set([...own, ...tokenize(body.slice(0, 4000))]) };
};
const coefficient = (a, b) => {
  if (a.size === 0 || b.size === 0) return 0;
  const [few, many] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const token of few) if (many.has(token)) shared += 1;
  return shared / few.size;
};
function bestThree(db, project, candidate, window = "") {
  const mine = tokensOf(candidate.title, candidate.body);
  let best = [];
  for (const row of db
    .prepare(`SELECT id, title, body FROM knowledge WHERE project_id = ? ORDER BY updated_at DESC, id ${window}`)
    .iterate(project)) {
    const other = tokensOf(row.title, row.body);
    const score = 0.5 * coefficient(mine.title, other.title) + 0.5 * coefficient(mine.text, other.text);
    if (score < 0.3) continue;
    best = [...best, { id: row.id, score }].sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, 3);
  }
  return best;
}
const overlapProblems = (window) =>
  worlds.flatMap(([n, { c, twin }]) =>
    bestThree(c.db, c.projectId, { title: TITLE, body: BODY }, window)[0]?.id === twin ? [] : [`${n} items: not found`],
  );
check("overlap: the whole read finds it on both sides", overlapProblems().length === 0);
mutant("the newest 1,000 only", overlapProblems("LIMIT 1000"));
// A mark must be right on both sides too: `>=` calls a complete read of exactly 1,000 partial.
const marks = (cut) => worlds.flatMap(([n]) => (cut(n) === n > 1000 ? [] : [`${n} items`]));
check("overlap: the product's mark is exact at the boundary", !small.submitMarked && large.submitMarked);
mutant(
  "partial when the count reaches the limit (>= for >)",
  marks((n) => n >= 1000),
);

// What the whole read costs: one candidate against N items of about 600 characters.
{
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE knowledge(id TEXT PRIMARY KEY, project_id TEXT, title TEXT, body TEXT, updated_at INTEGER)");
  const insert = db.prepare("INSERT INTO knowledge VALUES (?, 'p', ?, ?, ?)");
  const words = (i, n) => Array.from({ length: n }, (_, w) => `word${(i * 31 + w * w * 17) % 5000}`).join(" ");
  let written = 0;
  for (const n of [1000, 5000, 20000]) {
    db.exec("BEGIN");
    for (; written < n; written += 1) insert.run(`k${written}`, words(written, 6), words(written + 7, 70), written);
    db.exec("COMMIT");
    const times = [0, 1, 2].map(() => {
      const start = performance.now();
      bestThree(db, "p", { title: TITLE, body: BODY });
      return performance.now() - start;
    });
    console.log(`     whole overlap read of ${n} items: ${times.sort((a, b) => a - b)[1].toFixed(0)} ms (median of 3)`);
  }
  db.close();
}

// --- Every literal LIMIT <number> ------------------------------------------------------------------------------------
// Classes: "one" takes one row by a total order or by existence; "cuts" cuts an answer; "comment" is no query.
const CLASSIFIED = {
  "agent-decision-order.ts": ["one: greatest effective decision"],
  "agent-review-service.ts": ["one: exists"],
  "backup-export-store.ts": ["one: exists"],
  "data-revision-cache.ts": ["one: single-row table"],
  "database-initialization.ts": ["one: exists", "one: exists"],
  "database-open.ts": ["one: exists"],
  "graph-path-search.ts": ["one: exists"],
  "knowledge-candidates.ts": ["one: latest open request", "one: exists"],
  "knowledge-page-export.ts": ["one: first after", "one: last before"],
  "knowledge-page-service.ts": [
    "one: first after",
    "cuts: attention pages, 200 (registered as attention.pages)",
    "one: last before",
    "one: latest version",
    "one: latest version",
  ],
  "knowledge-page-versions.ts": ["one: latest version"],
  "knowledge-service.ts": [
    "one: floor row at OFFSET; the bound value is registered",
    "one: creation audit",
    "one: exists",
    "one: earliest live confirmation",
  ],
  "metadata-backfill-service.ts": ["one: unique key or first open request"],
  "outstanding-item-service.ts": ["one: latest event", "one: exists"],
  "query/loose-index-scan.ts": ["one: exists", "one: exists"],
  "query/window-registry.ts": ["comment: the registry's own text of attention.pages"],
  "related-work-service.ts": ["one: exists"],
  "report-presentation-service.ts": ["one: latest revision"],
  "report-synthesis-service.ts": ["one: open, else latest request"],
  "search-repository.ts": ["one: primary copy", "one: exists", "one: excerpt by field rank"],
  "server-facts.ts": ["one: earliest fact"],
  "session-deletion-service.ts": ["one: exists"],
  "session-repository.ts": ["one: exists"],
  "stored-time-hashes.ts": ["one: exists", "one: exists", "one: exists"],
  "stored-times.ts": ["one: exists"],
};
const root = fileURLToPath(new URL("../../..", import.meta.url));
const found = {};
for (const line of execFileSync("git", ["grep", "-nEi", "LIMIT [0-9]+", "--", "packages/storage/src"], {
  cwd: root,
  encoding: "utf8",
})
  .trim()
  .split("\n")) {
  const [, file, text] = line.match(/^packages\/storage\/src\/([^:]+):\d+:(.*)$/);
  (found[file] ??= []).push(Number(text.match(/LIMIT ([0-9]+)/i)[1]));
}
const inventoryProblems = (classified) =>
  [...new Set([...Object.keys(found), ...Object.keys(classified)])].flatMap((file) => {
    const [numbers, classes] = [found[file] ?? [], classified[file] ?? []];
    if (numbers.length !== classes.length) return [`${file}: ${numbers.length} found, ${classes.length} classified`];
    return numbers.flatMap((n, i) => ((n === 1) === classes[i].startsWith("one") ? [] : [`${file}: LIMIT ${n}`]));
  });
const all = Object.values(CLASSIFIED).flat();
const tally = (kind) => all.filter((entry) => entry.startsWith(kind)).length;
check(
  "every literal LIMIT is classified",
  inventoryProblems(CLASSIFIED).length === 0,
  inventoryProblems(CLASSIFIED).join(),
);
console.log(
  `     ${all.length} lines: one row ${tally("one")}, cuts ${tally("cuts")}, not a query ${tally("comment")}`,
);
mutant(
  "the 200 pages called one row",
  inventoryProblems({
    ...CLASSIFIED,
    "knowledge-page-service.ts": CLASSIFIED["knowledge-page-service.ts"].map((entry) => entry.replace("cuts", "one")),
  }),
);
finish();
