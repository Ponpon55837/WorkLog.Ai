// Shared by the runners of the emptied references: two computers with one project, files both ways until nothing is
// written, and what a row says there, read from the tables themselves.
import { mkdirSync } from "node:fs";
import { expect, finalize } from "../p40-version-trigger/lib.mjs";
import { exported, imported } from "./history.mjs";
import { openStore } from "./product.mjs";
import { convertOldRecords, rules } from "./rules.mjs";

const { structuredClone } = globalThis;

export const mode = () => (rules.off ? "now" : "rules");

/** A second computer that starts from a file of the first, in the same folder. */
export function join2(history, first, name) {
  const second = history.computer(name, first.root);
  imported(second, exported(first));
  second.projectId = first.projectId;
  second.store.updateProject(first.projectId, { status: "tracked" });
  return second;
}
export function reopen(history, machine, as) {
  machine.store.close();
  machine.store = openStore(machine.file, as);
  if (!history.open.includes(machine)) history.open.push(machine);
}
/** Files both ways until neither import would write. Returns the rounds it took, or Infinity. */
export function settle(a, b, limit = 6) {
  const quiet = (from, to) => {
    const bundle = exported(from);
    const preview = expect(
      to.store.previewProjectDataImport({ bundle, strategy: "newer-wins" }),
      "project_data_import_preview",
    );
    if (preview.writesData) imported(to, bundle);
    return !preview.writesData;
  };
  for (let round = 0; round <= limit; round += 1) {
    const both = [quiet(a, b), quiet(b, a)];
    if (both[0] && both[1]) return round;
  }
  return Infinity;
}
/** One reference of a row: what its column has, and what the row says (the column, else the entry). */
export function said(machine, table, id, column = "session_id", second = undefined) {
  const row = machine.store.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
  if (!row) return { column: "no row", logical: "no row" };
  const entry = rules.off
    ? undefined
    : machine.store.db
        .prepare("SELECT value, at FROM cleared_refs WHERE tbl = ? AND id = ? AND col = ?")
        .get(table, id, column);
  const text = (value, at) => (value || at ? [value ?? "by hand", at].filter(Boolean).join(" @ ") : "empty");
  const has = text(row[column], second && row[second]);
  return { column: has, logical: has === "empty" && entry ? text(entry.value, second && entry.at) : has };
}
export const confirmation = (machine, id) =>
  said(machine, "knowledge", id, "last_confirmed_session_id", "last_confirmed_at");

