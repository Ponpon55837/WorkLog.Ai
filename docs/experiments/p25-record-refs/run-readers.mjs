// node run-readers.mjs [--part 1/4]: the three reads against today's product, over random histories with no damage.
import console from "node:console";
import { parseArgs } from "node:util";
import {
  identifiersIn,
  issueSpansIn,
  sharesIdentifier,
  spansOverlap,
} from "../../../packages/storage/dist/outstanding-item-relevance.js";
import { randomOf } from "./history.mjs";
import { candidates, issueKey, pagesCiting } from "./projection.mjs";
import { World } from "./world.mjs";

const TEXTS = [
  "Close #571",
  "Read #0571",
  "Range #570-#572",
  "Two #3 and #571",
  "See /pull/3",
  "Release 1.7.36",
  "Plain",
  "`#3`",
];
const ASKED = ["#571", "#0571", "Range #1-#3", "https://example.test/issues/3", "1.7.36"];
const { values } = parseArgs({ options: { part: { type: "string", default: "1/1" } } });
const [part, parts] = values.part.split("/").map(Number);
const counts = {};
const count = (name, by = 1) => (counts[name] = (counts[name] ?? 0) + by);
const examples = {};
const same = (name, ours, theirs, example) => {
  count(`${name}: asked`);
  if (JSON.stringify([...ours].sort()) === JSON.stringify([...theirs].sort())) return;
  count(`${name}: DIFFERENT`);
  examples[name] ??= { ...example, ours: ours.length, theirs: theirs.length };
};

function compare(world, random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  world.drain();
  const { id: projectId } = world.project("alpha");
  const sessions = world.all("SELECT id, voided_at FROM sessions ORDER BY rowid");
  for (const ids of [...sessions.map(({ id }) => [id]), sessions.map(({ id }) => id)]) {
    const today = world.store.knowledgePages.pagesCitingSessions(projectId, new Set(ids));
    const ours = pagesCiting(world.db, projectId, ids);
    count("pages: asked");
    if (JSON.stringify(ours.map(({ slug, title }) => ({ slug, title }))) !== JSON.stringify(today))
      count("pages: DIFFERENT");
  }

  // What voiding one Session takes away today, found by doing it, and what the candidates foretell.
  const shown = () =>
    world.all("SELECT id FROM report_summaries").flatMap(({ id }) => {
      try {
        world.store.getReportPresentation(id);
        return [id];
      } catch {
        return [];
      }
    });
  const review = () =>
    world.store
      .listKnowledgePages({ projectId })
      .items.filter((p) => p.needsReview)
      .map((p) => p.id);
  const victim = pick(sessions.filter((session) => session.voided_at === null));
  if (victim) {
    const before = shown();
    const reviewed = review();
    const reports = candidates(world.db, victim.id, "report");
    const pages = candidates(world.db, victim.id, "knowledge_page");
    world.voided(victim.id);
    const after = new Set(shown());
    same(
      "void, reports",
      reports.filter((id) => before.includes(id)),
      before.filter((id) => !after.has(id)),
      {},
    );
    count("void, report candidates that were not shown anyway", reports.filter((id) => !before.includes(id)).length);
    const marked = review().filter((id) => !reviewed.includes(id));
    same(
      "void, pages newly to review",
      pages.filter((id) => marked.includes(id)),
      marked,
      {},
    );
    const quiet = pages.filter((id) => !marked.includes(id) && !reviewed.includes(id));
    count("void, page candidates today marks for no review", quiet.length);
    if (random() < 0.7) world.voided(victim.id, false);
  }

  // The items today's patterns match, out of the pending ones of readable Sessions.
  const pending = world.all(
    `SELECT i.id, i.text FROM outstanding_items AS i JOIN sessions AS s ON s.id = i.source_session_id
     WHERE i.project_id = ? AND i.status = 'pending' AND s.voided_at IS NULL`,
    projectId,
  );
  const live = new Set(pending.map(({ id }) => id));
  for (const asked of ASKED) {
    const spans = issueSpansIn(asked);
    const keys = new Set(spans.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i)));
    const found = [...keys].flatMap((n) => candidates(world.db, issueKey(projectId, n), "outstanding_item", 3));
    const ours = [...new Set(found)].filter((id) => live.has(id));
    const duplicates = pending.filter(({ text }) => spansOverlap(spans, issueSpansIn(text))).map(({ id }) => id);
    same("items, possibleDuplicateOf", ours, duplicates, { asked });
    const wanted = identifiersIn(asked);
    const done = pending.filter(({ text }) => sharesIdentifier(text, wanted)).map(({ id }) => id);
    same(`items, possiblyDone for ${asked}`, ours, done, {});
    // The rebuilt set above is what the product itself counts.
    const { total } = world.store.outstandingItems.relatedPending({ projectId, identifierText: asked });
    if (total !== done.length) count("items: the product counts another total");
  }
}

for (let seed = part; seed <= 24; seed += parts) {
  const random = randomOf(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const world = new World();
  for (let step = 0; step < 60; step += 1) {
    const live = world.all("SELECT id FROM sessions WHERE voided_at IS NULL ORDER BY rowid").map((row) => row.id);
    const roll = random();
    const item = pick(world.all("SELECT id FROM outstanding_items ORDER BY rowid"));
    if (roll < 0.35 || live.length < 3)
      world.session(
        "alpha",
        TEXTS.filter(() => random() < 0.3),
      );
    else if (roll < 0.6)
      world.page("alpha", pick(["one", "two", "three", "four"]), [
        ["Rules", [pick(live)]],
        ["Scope", [pick(live)]],
      ]);
    else if (roll < 0.75)
      world.report(
        "alpha",
        live.filter(() => random() < 0.3),
      );
    else if (roll < 0.85 && item) world.store.updateOutstandingItemStatus(item.id, pick(["pending", "completed"]));
    else if (roll < 0.9) world.deleteSession(pick(live));
    if (step % 6 === 5) compare(world, random);
  }
  world.close();
}
console.log(JSON.stringify({ counts, examples }, null, 1));
