// node --no-warnings docs/experiments/exit-context-budget/run-quota.mjs
// Questions 1 and 2, each computed twice: from the widths of the fields, and by building every shape and measuring its
// JSON. A red line is a limit the contract has at today's constants, with its smallest counterexample; the last table is
// the constant that closes it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { at, Report } from "./report.mjs";
import {
  emptyFrame,
  emptySession,
  frameLength,
  knowledgeCap,
  quotaOf,
  WIDEST_IMPORTED_NUMBER,
  WIDEST_ITEM_COUNT,
} from "./quota.mjs";
import { B, ID_WIDTH, MAX_SESSIONS, SECTIONS } from "./truth.mjs";
import { PRODUCT_ROOT, supervisedRestartStatus, wide } from "./world.mjs";

const report = new Report("run-quota");
const KNOWLEDGE_TODAY = 12_000;
const TITLE_TODAY = 120;
const ID = "i".repeat(ID_WIDTH - 2);

// ---- by formula: |object| = 2 + (keys - 1) + sum(|key| + 3 + |value|)
const object = (fields) => {
  const entries = Object.entries(fields);
  return 2 + entries.length - 1 + entries.reduce((sum, [key, width]) => sum + key.length + 3 + width, 0);
};
const INSTANT = 26;
const FALSE = 5;
const COUNT = String(WIDEST_ITEM_COUNT).length;
const NUMBER = JSON.stringify(WIDEST_IMPORTED_NUMBER).length;
const section = (digits) => object({ total: digits, items: 2 });
const common = (titleWidth) => ({
  id: ID_WIDTH,
  title: 2 + titleWidth,
  completedAt: INSTANT,
  hasHandoff: FALSE,
  truncated: FALSE,
});
const sections = (digits) => Object.fromEntries(SECTIONS.map((name) => [name, section(digits)]));
/** Full counts, or no item at all and the summary field instead. */
const fixedByFormula = (titleWidth) =>
  Math.max(
    object({ ...common(titleWidth), ...sections(COUNT) }),
    object({ ...common(titleWidth), ...sections(1), summary: 2 }),
  );

/** F of a frame whose project name takes `name` characters between its quotes. */
const frameByFormula = (name, countDigits = NUMBER) =>
  object({
    outcome: 29,
    request: object({
      id: ID_WIDTH,
      projectId: ID_WIDTH,
      projectName: 2 + name,
      status: 12,
      requestedAt: INSTANT,
      startedAt: INSTANT,
      sourceSessionCount: COUNT,
      candidateCount: countDigits,
    }),
    sessions: 2,
    sessionsNotListed: COUNT,
    omittedWorkSummarySections: 24,
    sessionReadWith: 18,
    existingKnowledge: 0,
    existingKnowledgeOmitted: 6,
    server: 0,
  }) - 1;

// ---- by building every shape
const FILLS = { plain: "x", quoted: '"', escaped: "\u0001", pair: "😀", lone: "\ud800" };
function titlesOf(units) {
  return Object.values(FILLS).flatMap((fill) =>
    Array.from({ length: Math.floor(units / fill.length) + 1 }, (_, count) => fill.repeat(count)),
  );
}
const DIGITS = Array.from({ length: COUNT }, (_, index) => Number("6".repeat(index + 1)));
function fixedByEnumeration(units) {
  let widest = 0;
  let shapes = 0;
  const measure = (shape) => {
    shapes += 1;
    const length = JSON.stringify(emptySession(shape)).length;
    if (length > widest) widest = length;
  };
  for (const title of titlesOf(units)) {
    for (const handoff of [true, false])
      for (const truncated of [true, false]) {
        measure({ id: ID, title, handoff, truncated, summary: true });
        for (const a of DIGITS)
          for (const b of DIGITS)
            for (const c of DIGITS) measure({ id: ID, title, handoff, truncated, counts: [a, b, c] });
      }
  }
  return { widest, shapes };
}

at("the widest fixed part of a Session");
const fixed = fixedByFormula(6 * TITLE_TODAY);
const enumerated = fixedByEnumeration(TITLE_TODAY);
console.log(`f(title <= ${TITLE_TODAY} units): formula ${fixed}, widest of ${enumerated.shapes} shapes ${enumerated.widest}`);
report.check("the two methods give the same fixed part", fixed === enumerated.widest);

