// Seeded random histories over the product's own writes, with damage by SQL, resets, version upgrades and reopening.
import { Buffer } from "node:buffer";
import { resetProjection } from "../../../packages/storage/dist/projector/projector.js";
import { recordRefs } from "./projection.mjs";
import { World } from "./world.mjs";

/** mulberry32: the same seed gives the same choices on every machine. */
export function randomOf(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const PROJECTS = ["alpha", "alpha", "alpha", "beta", "c#1"];
const TEXTS = [
  "Close #571",
  "Read #0571 and #571",
  "Range #3-#6",
  "Range #10 – #12, then #11",
  "Wide #100-#151",
  "Just fits #100-#150",
  "Backwards #9-#4",
  "Chain #1-#3-#5",
  "See /pull/6 and https://example.test/x/issues/571",
  "`#7` in code, a#8 not, &#9; not, #10.5 not",
  "Version 1.7.36",
  "Plain",
];
const DAMAGED = [
  "",
  "[{",
  "null",
  "{}",
  "3",
  "[]",
  "[null]",
  "[3]",
  '[""]',
  '["{S}"]',
  '["{S}",4,"{T}"," {S} "]',
  '["\\ud800"]',
  '["\\ud800","\\ud801","{S}"]',
  '[{"sourceSessionIds":["{S}"]},{"heading":"x"}]',
  '[{"sourceSessionIds":["{S}","","{T}",null]},{"sourceSessionIds":{}}]',
  '[{"sourceSessionIds":["\\ud800","\\ufffd"]}]',
];

export function runHistory({
  seed,
  steps,
  definitionOf = (version) => recordRefs({ version }),
  framework,
  schema,
  stats = {},
}) {
  const random = randomOf(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const some = (list, share) => list.filter(() => random() < share);
  let version = 1;
  const world = new World({ definition: definitionOf(version), framework, schema });
  const peer = new World({ definition: definitionOf(version), framework, schema, roots: world.roots });
  let at = world;
  const idsOf = (table, where = "1", ...values) =>
    at.all(`SELECT id FROM ${table} WHERE ${where} ORDER BY rowid`, ...values).map((row) => row.id);
  const row = (table, where, ...values) => pick(idsOf(table, where, ...values));
  const live = (name) => idsOf("sessions", "voided_at IS NULL AND project_id = ?", at.project(name).id);
  const files = [];

  const WRITES = {
    session: [10, () => at.session(pick(PROJECTS), some(TEXTS, 0.25))],
    finalizeResolving: [
      3,
      () => {
        const project = pick(PROJECTS);
        const item = row("outstanding_items", "status = 'pending' AND project_id = ?", at.project(project).id);
        if (!item) return false;
        return at.session(project, [], { resolvedOutstandingItemIds: [item] });
      },
    ],
    nextSteps: [
      6,
      () => {
        const id = row("sessions");
        return id && at.nextSteps(id, some(TEXTS, 0.3)).includes("updated");
      },
    ],
    itemStatus: [
      10,
      () => {
        const id = row("outstanding_items");
        return id && at.store.updateOutstandingItemStatus(id, pick(["pending", "pending", "completed", "not_needed"]));
      },
    ],
    itemBatch: [
      3,
      () => {
        const itemIds = some(idsOf("outstanding_items", "project_id = ?", at.project("alpha").id), 0.3).slice(0, 20);
        const status = pick(["pending", "completed"]);
        return itemIds.length > 0 && at.store.batchUpdateOutstandingItemStatus({ itemIds, status });
      },
    ],
    cleanup: [
      2,
      () => {
        const { id: projectId } = at.project("alpha");
        const asked = at.store.createOutstandingCleanupRequest({ projectId, idempotencyKey: at.key("cleanup") });
        const requestId = asked.request?.id;
        if (!requestId) return false;
        const context = at.store.getOutstandingCleanupContext({ requestId });
        const item = context.items?.find((each) => !each.examined && !each.stale);
        const evidence = context.sessions?.find((each) => each.id !== item?.sourceSessionId);
        if (!item) return at.store.cancelOutstandingCleanupRequest(requestId) && false;
        const verdict = {
          itemId: item.id,
          status: "completed",
          reason: "Synthetic.",
          evidenceSessionIds: [evidence?.id],
        };
        const result = at.store.submitOutstandingCleanupProposals({
          requestId,
          idempotencyKey: at.key("submit"),
          examinedItemIds: [item.id],
          proposals: evidence ? [verdict] : [],
        });
        at.store.cancelOutstandingCleanupRequest(requestId);
        return result.outcome !== "rejected";
      },
    ],
    page: [
      10,
      () => {
        const project = pick(PROJECTS);
        const sessions = live(project);
        if (sessions.length === 0) return false;
        const lists = ["Rules", "Scope", "Other"]
          .slice(0, 1 + Math.floor(random() * 3))
          .map((heading) => [heading, [...new Set([pick(sessions), pick(sessions)])]]);
        return at.page(project, pick(["one", "two", "three"]), lists, pick(["sections", "upsertSections"]));
      },
    ],
    pageRequest: [
      2,
      () => {
        const { root_path: projectRoot } = at.project("alpha");
        return at.store.requestKnowledgePageUpdate({
          projectRoot,
          slug: pick(["one", "four"]),
          title: "T",
          question: "Q?",
        });
      },
    ],
    pageRestore: [
      3,
      () => {
        const page = pick(at.all("SELECT page_id, sections_json FROM knowledge_page_versions ORDER BY rowid"));
        if (!page) return false;
        const sections = JSON.parse(page.sections_json).map(({ heading, content, sourceSessionIds }) => ({
          heading,
          content,
          sourceSessionIds,
        }));
        return at.store.updateKnowledgePage({ pageId: page.page_id, sections }).outcome === "knowledge_page_updated";
      },
    ],
    pageDelete: [
      2,
      () => {
        const id = row("knowledge_pages");
        return id && at.store.deleteKnowledgePage(id);
      },
    ],
    report: [
      8,
      () => {
        const project = pick([undefined, "alpha", "beta"]);
        const sessions = project ? live(project) : [...live("alpha"), ...live("beta")];
        return at.report(project, some(sessions, 0.4));
      },
    ],
    reportDelete: [
      2,
      () => {
        const id = row("report_summaries");
        return id && at.store.deleteReportSummary(id);
      },
    ],
    requestDelete: [
      1,
      () => {
        const id = row("report_synthesis_requests");
        return id && at.run("DELETE FROM report_synthesis_requests WHERE id = ?", id).changes;
      },
    ],
    void: [
      5,
      () => {
        const id = row("sessions");
        return id && at.voided(id, random() < 0.5);
      },
    ],
    sessionTitle: [
      2,
      () => {
        const sessionId = row("sessions");
        return sessionId && at.store.updateSessionTitle({ sessionId, title: at.key("Title") });
      },
    ],
    sessionDelete: [
      2,
      () => {
        const id = row("sessions");
        return id && at.deleteSession(id);
      },
    ],
    projectDelete: [
      0.3,
      () => {
        const name = pick(["beta", "c#1"]);
        return at.store.deleteProject(at.project(name).id, name);
      },
    ],
    projectDeleteSql: [0.2, () => at.run("DELETE FROM projects WHERE id = ?", at.project("beta").id).changes],
    export: [2, () => files.push(at.exported(pick(["alpha", "beta"])))],
    import: [
      3,
      () => {
        if (files.length === 0) return false;
        const bundle = JSON.parse(JSON.stringify(pick(files)));
        // A page can come without the Sessions it cites, which a later file brings.
        if (random() < 0.4) {
          for (const table of Object.keys(bundle.tables))
            if (!["projects", "knowledge_pages", "knowledge_page_versions"].includes(table)) bundle.tables[table] = [];
        }
        return at.imported(bundle);
      },
    ],
    sqlPage: [
      3,
      () => {
        const id = row("knowledge_pages");
        return id && at.run("UPDATE knowledge_pages SET sections_json = ? WHERE id = ?", damaged(), id).changes;
      },
    ],
    sqlReport: [
      3,
      () => {
        const id = row("report_summaries");
        return (
          id && at.run("UPDATE report_summaries SET source_session_ids_json = ? WHERE id = ?", damaged(), id).changes
        );
      },
    ],
    sqlText: [
      2,
      () => {
        const id = row("outstanding_items");
        const text = pick([
          ...TEXTS,
          "x".repeat(1_048_572) + " #42",
          "x".repeat(1_048_573) + " #42",
          Buffer.from("#5"),
        ]);
        return id && at.run("UPDATE outstanding_items SET text = ? WHERE id = ?", text, id).changes;
      },
    ],
    sqlSameId: [
      1,
      () => {
        const [page, report] = [row("knowledge_pages"), row("report_summaries")];
        if (!page || !report || at.get("SELECT 1 FROM report_presentations WHERE summary_id = ?", report)) return false;
        if (at.get("SELECT 1 FROM report_summaries WHERE id = ?", page)) return false;
        return at.run("UPDATE report_summaries SET id = ? WHERE id = ?", page, report).changes;
      },
    ],
  };
  function damaged() {
    const text = pick(DAMAGED);
    return text.replaceAll("{S}", row("sessions") ?? "gone").replaceAll("{T}", row("sessions") ?? "gone");
  }

  const total = Object.values(WRITES).reduce((sum, [weight]) => sum + weight, 0);
  const choose = () => {
    let left = random() * total;
    return Object.entries(WRITES).find(([, [weight]]) => (left -= weight) < 0);
  };
  const count = (name) => (stats[name] = (stats[name] ?? 0) + 1);
  const verify = (step) => {
    if (!at.current) return undefined;
    count("compared");
    const found = at.difference();
    return found && { seed, step, ...found };
  };

  let last = "start";
  try {
    for (let step = 0; step < steps; step += 1) {
      at = random() < 0.8 ? world : peer;
      const [name, [, write]] = choose();
      last = name;
      let done = false;
      try {
        done = Boolean(write());
      } catch (error) {
        // The product refuses many random writes, and damaged rows stop some of its readers: neither is ours.
        if (/slice|projection/i.test(String(error.message))) throw error;
        count(`refused ${name}`);
      }
      if (done) count(name);
      count("steps");
      const roll = random();
      if (roll < 0.25) at.slice("changes", 1 + Math.floor(random() * 4));
      else if (roll < 0.4) at.slice("walk", 1 + Math.floor(random() * 4));
      else if (roll < 0.55) at.drain(1 + Math.floor(random() * 30));
      else if (roll < 0.57) {
        count("reset");
        resetProjection(at.db, at.definition);
      } else if (roll < 0.575) {
        count("upgrade");
        version += 1;
        for (const each of [world, peer]) each.definition = definitionOf(version);
      } else if (roll < 0.585) {
        count("reopen");
        at.reopen();
      }
      const found = verify(step);
      if (found) return { ...found, last };
    }
    for (at of [world, peer]) {
      at.drain(7);
      const found = verify(steps);
      if (found) return { ...found, last: "end" };
      // The whole history once more: every owner is queued again, and nothing is written.
      const again = at.refWrites(() => {
        for (const table of ["knowledge_pages", "report_summaries", "outstanding_items"])
          at.run(`UPDATE ${table} SET id = id`);
      });
      if (again !== 0) return { seed, step: steps, last: "again", rewritten: again };
    }
    return undefined;
  } catch (error) {
    return { seed, last, threw: error.message };
  } finally {
    peer.close();
    world.close();
  }
}