const later = () => {
  // Two writes of one millisecond would tie; a person cannot make them.
  const until = Date.now() + 2;
  while (Date.now() < until);
};
export function confirmBySession(machine, key, knowledgeId) {
  later();
  const session = finalize(machine, key, { appliedKnowledgeIds: [knowledgeId] });
  return {
    id: session.id,
    at: machine.store.db.prepare("SELECT last_confirmed_at AS at FROM knowledge WHERE id = ?").get(knowledgeId).at,
  };
}
export function confirmByHand(machine, knowledgeId) {
  later();
  const { knowledge } = expect(
    machine.store.updateKnowledge({ projectRoot: machine.root, knowledgeId, confirm: true }, "user"),
    "knowledge_updated",
  );
  return knowledge.lastConfirmedAt;
}
export function withdraw(machine, knowledgeId, since) {
  later();
  if (!machine.store.knowledgeService.withdrawConfirmation(machine.projectId, knowledgeId, since)?.withdrawn)
    throw new Error("The confirmation was not withdrawn.");
}
export function edit(machine, knowledgeId, body) {
  later();
  expect(machine.store.updateKnowledge({ projectRoot: machine.root, knowledgeId, body }, "user"), "knowledge_updated");
}
export function deleteSession(machine, id) {
  expect(machine.store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." }), "session_void_updated");
  expect(machine.store.deleteSession(id), "session_deleted");
}
export const prepareFolder = (root) => mkdirSync(root, { recursive: true });
/** What an upgrade can still find of references emptied before it: nothing is written; the next file fills them. */
export function upgrade({ store }) {
  convertOldRecords(store.db);
}

const NOW = "2026-09-24T11:00:00.000Z";
function insert(db, table, values) {
  const columns = Object.keys(values);
  db.prepare(`INSERT INTO ${table} (${columns}) VALUES (${columns.map(() => "?")})`).run(...Object.values(values));
}
/** A project where every reference of the list names a row: { "table.column": { id, names } }. */
export function everyReference(history) {
  const machine = history.register(history.computer("every"));
  const { db } = machine.store;
  const projectId = machine.projectId;
  const s = history.session(machine, "origin").id;
  const old = history.knowledge(machine, "old rule").id;
  const k = history.knowledge(machine, "rule", { sessionId: s, supersedesId: old }).id;
  const c = confirmBySession(machine, "confirms", k);
  const decided = history.session(machine, "decides").id;
  const decision = db.prepare("SELECT id FROM session_decisions WHERE session_id = ?").get(decided).id;
  db.prepare(
    "UPDATE session_decisions SET review_status = 'promoted', reviewed_at = ?, knowledge_id = ? WHERE id = ?",
  ).run(NOW, k, decision);
  insert(db, "knowledge_candidate_requests", {
    id: "fictional-candidates",
    project_id: projectId,
    status: "completed",
    requested_at: NOW,
    completed_at: NOW,
    source_session_ids_json: "[]",
    candidate_count: 1,
  });
  insert(db, "knowledge_candidates", {
    id: "fictional-candidate",
    request_id: "fictional-candidates",
    project_id: projectId,
    session_id: s,
    kind: "gotcha",
    title: "Fictional",
    body: "Fictional.",
    rationale: "Fictional.",
    status: "accepted",
    knowledge_id: k,
    created_at: NOW,
    decided_at: NOW,
  });
  insert(db, "agent_review_requests", {
    id: "fictional-review",
    project_id: projectId,
    idempotency_key: "review",
    status: "completed",
    requested_at: NOW,
    completed_at: NOW,
    item_count: 1,
    omitted_count: 0,
  });
  insert(db, "agent_review_request_items", {
    id: "fictional-item",
    request_id: "fictional-review",
    project_id: projectId,
    item_kind: "knowledge",
    item_id: k,
    position: 0,
    fingerprint: "c".repeat(64),
    verdict: "confirm",
    outcome: "applied",
    reason: "Fictional.",
    knowledge_id: k,
    decided_at: NOW,
    decision_sequence: 1,
  });
  const slug = "architecture";
  expect(
    machine.store.requestKnowledgePageUpdate({ projectRoot: machine.root, slug }),
    "knowledge_page_update_requested",
  );
  const { reviewToken } = expect(
    machine.store.getKnowledgePageContext({ projectRoot: machine.root, slug }),
    "knowledge_page_context",
  );
  expect(
    machine.store.saveKnowledgePage({
      projectRoot: machine.root,
      slug,
      idempotencyKey: "page",
      reviewToken,
      sections: [{ heading: "Notes", content: "Fictional.", sourceSessionIds: [c.id] }],
    }),
    "knowledge_page_saved",
  );
  // The label is set by a second write that names the last Session it read.
  const read = history.session(machine, "read later").id;
  const next = expect(
    machine.store.getKnowledgePageContext({ projectRoot: machine.root, slug }),
    "knowledge_page_context",
  );
  expect(
    machine.store.saveKnowledgePage({
      projectRoot: machine.root,
      slug,
      idempotencyKey: "page-2",
      reviewToken: next.reviewToken,
      checkedThroughSessionId: read,
      upsertSections: [{ heading: "Notes", content: "Fictional, again.", sourceSessionIds: [c.id] }],
    }),
    "knowledge_page_saved",
  );
  const page = db
    .prepare("SELECT id, checked_through_session_id AS checked FROM knowledge_pages WHERE slug = ?")
    .get(slug);
  if (!page.checked) throw new Error("The page has no checked Session.");
  return {
    machine,
    rows: {
      "knowledge.session_id": { id: k, names: s },
      "knowledge.last_confirmed_session_id": { id: k, names: c.id },
      "knowledge.supersedes_id": { id: k, names: old },
      "knowledge_candidates.session_id": { id: "fictional-candidate", names: s },
      "knowledge_candidates.knowledge_id": { id: "fictional-candidate", names: k },
      "session_decisions.knowledge_id": { id: decision, names: k },
      "agent_review_request_items.knowledge_id": { id: "fictional-item", names: k },
      "knowledge_pages.checked_through_session_id": { id: page.id, names: page.checked },
    },
  };
}
/** The tables of a file without one row and without everything that is part of it, except `keep`. */
export function withoutRow(tables, table, id, keep) {
  const out = structuredClone(tables);
  out[table] = out[table].filter((row) => row.id !== id);
  const column = table === "sessions" ? ["session_id", "source_session_id", "related_session_id"] : ["knowledge_id"];
  for (const [name, rows] of Object.entries(out)) {
    // These name the row and stand without it.
    if (
      [
        "knowledge",
        "knowledge_candidates",
        "knowledge_pages",
        "session_decisions",
        "agent_review_request_items",
      ].includes(name) &&
      !(name === "session_decisions" && table === "sessions")
    )
      continue;
    out[name] = rows.filter((row) => `${name} ${row.id}` === keep || !column.some((c) => row[c] === id));
  }
  const items = new Set(out.outstanding_items.map((row) => row.id));
  out.outstanding_item_events = out.outstanding_item_events.filter((row) => items.has(row.item_id));
  return out;
}