at("the widest frame");
const frameOf = (projectName, extra = {}) =>
  frameLength(
    emptyFrame({
      requestId: ID,
      projectId: ID,
      projectName,
      count: WIDEST_ITEM_COUNT,
      candidateCount: WIDEST_IMPORTED_NUMBER,
      unlisted: WIDEST_ITEM_COUNT,
      omitted: 200_000,
      ...extra,
    }),
  );
const NAME_TODAY = 120;
const frame = frameByFormula(6 * NAME_TODAY);
console.log(`F(project name <= ${NAME_TODAY} units, ids <= ${ID_WIDTH}): formula ${frame}, built ${frameOf(wide(NAME_TODAY))}`);
report.check("the two methods give the same frame", frame === frameOf(wide(NAME_TODAY)));

at("the widest server value");
const runtime = readFileSync(join(PRODUCT_ROOT, "packages/shared/dist/mcp-runtime.js"), "utf8");
const updateMessage = /MCP_UPDATE_MESSAGE = "([^"]+)"/.exec(runtime)?.[1];
if (!updateMessage) throw new Error("The product's update message was not found.");
const statuses = [
  { restartRequired: false, monitoringAvailable: false },
  { restartRequired: false, updateAvailable: false, monitoringAvailable: true },
  { restartRequired: false, updateAvailable: true, monitoringAvailable: true, message: updateMessage },
];
// Launcher versions are written by hand (1 today); 3 digits leave room.
const servers = [...statuses, ...statuses.map((base) => supervisedRestartStatus(base, { version: 999 }, false))];
const server = Math.max(...servers.map((status) => JSON.stringify(status).length));
console.log(`S: ${servers.map((status) => JSON.stringify(status).length).join(", ")}; widest ${server}`);
report.check("the widest server value fits the 200 characters the Agent review reserves for it", server <= 200, `${server}`);

at("the condition for n = 1..10");
function table(knowledge, label) {
  const rows = Array.from({ length: MAX_SESSIONS }, (_, index) => {
    const s = quotaOf({ frame, server, knowledge, n: index + 1 });
    return { n: index + 1, s, left: s - (fixed + 1) };
  });
  console.log(`\n${label}: K = ${knowledge}, F = ${frame}, S = ${server}, f + 1 = ${fixed + 1}`);
  console.log(`  n     ${rows.map((row) => String(row.n).padStart(6)).join("")}`);
  console.log(`  s     ${rows.map((row) => String(row.s).padStart(6)).join("")}`);
  console.log(`  left  ${rows.map((row) => String(row.left).padStart(6)).join("")}`);
  return rows;
}
const today = table(KNOWLEDGE_TODAY, "today's cap of K");
const broken = today.filter((row) => row.left < 0);
report.check(
  "question 1: f + 1 <= s for n = 1..10 at K <= 12,000",
  broken.length === 0,
  broken.length && `first at n = ${broken[0].n}: s = ${broken[0].s} < ${fixed + 1}`,
);

/** The same condition decided by building the whole answer with every Session at its widest and nothing shown. */
function wholeAnswer(n, knowledge) {
  const text = "k".repeat(knowledge - 2);
  const answer = emptyFrame({
    requestId: ID,
    projectId: ID,
    projectName: wide(NAME_TODAY),
    count: WIDEST_ITEM_COUNT,
    candidateCount: WIDEST_IMPORTED_NUMBER,
    unlisted: WIDEST_ITEM_COUNT,
    omitted: 200_000,
  });
  answer.sessions = Array.from({ length: n }, () =>
    emptySession({ id: ID, title: wide(TITLE_TODAY), counts: Array(3).fill(WIDEST_ITEM_COUNT) }),
  );
  answer.existingKnowledge = text;
  answer.server = servers.find((status) => JSON.stringify(status).length === server);
  return JSON.stringify(answer).length;
}
const builtBroken = Array.from({ length: MAX_SESSIONS }, (_, index) => index + 1).filter(
  (n) => wholeAnswer(n, KNOWLEDGE_TODAY) > B,
);
console.log(`\nwhole empty answers over B: n = ${builtBroken.join(", ") || "none"} (n = 10: ${wholeAnswer(10, KNOWLEDGE_TODAY)})`);
report.check(
  "the built answers break at the same n as the formula",
  JSON.stringify(builtBroken) === JSON.stringify(broken.map((row) => row.n)),
);

