// The reference set computed from the fact rows alone, with plain loops. Nothing here calls a product derivation.
// Rule: the edges are the union, over every owner row, of f(that row); (srcType, srcId) names the row.
const REPORT_BLOCKS = ["themes", "highlights", "verification", "comparison", "risks", "decisions", "next_steps"];
const MAX_RANGE_WIDTH = 50;

const isId = (value) => typeof value === "string" && value !== "";
const isDigit = (char) => char !== undefined && char >= "0" && char <= "9";
const isWord = (char) => char !== undefined && /[A-Za-z0-9_]/.test(char);

/** A JSON list; anything else (NULL, damaged JSON, another type) is an empty one. */
function listOf(json) {
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

const idsOf = (list) => (Array.isArray(list) ? list.filter(isId) : []);

/** The 1 to 7 digits at `at`, ended by a non-word character. */
function numberAt(text, at) {
  let end = at;
  while (isDigit(text[end])) end += 1;
  return end > at && end - at <= 7 && !isWord(text[end]) ? { number: Number(text.slice(at, end)), end } : undefined;
}

const opensNumber = (text, at) => text[at] === "#" && !isWord(text[at - 1]) && text[at - 1] !== "&";
const isVersion = (text, end) => text[end] === "." && isDigit(text[end + 1]);

/** `#571`, `#0571`, `/issues/571`, `/pull/571` and every number of `#571-#574`, as `#571`. */
export function issuesIn(text) {
  const found = new Set();
  for (let at = 0; at < text.length; at += 1) {
    const path = ["/issues/", "/pull/"].find((prefix) => text.startsWith(prefix, at));
    if (path) {
      const url = numberAt(text, at + path.length);
      if (url) found.add(url.number);
    }
    if (!opensNumber(text, at)) continue;
    const first = numberAt(text, at + 1);
    if (!first) continue;
    if (!isVersion(text, first.end)) found.add(first.number);
    let next = first.end;
    while (/\s/.test(text[next] ?? "")) next += 1;
    if (!"-–—~～".includes(text[next] ?? "?")) continue;
    next += 1;
    while (/\s/.test(text[next] ?? "")) next += 1;
    const last = text[next] === "#" ? numberAt(text, next + 1) : undefined;
    if (!last || isVersion(text, last.end) || last.number - first.number > MAX_RANGE_WIDTH) continue;
    for (let number = first.number; number <= last.number; number += 1) found.add(number);
  }
  return [...found].map((number) => `#${number}`);
}

export function edgesOf(facts) {
  const edges = new Map();
  const add = (srcType, srcId, projectId, role, slot, dstType, dstId) => {
    if (!isId(dstId)) return;
    const edge = { srcType, srcId, role, slot, dstType, dstId, projectId };
    edges.set(edgeKey(edge), edge);
  };
  // A link row has no project_id, so its edges have none. `link_from_*` points at the end the link starts from.
  for (const row of facts.session_links)
    if (row.removed_at === null) {
      const relation = row.relation === "continues" ? "continues" : "related";
      add("session_link", row.id, null, `link_from_${relation}`, "", "session", row.session_id);
      add("session_link", row.id, null, `link_to_${relation}`, "", "session", row.related_session_id);
    }
  for (const row of facts.knowledge) {
    add("knowledge", row.id, row.project_id, "source", "", "session", row.session_id);
    add("knowledge", row.id, row.project_id, "supersedes", "", "knowledge", row.supersedes_id);
    add("knowledge", row.id, row.project_id, "knowledge_confirmer", "", "session", row.last_confirmed_session_id);
  }
  for (const row of facts.knowledge_pages)
    listOf(row.sections_json).forEach((section, index) => {
      for (const id of idsOf(section?.sourceSessionIds))
        add("knowledge_page", row.id, row.project_id, "section_source", String(index), "session", id);
    });
  for (const row of facts.report_summaries) {
    for (const id of idsOf(listOf(row.source_session_ids_json)))
      add("report", row.id, row.project_id, "summary_source", "", "session", id);
    for (const section of REPORT_BLOCKS)
      listOf(row[`${section}_json`]).forEach((block, index) => {
        for (const id of idsOf(block?.sourceSessionIds))
          add("report", row.id, row.project_id, "section_source", `${section}:${index}`, "session", id);
      });
  }
  for (const row of facts.knowledge_candidates)
    add("candidate", row.id, row.project_id, "candidate_source", "", "session", row.session_id);
  for (const row of facts.knowledge_feedback)
    if (row.reversed_at === null)
      add("feedback", row.id, row.project_id, "feedback_evidence", "", "session", row.session_id);
  for (const row of facts.outstanding_items) {
    add("outstanding_item", row.id, row.project_id, "source", "", "session", row.source_session_id);
    for (const issue of issuesIn(row.text))
      add("outstanding_item", row.id, row.project_id, "issue", "", "issue", issue);
  }
  // One event row says that its actor closed the item then; whether the item is still closed is on other rows. A web
  // edit records a Session as actor too, but it is a person's decision (outstanding-item-service.ts, CLOSED_BY_SQL).
  for (const row of facts.outstanding_item_events)
    if (row.to_status !== "pending" && row.source === "agent")
      add("item_event", row.id, row.project_id, "item_closer", "", "session", row.actor_session_id);
  for (const row of facts.outstanding_cleanup_proposal_evidence)
    add("cleanup_evidence", row.id, row.project_id, "cleanup_evidence", "", "session", row.session_id);
  return [...edges.values()];
}

export function edgeKey(edge) {
  return JSON.stringify([edge.srcType, edge.srcId, edge.role, edge.slot, edge.dstType, edge.dstId]);
}

/**
 * What `refsTo` answers for one target with no page limit: one item per (role, source), in that order. An issue is
 * (projectId, `#N`), so its target names the project too.
 */
export function refsToOf(facts, edges, { dstType, dstId, projectId: scope }) {
  const hits = edges.filter(
    (edge) => edge.dstType === dstType && edge.dstId === dstId && (dstType !== "issue" || edge.projectId === scope),
  );
  const table = { session: facts.sessions, knowledge: facts.knowledge }[dstType];
  const row = table?.find((candidate) => candidate.id === dstId);
  const state = !table
    ? "external"
    : !row
      ? "missing"
      : row.voided_at || row.status === "archived"
        ? "inactive"
        : "live";
  const items = new Map();
  for (const { role, srcType, srcId, projectId, slot } of hits) {
    const key = JSON.stringify([role, srcType, srcId]);
    const crossProject = Boolean(row) && projectId !== null && projectId !== row.project_id;
    if (!items.has(key)) items.set(key, { role, srcType, srcId, projectId, crossProject, slots: [] });
    items.get(key).slots.push(slot);
  }
  for (const item of items.values()) item.slots.sort();
  return {
    target: state,
    totals: {
      edges: hits.length,
      references: items.size,
      sources: new Set(hits.map((edge) => JSON.stringify([edge.srcType, edge.srcId]))).size,
    },
    items: [...items.entries()].sort(([left], [right]) => (left < right ? -1 : 1)).map(([, item]) => item),
  };
}
