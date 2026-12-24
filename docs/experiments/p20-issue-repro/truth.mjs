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

/** `t(s) ≥ since ∨ ∃ void event of s at or after since`: the same millisecond cannot be ordered, so it counts. */
function changedSince(facts, session, since, without) {
  const at = (without === "content" ? session.updated_at : session.content_updated_at) ?? session.updated_at;
  const voids = facts.void_audit.filter((event) => event.target_id === session.id && event.occurred_at >= since);
  if (without === "restored" && voids.length > 0) return false;
  return (without === "equal" ? at > since : at >= since) || voids.length > 0;
}

/** The sources of a report changed since the Agent began to read, and the blocks that cite them; undefined when the report cannot be shown. */
export function changedSources(facts, reportId, without) {
  const report = facts.report_summaries.find((row) => row.id === reportId);
  if (!report || (without !== "presentable" && !presentable(facts, report))) return undefined;
  const request = facts.report_synthesis_requests.find((row) => row.id === report.request_id);
  if (without === "requested" && request.started_at === null) return { sources: [], slots: [] };
  const since = without === "start" ? report.created_at : (request.started_at ?? request.requested_at);
  const listed = list(report.source_session_ids_json);
  const sources = facts.sessions
    .filter((session) => without === "cited" || listed.includes(session.id))
    .filter((session) => changedSince(facts, session, since, without))
    .map((session) => session.id);
  return {
    sources,
    slots: blocksOf(report)
      .filter((block) => without === "slot" || block.sources.some((id) => sources.includes(id)))
      .map((block) => block.slot),
  };
}

/** The sections of a page that cite a source changed since that section was read, and those sources. */
export function changedPageSources(facts, pageId) {
  const page = facts.knowledge_pages.find((row) => row.id === pageId);
  const byId = new Map(facts.sessions.map((session) => [session.id, session]));
  const marked = list(page.sections_json)
    .map((section) => {
      const since = "sourcedThrough" in section ? section.sourcedThrough : page.sourced_through;
      return {
        heading: section.heading,
        sources: section.sourceSessionIds.filter((id) => changedSince(facts, byId.get(id), since)),
      };
    })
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

/** E: the events that can be evidence, of a project's completed Sessions in the days, oldest first. */
function evidenceEvents(facts, { projectId, from, to }, without) {
  const sessions = new Map(
    liveSessions(facts, without)
      .filter((session) => without === "project" || session.project_id === projectId)
      .filter((session) => statusOf(session) !== "in_progress")
      .filter((session) => session.completed_at.slice(0, 10) >= from && session.completed_at.slice(0, 10) <= to)
      .map((session) => [session.id, session]),
  );
  const events = facts.work_events
    .filter((event) => sessions.has(event.session_id) && EVIDENCE_EVENTS.has(event.type))
    .sort((left, right) => byName(left.occurred_at, right.occurred_at) || byName(left.id, right.id));
  return { events, sessions };
}

/** `filter(query, build(E))`: a kept event holds the query in one of the five fields the product's filter reads. */
export function eventsHolding(facts, ask, without) {
  const { events, sessions } = evidenceEvents(facts, ask, without);
  const bySession = [...Map.groupBy(events, (event) => event.session_id).values()];
  const kept =
    without === "later events"
      ? bySession.map((group) => group[0])
      : without === "earlier events"
        ? bySession.map((group) => group.at(-1))
        : events;
  const names = new Map(facts.projects.map((project) => [project.id, project.name]));
  return kept
    .filter((event) => {
      const session = sessions.get(event.session_id);
      const fields = [`${event.type} event`, event.summary, event.id, session.title, names.get(session.project_id)];
      return (without === "summary only" ? [event.summary] : fields).some((text) => holds(text, ask.query));
    })
    .map((event) => event.id);
}

/**
 * `preview(s) = argmax_{e ∈ E_s} (origin ≠ 'server', type = verification, occurred_at, id)` and `N_s = |E_s|`, for every
 * Session that has an event. `without` picks by another order.
 */
export function previewEvents(facts, ask, without) {
  const { events } = evidenceEvents(facts, ask, without);
  const keys = (event) => [
    ...(without === "preview server" ? [] : [event.origin === "server" ? "0" : "1"]),
    ...(without === "preview latest" ? [] : [event.type === "verification" ? "1" : "0"]),
    event.occurred_at,
    event.id,
  ];
  const later = (left, right) => {
    const [a, b] = [keys(left), keys(right)];
    const index = a.findIndex((key, at) => key !== b[at]);
    return index >= 0 && a[index] > b[index];
  };
  return [...Map.groupBy(events, (event) => event.session_id)].map(([sessionId, group]) => ({
    sessionId,
    eventId:
      without === "preview first" ? group[0].id : group.reduce((best, event) => (later(event, best) ? event : best)).id,
    of: group.length,
  }));
}

export const HOTSPOT_PREVIEW = 5;

/** `take(5, L)`; `without` "walk" breaks ties of `completed_at` by the id instead of the walk. */
export function previewOf(sessions, without) {
  const ordered =
    without === "walk"
      ? sessions.toSorted((left, right) => byName(right.completed_at, left.completed_at) || byName(left.id, right.id))
      : sessions;
  return ordered.slice(0, HOTSPOT_PREVIEW);
}

export const PALETTE_PAGES = 5;
export const PALETTE_SECTIONS = 2;

/**
 * Written pages of tracked projects whose title holds the query, or with a section among those a focused read of the page
 * gives: a section scores the query words it holds, and is kept from half the best score of its page.
 */
export function pagesHolding(facts, query, without) {
  const tracked = trackedIds(facts);
  const words = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
  return facts.knowledge_pages
    .filter((page) => (without === "empty" || page.version > 0) && (without === "tracked" || tracked.has(page.project_id)))
    .map((page) => {
      const scored = list(page.sections_json).map((section) => {
        const text = without === "body" ? section.heading : `${section.heading}\n${section.content}`;
        return { heading: section.heading, score: words.filter((word) => holds(text, word)).length };
      });
      const score = Math.max(0, ...scored.map((section) => section.score));
      const threshold = Math.max(1, Math.ceil(score / 2));
      return {
        id: page.id,
        titled: holds(page.title, query),
        score,
        updatedAt: page.updated_at,
        headings: scored.filter((section) => section.score >= threshold).map((section) => section.heading),
      };
    })
    .filter((page) => page.titled || page.headings.length > 0);
}

/** The palette's answer: by (titled↓, score↓, updated_at↓, id), 5 pages of 2 sections each, and how many are left. */
export function paletteOf(found, without) {
  const ordered = found.toSorted(
    (left, right) =>
      (without === "order" ? 0 : right.titled - left.titled || right.score - left.score) ||
      byName(right.updatedAt, left.updatedAt) ||
      byName(left.id, right.id),
  );
  const pages = without === "page cap" ? ordered : ordered.slice(0, PALETTE_PAGES);
  return {
    pages: pages.map(({ id, headings }) => {
      const shown = without === "section cap" ? headings : headings.slice(0, PALETTE_SECTIONS);
      return { id, headings: shown, more: headings.length - shown.length };
    }),
    morePages: ordered.length - pages.length,
  };
}