at("the largest K");
const cap = knowledgeCap({ frame, server, fixed });
console.log(`\nK_max = B - F - S - 10 (f + 1) = ${cap}`);
const search = (() => {
  let low = 2;
  let high = B;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (wholeAnswer(MAX_SESSIONS, middle) <= B) low = middle;
    else high = middle - 1;
  }
  return low;
})();
report.check("a search over built answers finds the same K_max", search === cap, `${search}`);

console.log("\nfirst n that breaks at K = 12,000, and what is left for content at n = 10, by title cap and project name cap");
for (const [label, width] of [["120 units", 720], ["160 units", 960], ["200 JSON characters", 200], ["300 units", 1800]])
  for (const name of [120, 160]) {
    const f = fixedByFormula(width);
    const F = frameByFormula(6 * name);
    const left = (n) => quotaOf({ frame: F, server, knowledge: KNOWLEDGE_TODAY, n }) - f - 1;
    const first = Array.from({ length: MAX_SESSIONS }, (_, index) => index + 1).find((n) => left(n) < 0);
    console.log(`  title ${label.padEnd(20)} name ${name} units: ${first ? `n = ${first}` : "holds"}, left ${left(10)}`);
  }

console.log("\nK_max by title cap and by the content c each of 10 Sessions keeps (negative: impossible)");
const CONTENT = [0, 200, 400, 600, 800];
console.log(`  title${" ".repeat(25)}f + 1${CONTENT.map((content) => `c=${content}`.padStart(8)).join("")}`);
for (const [label, width] of [
  ["120 units", 720],
  ["160 units", 960],
  ["200 units", 1200],
  ["300 units (no cut)", 1800],
  ["120 JSON characters", 120],
  ["200 JSON characters", 200],
  ["300 JSON characters", 300],
]) {
  const f = fixedByFormula(width);
  const caps = CONTENT.map((content) => String(knowledgeCap({ frame, server, fixed: f, content })).padStart(8));
  console.log(`  ${label.padEnd(30)}${String(f + 1).padStart(4)}${caps.join("")}`);
}

at("question 2");
console.log("\nquestion 2: K full, S widest, titles all escapes, n = 10; characters left to each Session's content");
for (const [label, titleWidth, name] of [
  ["title 120 units, name 120 units", 720, 720],
  ["title 120 units, no project name", 720, -18],
  ["title 200 JSON characters, no project name", 200, -18],
]) {
  const f = fixedByFormula(titleWidth);
  const F = frameByFormula(name);
  const left = [12_000, 10_000, 8_000, 6_000].map(
    (knowledge) => `K=${knowledge}: ${quotaOf({ frame: F, server, knowledge, n: MAX_SESSIONS }) - f - 1}`,
  );
  console.log(`  ${label.padEnd(44)}${left.join("   ")}`);
}

at("the cap of K as the product applies it");
const { capExistingKnowledge } = await import(
  pathToFileURL(join(PRODUCT_ROOT, "packages/storage/dist/knowledge-candidates.js")).href
);
const entries = Array.from({ length: 480 }, (_, index) => ({
  status: ["active", "archived", "rejected", "proposed"][index % 4],
  kind: ["decision", "pattern", "gotcha"][index % 3],
  title: (wide(200) + index).slice(-TITLE_TODAY),
}));
const productKnowledge = JSON.stringify(capExistingKnowledge(entries, 0).existingKnowledge).length;
console.log(`\nthe product's K for 480 titles of 120 escaped units: ${productKnowledge} characters`);
report.check("the product keeps K at 12,000 or less", productKnowledge <= KNOWLEDGE_TODAY, `${productKnowledge}`);

at("what has no static width");
// F uses the actual values, so one stored value without a bound leaves no room at all: the smallest such project name.
const room = (units) => quotaOf({ frame: frameByFormula(units), server, knowledge: 0, n: 1 }) - fixedByFormula(0) - 1;
let units = 0;
while (room(units) >= 0) units += 1;
console.log(`\na plain project name of ${units} characters leaves no room for one Session even with K = 0 and no title`);
console.log("(the project data import takes a name, and an id, of up to 2,000,000 characters)");
report.finish();
