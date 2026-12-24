// The answers, computed from the stored rows with plain loops. Nothing here calls a product read, a projection or the
// search index. `without` drops one rule by name: that is how the wrong versions are made.

const list = (json) => {
  try {
    const value = JSON.parse(json ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
};
const holds = (text, query) => String(text).toLowerCase().includes(query.toLowerCase());
const byName = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const newestFirst = (left, right) =>
  byName(right.completed_at, left.completed_at) || Number(right.walk_seq) - Number(left.walk_seq);

const trackedIds = (facts) =>
  new Set(facts.projects.filter((project) => project.status === "tracked").map((project) => project.id));
const verificationOf = (session) => JSON.parse(session.verification_json ?? "{}");

/** The live Sessions of tracked projects; `without` "voided" or "tracked" keeps the ones that rule leaves out. */
function liveSessions(facts, without) {
  const tracked = trackedIds(facts);
  return facts.sessions.filter(
    (session) =>
      (without === "voided" || session.voided_at === null) &&
      (without === "tracked" || tracked.has(session.project_id)),
  );
}

const directoryOf = (file) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".");

/**
 * Sessions that changed `path`, or with `directory` a file directly in it, newest first and once each. Broad ones (over 20 files) belong to the
 * history, not to a hotspot.
 */
export function sessionsOfPath(facts, { projectId, path, from, to, broad = true, directory = false }, without) {
  const within = (file) =>
    !directory
      ? file === path
      : without === "direct"
        ? file.startsWith(`${path}/`)
        : directoryOf(file) === path;
  return liveSessions(facts, without)
    .filter((session) => without === "project" || session.project_id === projectId)
    .filter((session) => list(session.changed_files_json).some(within))
    .filter((session) => broad || without === "broad" || list(session.changed_files_json).length <= 20)
    .filter((session) => {
      const day = session.completed_at.slice(0, 10);
      return without === "range" || ((!from || day >= from) && (!to || day <= to));
    })
    .sort(newestFirst);
}

export const statusOf = (session) => verificationOf(session).status ?? "not_supplied";

/** Shortest path over the recorded relations: Session-Session links, Session-file, Session-project. */
export function pathBetween(facts, { from, to }, without) {
  const sessions = new Map(liveSessions(facts, without).map((session) => [session.id, session]));
  const next = new Map();
  const join = (left, right) => {
    for (const [a, b] of [
      [left, right],
      [right, left],
    ])
      next.set(a, [...(next.get(a) ?? []), b]);
  };
  for (const session of sessions.values()) {
    join(`session:${session.id}`, `project:${session.project_id}`);
    for (const file of list(session.changed_files_json))
      join(`session:${session.id}`, `file:${session.project_id}:${file}`);
  }
  for (const link of facts.session_links)
    if (link.removed_at === null && sessions.has(link.session_id) && sessions.has(link.related_session_id))
      join(`session:${link.session_id}`, `session:${link.related_session_id}`);
  const seen = new Map([[from, [from]]]);
  for (const node of seen.keys())
    for (const other of next.get(node) ?? []) if (!seen.has(other)) seen.set(other, [...seen.get(node), other]);
  return next.has(from) ? seen.get(to) : undefined;
}

const REPORT_SECTIONS = ["themes", "highlights", "verification", "comparison", "risks", "decisions", "next_steps"];
const blocksOf = (report) =>
  REPORT_SECTIONS.flatMap((section) =>
    list(report[`${section}_json`]).map((block, index) => ({
      slot: `${section === "next_steps" ? "nextSteps" : section}:${index}`,
      sources: block.sourceSessionIds,
    })),
  );

/** A report can be shown when it and every source it lists are live, tracked and of its project. */
export function presentable(facts, report) {
  const live = new Map(liveSessions(facts).map((session) => [session.id, session]));
  return (
    (report.project_id === null || trackedIds(facts).has(report.project_id)) &&
    list(report.source_session_ids_json).every((id) => {
      const session = live.get(id);
      return session && (report.project_id === null || session.project_id === report.project_id);
    })
  );
}

/** No later report covers the same project, period, dates and calendar. */
function current(facts, report) {
  const group = (row) =>
    JSON.stringify([row.project_id, row.period, row.range_from, row.range_to, row.calendar_key ?? null]);
  return !facts.report_summaries.some(
    (other) => group(other) === group(report) && other.created_at > report.created_at,
  );
}

/** What voiding a Session touches: current pages that cite it, once each, and current reports that stop showing. */
export function impactOf(facts, sessionId, without) {
  const session = facts.sessions.find((row) => row.id === sessionId);
  // Voiding is refused outside tracked projects, and a read there finds nothing: there is no impact to tell.
  if (!session || !trackedIds(facts).has(session.project_id)) return undefined;
  const pages = facts.knowledge_pages
    .filter((page) => page.project_id === session.project_id && page.version > 0)
    .map((page) => ({
      id: page.id,
      headings: list(page.sections_json)
        .filter((section) => section.sourceSessionIds.includes(sessionId))
        .map((section) => section.heading),
    }))
    .filter((page) => page.headings.length > 0);
  const reports = facts.report_summaries
    .filter((report) => list(report.source_session_ids_json).includes(sessionId))
    .filter((report) => without === "current" || current(facts, report))
    .filter((report) => without === "presentable" || presentable(facts, report))
    .map((report) => report.id);
  return { pages, reports };
}

/**
 * The sources of a report whose content changed since the Agent began to read, and the blocks that cite them; undefined
 * when the report cannot be shown. `restored` tells of a source voided and restored since: no rule is decided for it.
 */
export function changedSources(facts, reportId, without) {
  const report = facts.report_summaries.find((row) => row.id === reportId);
  if (!report || (without !== "presentable" && !presentable(facts, report))) return undefined;
  const request = facts.report_synthesis_requests.find((row) => row.id === report.request_id);
  const since = without === "start" ? report.created_at : (request.started_at ?? request.requested_at);
  const listed = list(report.source_session_ids_json);
  const sources = facts.sessions
    .filter((session) => without === "cited" || listed.includes(session.id))
    .filter((session) => {
      const changed = without === "content" ? session.updated_at : session.content_updated_at;
      return (changed ?? session.updated_at) > since;
    })
    .map((session) => session.id);
  return {
    sources,
    slots: blocksOf(report)
      .filter((block) => without === "slot" || block.sources.some((id) => sources.includes(id)))
      .map((block) => block.slot),
    restored: facts.void_audit.some((event) => listed.includes(event.target_id) && event.occurred_at > since),
  };
}

/** The sections of a page that cite a source whose content changed since the page was read, and those sources. */
export function changedPageSources(facts, pageId) {
  const page = facts.knowledge_pages.find((row) => row.id === pageId);
  const changed = new Set(
    facts.sessions.filter((session) => session.content_updated_at > page.sourced_through).map((session) => session.id),
  );
  const marked = list(page.sections_json)
    .map(({ heading, sourceSessionIds }) => ({ heading, sources: sourceSessionIds.filter((id) => changed.has(id)) }))
    .filter((section) => section.sources.length > 0);
  return {
    sources: [...new Set(marked.flatMap((section) => section.sources))],
    headings: marked.map((section) => section.heading),
  };
}

/** Live Sessions whose own text holds the query; `gaps` is `verification.gaps`, the rest is what a search reads today. */
export function sessionsHolding(facts, query, without) {
  const events = Map.groupBy(facts.work_events, (event) => event.session_id);
  return liveSessions(facts, without)
    .filter((session) =>
      [
        session.title,
        session.summary,
        ...Object.values(JSON.parse(session.work_summary_json ?? "{}")).flat(),
        ...list(session.changed_files_json),
        ...(events.get(session.id) ?? []).map((event) => event.summary),
        ...(without === "gaps" ? [] : (verificationOf(session).gaps ?? [])),
      ].some((text) => holds(text, query)),
    )
    .map((session) => session.id);
}

const EVIDENCE_EVENTS = new Set(["verification", "note", "closing"]);

/** Every event of a project's completed Sessions in the days that can be evidence and holds the query. */
export function eventsHolding(facts, { projectId, from, to, query }, without) {
  const sessions = new Set(
    liveSessions(facts, without)
      .filter((session) => without === "project" || session.project_id === projectId)
      .filter((session) => statusOf(session) !== "in_progress")
      .filter((session) => session.completed_at.slice(0, 10) >= from && session.completed_at.slice(0, 10) <= to)
      .map((session) => session.id),
  );
  const eligible = facts.work_events
    .filter((event) => sessions.has(event.session_id) && EVIDENCE_EVENTS.has(event.type))
    .sort((left, right) => byName(left.occurred_at, right.occurred_at) || byName(left.id, right.id));
  const kept =
    without === "later events"
      ? [...Map.groupBy(eligible, (event) => event.session_id).values()].map((events) => events[0])
      : without === "earlier events"
        ? [...Map.groupBy(eligible, (event) => event.session_id).values()].map((events) => events.at(-1))
        : eligible;
  return kept.filter((event) => holds(event.summary, query)).map((event) => event.id);
}

/** Written pages of tracked projects whose title, or a section of whose current version, holds the query. */
export function pagesHolding(facts, query, without) {
  const tracked = trackedIds(facts);
  return facts.knowledge_pages
    .filter((page) => page.version > 0 && (without === "tracked" || tracked.has(page.project_id)))
    .map((page) => ({
      id: page.id,
      titled: holds(page.title, query),
      headings: list(page.sections_json)
        .filter((section) => holds(section.heading, query) || (without !== "body" && holds(section.content, query)))
        .map((section) => section.heading),
    }))
    .filter((page) => page.titled || page.headings.length > 0);
}
