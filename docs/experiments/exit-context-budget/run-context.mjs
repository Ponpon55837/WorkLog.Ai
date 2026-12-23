// node --no-warnings docs/experiments/exit-context-budget/run-context.mjs [--baseline]   (needs `pnpm build`)
// The two context reads through the real MCP handler against their new contract. Red today; the same script turns green
// when the product keeps the contract: each world is also answered by the reference model and read by the same reader,
// and those checks ("rehearsal") are green now.
import { viewOfAnswer } from "./answer-view.mjs";
import { buildContext } from "./model.mjs";
import { at, Report } from "./report.mjs";
import { B, breachesOf, idFits, MAX_SESSIONS, PROPERTIES, SECTIONS } from "./truth.mjs";
import { inWorld, instant, supervisedRestartStatus, times, wide } from "./world.mjs";

const report = new Report("run-context");
const WIDEST_STATUS = supervisedRestartStatus(
  { restartRequired: false, updateAvailable: true, monitoringAvailable: true, message: "m".repeat(76) },
  { version: 999 },
  false,
);
const NOTHING = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };
/** 17, 13 and 11 items: totals no other number of the answer equals. */
const BUSY = {
  ...NOTHING,
  outcomes: times(17, (index) => `outcome ${index} ${"a".repeat(300)}`),
  decisions: times(13, (index) => `decision ${index} ${"😀".repeat(150)}`),
  nextSteps: times(11, (index) => `step ${index} ${wide(200)}`),
};
const knowledge = (world, count) =>
  times(count, (index) =>
    world.store.recordKnowledge({
      projectRoot: world.root,
      idempotencyKey: `knowledge-${index}`,
      kind: "gotcha",
      title: `${index} ${wide(114)}`,
      body: "Fictional gotcha.",
    }),
  );
/** Writes `to` for `from` wherever a cell is exactly that id, and in the request's list. */
function renameId(tables, from, to) {
  for (const rows of Object.values(tables))
    for (const row of rows)
      for (const [key, value] of Object.entries(row)) {
        if (value === from) row[key] = to;
        else if (key === "source_session_ids_json" && typeof value === "string")
          row[key] = JSON.stringify(JSON.parse(value).map((id) => (id === from ? to : id)));
      }
}
const sessionsOf = (world, fields) =>
  fields.map((each, index) => world.finalize(`s-${index}`, { completedAt: instant(index), ...each }).id);
const requested = (world) => {
  const result = world.store.requestKnowledgeCandidates(world.root);
  if (result.outcome !== "knowledge_candidate_request") throw new Error(result.outcome);
  return result.request.sourceSessionIds;
};

/** The request names these Sessions, whichever the product's selection took. */
const naming = (tables, ids) => {
  tables.knowledge_candidate_requests[0].source_session_ids_json = JSON.stringify(ids);
};

const CASES = {
  "ten mixed Sessions": (world) => {
    const ids = sessionsOf(world, [
      { workSummary: BUSY, handoffContent: "handoff text ".repeat(4000) },
      { workSummary: { ...NOTHING, scope: ["scope only"] }, summary: "What was done, in the summary alone." },
      { workSummary: { ...NOTHING, verification: ["verification only"] }, summary: wide(3000) },
      { summary: "No workSummary at all." },
      { workSummary: { ...NOTHING, outcomes: ["short"] }, title: `${"t".repeat(118)}😀 and more` },
      ...times(5, () => ({ workSummary: BUSY, title: wide(300) })),
    ]);
    requested(world);
    return world.imported((tables) => naming(tables, ids));
  },
  "ten full Sessions, K full, widest server value": (world) => {
    knowledge(world, 40);
    sessionsOf(world, times(10, () => ({ workSummary: BUSY, title: wide(300), handoffContent: "h".repeat(9000) })));
    requested(world);
    return world.imported((tables) => (tables.projects[0].name = wide(120)), { status: WIDEST_STATUS });
  },
  "two imported ids of 3,000 characters among ten": (world) => {
    sessionsOf(world, times(10, () => ({ workSummary: BUSY })));
    const ids = requested(world);
    return world.imported((tables) => {
      for (const id of ids.slice(3, 5)) renameId(tables, id, `${id}${"w".repeat(2964)}`);
    });
  },
  "every id too wide (n = 0)": (world) => {
    sessionsOf(world, times(3, () => ({ workSummary: BUSY })));
    const ids = requested(world);
    return world.imported((tables) => {
      for (const id of ids) renameId(tables, id, `${id}${"w".repeat(100)}`);
    });
  },
  "an imported request naming twelve Sessions": (world) => {
    const ids = sessionsOf(world, times(12, () => ({ workSummary: BUSY })));
    requested(world);
    return world.imported((tables) => naming(tables, ids));
  },
  "an imported project name of 30,000 characters": (world) => {
    sessionsOf(world, [{ workSummary: BUSY }]);
    requested(world);
    return world.imported((tables) => (tables.projects[0].name = "n".repeat(30_000)));
  },
  "an imported request id of 30,000 characters": (world) => {
    sessionsOf(world, [{ workSummary: BUSY }]);
    requested(world);
    return world.imported((tables) => (tables.knowledge_candidate_requests[0].id = "r".repeat(30_000)));
  },
};

