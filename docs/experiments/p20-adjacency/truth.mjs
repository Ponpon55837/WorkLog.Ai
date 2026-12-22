// The oracle: what each reader must answer, computed from the facts alone. Nothing here knows of a projection.
//
// Facts are three plain lists read in one go:
//   projects { id, status, name }
//   sessions { id, projectId, walkSeq, startedAt, completedAt, voidedAt, title }
//   links    { id, sessionId, relatedId, relation, removedAt, walkSeq }
//
// Every answer is an ordered list of texts, in the words of the reader it stands for:
//   links       "continues B" | "continued_by B" | "related B", plus " voided"
//   supplement  "parent B" | "related B"
//   path, graph "made>to" (the Session that made the link first)
//   timeline    "made>to relation"
//   table       "node|relation|walkSeq|other|voided": the projection's own rows in key order
//
// A query is { reader, node, projectId?, range?: { from, to } }; `node: null` asks graph and timeline for the whole
// stream. Cost: one pass over all links per node, so O(sessions x links) for a stream. That is meant.
import { Buffer } from "node:buffer";

const find = (list, id) => list.find((item) => item.id === id);

/** Every link of `node` that is not removed, with the other end as it is now, oldest link first. */
function linksOf(facts, node) {
  const found = [];
  for (const link of facts.links) {
    if (link.removedAt !== null) continue;
    if (link.sessionId === node) found.push({ link, made: true, other: find(facts.sessions, link.relatedId) });
    if (link.relatedId === node) found.push({ link, made: false, other: find(facts.sessions, link.sessionId) });
  }
  return found.sort((a, b) => a.link.walkSeq - b.link.walkSeq);
}

const isTracked = (facts, session) => find(facts.projects, session.projectId)?.status === "tracked";
const madeTo = ({ link }) => `${link.sessionId}>${link.relatedId}`;

/** A page of the Session detail: a voided Session is listed and marked, and a voided Session still has its page. */
function linksPage(facts, { node }) {
  const self = find(facts.sessions, node);
  if (!self || !isTracked(facts, self)) return [];
  const answer = [];
  for (const { link, made, other } of linksOf(facts, node)) {
    if (!other || !isTracked(facts, other)) continue;
    const relation = link.relation === "related" ? "related" : made ? "continues" : "continued_by";
    answer.push(`${relation} ${other.id}${other.voidedAt === null ? "" : " voided"}`);
  }
  return answer;
}

/** The Sessions this one continues, then its related ones; never the Sessions that continue it. */
function supplement(facts, { node }) {
  const self = find(facts.sessions, node);
  if (!self || self.voidedAt !== null || !isTracked(facts, self)) return [];
  const parents = [];
  const related = [];
  for (const { link, made, other } of linksOf(facts, node)) {
    if (!other || other.voidedAt !== null || !isTracked(facts, other)) continue;
    if (link.relation === "related") related.push(`related ${other.id}`);
    else if (made) parents.push(`parent ${other.id}`);
  }
  return [...parents, ...related];
}

function path(facts, { node, projectId }) {
  const allowed = (session) =>
    session &&
    session.voidedAt === null &&
    isTracked(facts, session) &&
    (!projectId || session.projectId === projectId);
  if (!allowed(find(facts.sessions, node))) return [];
  return linksOf(facts, node)
    .filter(({ other }) => allowed(other))
    .map(madeTo);
}

/** The projects a graph or timeline request covers: the one asked for when it is tracked, else every tracked one. */
function requested(facts, projectId) {
  const tracked = facts.projects.filter((project) => project.status === "tracked").map((project) => project.id);
  return projectId ? tracked.filter((id) => id === projectId) : tracked;
}

/** The order of both streams: newest completion first, the later arrival first within one instant. */
function newestFirst(a, b) {
  const byTime = Buffer.compare(Buffer.from(b.completedAt), Buffer.from(a.completedAt));
  return byTime !== 0 ? byTime : b.walkSeq - a.walkSeq;
}

function graph(facts, { node, projectId }) {
  const projects = requested(facts, projectId);
  const listed = facts.sessions.filter((session) => session.voidedAt === null && projects.includes(session.projectId));
  const answer = [];
  for (const session of [...listed].sort(newestFirst)) {
    if (node !== null && session.id !== node) continue;
    for (const entry of linksOf(facts, session.id)) if (listed.includes(entry.other)) answer.push(madeTo(entry));
  }
  return answer;
}

const DAY = 24 * 60 * 60 * 1000;

/** A link is listed once, under its older end; both ends must overlap the range [from 00:00, the day after `to`). */
function timeline(facts, { node, projectId, range }) {
  const projects = requested(facts, projectId);
  const start = Date.parse(`${range.from}T00:00:00.000Z`);
  const end = Date.parse(`${range.to}T00:00:00.000Z`) + DAY;
  const listed = facts.sessions.filter((session) => {
    const completed = Date.parse(session.completedAt);
    // A missing start, or one after the completion, counts as the completion.
    const started = session.startedAt === null ? completed : Math.min(Date.parse(session.startedAt), completed);
    return session.voidedAt === null && projects.includes(session.projectId) && completed >= start && started < end;
  });
  const answer = [];
  for (const session of [...listed].sort(newestFirst)) {
    if (node !== null && session.id !== node) continue;
    for (const entry of linksOf(facts, session.id)) {
      if (listed.includes(entry.other) && newestFirst(entry.other, session) < 0)
        answer.push(`${madeTo(entry)} ${entry.link.relation}`);
    }
  }
  return answer;
}

/** The rows the design defines (one per direction of a live link whose other Session is in a tracked project). */
function table(facts) {
  const rows = [];
  for (const session of facts.sessions) {
    for (const { link, made, other } of linksOf(facts, session.id)) {
      if (!other || !isTracked(facts, other)) continue;
      const relation = link.relation === "related" ? "related" : made ? "continues" : "continued_by";
      rows.push({ node: session.id, relation, walkSeq: link.walkSeq, other });
    }
  }
  const bytes = (left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
  rows.sort((a, b) => bytes(a.node, b.node) || bytes(a.relation, b.relation) || a.walkSeq - b.walkSeq);
  return rows.map(
    ({ node, relation, walkSeq, other }) =>
      `${node}|${relation}|${walkSeq}|${other.id}|${other.voidedAt === null ? 0 : 1}`,
  );
}

const ANSWERS = { links: linksPage, supplement, path, graph, timeline, table };

export function truth(facts, query) {
  return ANSWERS[query.reader](facts, query);
}
