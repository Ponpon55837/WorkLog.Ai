// The reference model: the designed projection kept up to date row by row in memory, and the five readers over it.
// It reads the other Session only from its own rows, so it also shows that the designed columns are enough.
// The mutants (mutants.mjs) are this file with one line replaced.
import { compareSqlText } from "../../../packages/storage/dist/sql-text-order.js";
import { FactStore } from "./fact-store.mjs";

/** The three triggers of a change: a link row, a Session's dependency columns, a project's status. */
export const SOURCES = ["links", "sessions", "projects"];

const LINK_COLUMNS = ["sessionId", "relatedId", "relation", "removedAt", "walkSeq"];
const SESSION_COLUMNS = ["projectId", "startedAt", "completedAt", "voidedAt"];
const PROJECT_COLUMNS = ["status"];

const byId = (rows) => new Map(rows.map((row) => [row.id, row]));

/** The ids whose row appeared, went away or differs in one of `columns`. */
function changedIds(before, after, columns) {
  const [old, now] = [byId(before), byId(after)];
  return new Set(
    [...new Set([...old.keys(), ...now.keys()])].filter((id) =>
      columns.some((column) => old.get(id)?.[column] !== now.get(id)?.[column]),
    ),
  );
}

function compareValue(left, right) {
  if (typeof left === "number") return left - right;
  return compareSqlText(left, right);
}

function comparePosition(left, right) {
  for (let index = 0; index < left.length; index += 1) {
    const order = compareValue(left[index], right[index]);
    if (order !== 0) return order;
  }
  return 0;
}

const NO_FACTS = { projects: [], sessions: [], links: [] };

export class AdjacencyModel {
  constructor() {
    this.rows = new Map();
    this.facts = NO_FACTS;
    this.writes = 0;
  }

  /** Takes the facts after a change; `order` is the order the triggers are handled in. */
  absorb(after, order = SOURCES) {
    const before = this.facts;
    const sessions = byId(after.sessions);
    const projects = byId(after.projects);
    const links = byId(after.links);
    for (const source of order) {
      const touched = this.touched(source, before, after);
      for (const id of touched) this.clear(id);
      for (const id of touched) this.write(links.get(id), sessions, projects);
    }
    this.facts = after;
  }

  /** The links a trigger touches. */
  touched(source, before, after) {
    if (source === "links") return changedIds(before.links, after.links, LINK_COLUMNS);
    let changed;
    if (source === "sessions") changed = changedIds(before.sessions, after.sessions, SESSION_COLUMNS);
    else {
      const projects = changedIds(before.projects, after.projects, PROJECT_COLUMNS);
      changed = new Set(after.sessions.filter(({ projectId }) => projects.has(projectId)).map(({ id }) => id));
    }
    const ends = (link) => changed.has(link.sessionId) || changed.has(link.relatedId);
    return new Set([...before.links, ...after.links].filter(ends).map(({ id }) => id));
  }

  clear(linkId) {
    for (const direction of [0, 1]) if (this.rows.delete(`${linkId}/${direction}`)) this.writes += 1;
  }

  /** The link's two rows, each about the Session at the other end. */
  write(link, sessions, projects) {
    if (link === undefined || link.removedAt !== null) return;
    for (const direction of [0, 1]) {
      const [node, neighbourId] = direction === 0 ? [link.sessionId, link.relatedId] : [link.relatedId, link.sessionId];
      const neighbour = sessions.get(neighbourId);
      if (neighbour === undefined || projects.get(neighbour.projectId)?.status !== "tracked") continue;
      const seen = direction === 0 ? "continues" : "continued_by";
      this.writes += 1;
      this.rows.set(`${link.id}/${direction}`, {
        node,
        relation: link.relation === "related" ? "related" : seen,
        linkWalkSeq: link.walkSeq,
        linkId: link.id,
        direction,
        neighbourId,
        neighbourProjectId: neighbour.projectId,
        neighbourStartedAt: neighbour.startedAt,
        neighbourCompletedAt: neighbour.completedAt,
        neighbourWalkSeq: neighbour.walkSeq,
        neighbourVoided: neighbour.voidedAt !== null,
      });
    }
  }

