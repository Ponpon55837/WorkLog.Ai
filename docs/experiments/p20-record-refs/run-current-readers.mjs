// node docs/experiments/p20-record-refs/run-current-readers.mjs
// Which references to one Session today's readers answer, beside the truth. It records; it asks for no change.
// Exit code 1 only when voiding the Session has an effect the truth does not explain.
import console from "node:console";
import process from "node:process";
import { World } from "./world.mjs";
import { edgesOf, refsToOf } from "./truth.mjs";

const S = (name, project = "alpha") => ({ op: "session", name, project });
const page = (name, ...sections) => ({ op: "page", page: name, project: "alpha", sections });
const FACTS = [
  { op: "project", project: "alpha" },
  { op: "project", project: "beta" },
  { op: "session", name: "a", project: "alpha", nextSteps: ["Close #571"] },
  S("b"),
  S("c"),
  S("d", "beta"),
  { op: "candidate", name: "tip", session: "a" },
  { op: "link", from: "b", to: "a" },
  { op: "link", from: "d", to: "a", relation: "continues" },
  { op: "knowledge", name: "rule", project: "alpha", session: "a" },
  { op: "knowledge", name: "newer", project: "alpha", session: "a", supersedes: "rule" },
  { op: "feedback", session: "a", knowledge: "newer" },
  page("two-sections", ["Rules", ["a", "b"]], ["Scope", ["a"]]),
  page("corrected", ["Rules", ["a"]]),
  page("corrected", ["Rules", ["b"]]),
  page("other", ["Rules", ["b"]]),
  {
    op: "report",
    name: "week",
    project: "alpha",
    sources: ["a", "b"],
    blocks: [
      ["risks", ["a"]],
      ["decisions", ["b"]],
    ],
  },
  { op: "report", name: "list-only", project: "alpha", sources: ["a", "b"], blocks: [["risks", ["b"]]] },
  { op: "report", name: "all-projects", sources: ["a", "d"], blocks: [["nextSteps", ["a"]]] },
  { op: "report", name: "other", project: "alpha", sources: ["b"] },
  { op: "report", name: "damaged", project: "alpha", sources: ["a", "b"], blocks: [["risks", ["a"]]] },
  { op: "raw", name: "report:damaged", set: { source_session_ids_json: '["{session:b}"]' } },
];

const world = new World();
const { store } = world;
for (const fact of FACTS) if (world.apply(fact) !== "done") throw new Error(`Refused: ${JSON.stringify(fact)}`);
const a = world.idOf("session:a");
const alpha = store.listProjects().find((project) => project.name === "alpha");

const refsToA = () => {
  const facts = world.facts();
  return refsToOf(facts, edgesOf(facts), { dstType: "session", dstId: a }).items;
};
const nameOf = (item) => world.nameOf(item.srcType, item.srcId);
const presentable = () => {
  const names = [];
  for (const { id } of world.facts().report_summaries)
    try {
      store.getReportPresentation(id);
      names.push(world.nameOf("report", id));
    } catch (error) {
      if (error.code !== "not_found") throw error;
    }
  return names;
};
const toReview = () =>
  store
    .listKnowledgePages({ projectId: alpha.id })
    .items.filter((entry) =>
      entry.reviewSections?.some((section) =>
        section.sources.some(
          (source) => source.sourceSessionId === a && source.reasons.includes("source_voided_after_save"),
        ),
      ),
    )
    .map((entry) => `knowledge_page:${entry.slug}`);
const citing = () =>
  [...store.knowledgePages.pagesCitingSessions(alpha.id, new Set([a]))].map((entry) => `knowledge_page:${entry.slug}`);

const before = { items: refsToA(), presentable: presentable(), review: toReview(), citing: citing() };
const detail = store.getSessionDetail(a);
const shown = new Set([
  ...detail.knowledge.map((entry) => world.nameOf("knowledge", entry.id)),
  // A link item names the other Session only; the pair has one live link, in either direction.
  ...detail.links.items.flatMap((link) => {
    const other = world.nameOf("session", link.sessionId).slice("session:".length);
    return [`session_link:${other}>a`, `session_link:a>${other}`];
  }),
]);

console.log("1. Every reference to session:a, and which reader names it before the void");
console.log("role | source | slots | pagesCitingSessions | getSessionDetail");
for (const item of before.items)
  console.log(
    [
      item.role,
      nameOf(item),
      item.slots.join(" ") || "-",
      before.citing.includes(nameOf(item)),
      shown.has(nameOf(item)),
    ].join(" | "),
  );
const unanswered = before.items.filter((item) => !before.citing.includes(nameOf(item)) && !shown.has(nameOf(item)));
console.log(
  `no reader: ${unanswered.length} of ${before.items.length} (${[...new Set(unanswered.map(nameOf))].join(", ")})`,
);
console.log(`countKnowledgeBySession: ${store.countKnowledgeBySession([a])[a]}`);

world.apply({ op: "void", session: "a" });
const lost = before.presentable.filter((name) => !presentable().includes(name));
const flagged = toReview().filter((name) => !before.review.includes(name));
const sources = new Set(before.items.map(nameOf));
console.log("\n2. #571: what voiding session:a changes, and what could be said before it");
console.log(
  `pages that turn to "source voided after save": ${flagged.join(", ")}; pagesCitingSessions said: ${before.citing.join(", ")}`,
);
console.log(`reports that stop being presentable: ${lost.join(", ")}; no reader said so`);
const notPresentable = [...sources].filter((name) => name.startsWith("report:") && !before.presentable.includes(name));
console.log(`cited, but not presentable before either (#571 must leave it out): ${notPresentable.join(", ")}`);
const unexplained = [...flagged, ...lost].filter((name) => !sources.has(name));

world.apply({ op: "void", session: "a", voided: false });
store.updateSessionVerification(a, { status: "failed" });
console.log("\n3. #567: report blocks to mark after session:a is corrected (the truth) and what the product shows");
for (const item of refsToA().filter((entry) => entry.srcType === "report" && entry.role === "section_source"))
  console.log(`${nameOf(item)}: ${item.slots.join(" ")}`);
const inList = new Set(
  refsToA()
    .filter((item) => item.role === "summary_source")
    .map(nameOf),
);
console.log(`report-level hint: ${[...inList].join(", ")}`);
const week = store.getReportPresentation(world.idOf("report:week"));
console.log(`the presentation of report:week still answers; its fields: ${Object.keys(week).join(", ")}`);

world.apply({ op: "deleteSession", session: "a" });
console.log("\n4. After session:a is deleted");
console.log(
  `references that stay: ${refsToA()
    .map((item) => `${item.role} ${nameOf(item)}`)
    .join(", ")}`,
);
console.log(`pagesCitingSessions: ${citing().join(", ")}; getSessionDetail: ${store.getSessionDetail(a) ?? "nothing"}`);
world.close();
if (unexplained.length > 0) {
  console.log(`NOT EXPLAINED BY THE TRUTH: ${unexplained.join(", ")}`);
  process.exitCode = 1;
}