/** The stored facts of the request's live sources, read from the store's own export. */
function factsOf(world) {
  const { tables } = world.store.exportProjectData({ type: "all" });
  const sessions = new Map(tables.sessions.map((row) => [row.id, row]));
  const listed = JSON.parse(tables.knowledge_candidate_requests[0].source_session_ids_json);
  return {
    sources: listed.map((id) => {
      const row = sessions.get(id);
      const sections = JSON.parse(row.work_summary_json ?? "{}");
      return {
        id,
        title: row.title,
        summary: row.summary,
        ...Object.fromEntries(SECTIONS.map((name) => [name, sections[name] ?? []])),
        hasWorkSummary: row.work_summary_json !== null,
        handoff: tables.raw_snapshots.some((snapshot) => snapshot.session_id === id && snapshot.content !== ""),
      };
    }),
  };
}

for (const [name, build] of Object.entries(CASES)) {
  at(name);
  await inWorld(async (first) => {
    const world = build(first);
    const facts = factsOf(world);
    const unlisted = facts.sources.length - Math.min(facts.sources.filter(({ id }) => idFits(id)).length, MAX_SESSIONS);
    const answer = await world.call("work_get_knowledge_candidate_context", { projectRoot: world.root });
    if (answer.json?.outcome !== "knowledge_candidate_context") {
      report.check(`${name}: answers`, false, answer.text.slice(0, 200));
      return;
    }
    const known = JSON.stringify(answer.json.existingKnowledge).length;
    console.log(`\n${name}: ${answer.size} characters, ${answer.json.sessions.length} Sessions, K ${known}`);
    const found = new Map(breachesOf(facts, viewOfAnswer(answer.json, answer.size, unlisted)));
    for (const property of Object.keys(PROPERTIES))
      report.check(`${name}: ${property}`, !found.has(property), found.get(property));

    const { answer: reference } = buildContext(
      {
        request: { id: "r".repeat(36), projectId: "p".repeat(36), projectName: "Fictional" },
        sources: facts.sources,
        knowledge: answer.json.existingKnowledge,
        server: answer.json.server,
      },
      { allocation: "maxmin" },
    );
    const rehearsal = breachesOf(facts, viewOfAnswer(reference, JSON.stringify(reference).length, unlisted));
    report.check(`rehearsal, ${name}: the same reader finds the model's answer right`, rehearsal.length === 0, rehearsal);
  });
}

at("the report context");
await inWorld(async (world) => {
  const operation = "work_get_report_context";
  sessionsOf(world, times(40, () => ({ workSummary: BUSY, title: wide(300), summary: wide(3000) })));
  const { request, outcome } = world.store.requestReportSynthesis({ period: "month", date: "2026-01-10" });
  if (!request) throw new Error(outcome);
  console.log("");
  const read = (args) => world.call(operation, { requestId: request.id, ...args });
  const refused = (answer) => answer.isError || answer.json?.outcome !== "report_context";
  for (const [label, args] of [
    ["by default", {}],
    ["at maxCharacters 24,000", { maxCharacters: B }],
    ["at maxCharacters 12,000", { maxCharacters: 12_000 }],
  ]) {
    const answer = await read(args);
    report.check(`report context ${label}: answered`, !refused(answer), answer.text.slice(0, 200));
    report.check(`report context ${label}: at most B`, answer.size <= B, `${answer.size} characters`);
    const pointsBack = JSON.stringify(answer.json?.projection?.readWith ?? {}).includes('"view"');
    if (label === "by default")
      report.check(
        "report context: does not tell the Agent to call it with view",
        !pointsBack,
        JSON.stringify(answer.json?.projection?.readWith),
      );
  }
  for (const maxCharacters of [B + 1, 60_000]) {
    const answer = await read({ maxCharacters });
    report.check(`report context: maxCharacters ${maxCharacters} is refused`, refused(answer), `answered ${answer.size} characters`);
  }
  for (const [label, args] of [
    ["view agent", { view: "agent" }],
    ["view full", { view: "full" }],
    ["maxHandoffCharacters", { maxHandoffCharacters: 40_000 }],
    ["view and maxHandoffCharacters", { view: "full", maxHandoffCharacters: 200_000 }],
  ]) {
    const answer = await read(args);
    const isRefused = refused(answer);
    report.check(`report context: ${label} is refused`, isRefused, `answered ${answer.size} characters`);
    const missing = [
      ["names both parameters", /\bview\b/.test(answer.text) && /maxHandoffCharacters/.test(answer.text)],
      ["gives the limit", /24,?000/.test(answer.text)],
      ["names work_get_session", /work_get_session/.test(answer.text)],
    ].filter(([, holds]) => !holds);
    report.check(
      `report context: the refusal of ${label} says the three things`,
      isRefused && missing.length === 0,
      isRefused ? `missing: ${missing.map(([what]) => what).join(", ")}: ${answer.text.slice(0, 200)}` : "not refused",
    );
  }
});
report.finish();