  /** The candidate rows of a query with their place in the reader's order and their text. */
  answer({ reader, node, projectId, range }) {
    const rows = [...this.rows.values()];
    if (reader === "table")
      return rows.map((row) => ({
        row,
        position: [row.node, row.relation, row.linkWalkSeq],
        text: `${row.node}|${row.relation}|${row.linkWalkSeq}|${row.neighbourId}|${row.neighbourVoided ? 1 : 0}`,
      }));
    // The asked Session itself is read as it is now: no row describes it.
    const self = this.facts.sessions.find((session) => session.id === node);
    const tracked = (id) => this.facts.projects.find((project) => project.id === id)?.status === "tracked";
    if (self === undefined || !tracked(self.projectId)) return [];
    const mine = rows.filter((row) => row.node === node);
    if (reader === "links")
      return mine.map((row) => ({
        row,
        position: [0, row.linkWalkSeq],
        text: `${row.relation} ${row.neighbourId}${row.neighbourVoided ? " voided" : ""}`,
      }));
    if (self.voidedAt !== null) return [];
    const live = mine.filter((row) => !row.neighbourVoided);
    if (reader === "supplement")
      return live
        .filter((row) => row.relation !== "continued_by")
        .map((row) => ({
          row,
          position: [row.relation === "continues" ? 0 : 1, row.linkWalkSeq],
          text: `${row.relation === "continues" ? "parent" : "related"} ${row.neighbourId}`,
        }));
    if (projectId && self.projectId !== projectId) return [];
    const inScope = live.filter((row) => !projectId || row.neighbourProjectId === projectId);
    const madeTo = (row) => (row.direction === 0 ? `${node}>${row.neighbourId}` : `${row.neighbourId}>${node}`);
    if (reader === "path" || reader === "graph")
      return inScope.map((row) => ({ row, position: [0, row.linkWalkSeq], text: madeTo(row) }));
    const start = `${range.from}T00:00:00.000Z`;
    const end = new Date(Date.parse(`${range.to}T00:00:00.000Z`) + 86_400_000).toISOString();
    const overlaps = (startedAt, completedAt) =>
      completedAt >= start && (completedAt < end || (startedAt !== null && startedAt < end));
    if (!overlaps(self.startedAt, self.completedAt)) return [];
    const own = [self.completedAt, self.walkSeq];
    return inScope
      .filter((row) => overlaps(row.neighbourStartedAt, row.neighbourCompletedAt))
      .filter((row) => comparePosition([row.neighbourCompletedAt, row.neighbourWalkSeq], own) > 0)
      .map((row) => ({
        row,
        position: [0, row.linkWalkSeq],
        text: `${madeTo(row)} ${row.relation === "related" ? "related" : "continues"}`,
      }));
  }

  page(query, cursor, size) {
    const all = this.answer(query).sort((a, b) => comparePosition(a.position, b.position));
    const after = cursor === undefined ? undefined : JSON.parse(cursor);
    const rest = after === undefined ? all : all.filter(({ position }) => comparePosition(position, after) > 0);
    const items = rest.slice(0, size);
    return {
      items: items.map(({ text }) => text),
      linkIds: items.map(({ row }) => row.linkId),
      next: rest.length > size ? JSON.stringify(items.at(-1).position) : undefined,
    };
  }
}

/** The driver of the reference model over the in-memory facts (the interface is described in README.md). */
export class ModelDriver {
  constructor() {
    this.name = "model";
    this.store = new FactStore();
    this.model = new AdjacencyModel();
  }

  /** Several steps are one transaction: the projection sees only the facts after the last one. */
  apply(steps, order) {
    const accepted = steps.map((step) => this.store.apply(step));
    this.model.absorb(this.store.facts(), order);
    return accepted;
  }

  facts() {
    return this.store.facts();
  }

  supports(query) {
    return query.node !== null;
  }

  page(query, cursor, size) {
    return this.model.page(query, cursor, size);
  }

  rowWrites() {
    return this.model.writes;
  }

  close() {}
}
