// The facts in memory and what each step of a sequence does to them. It copies the product's write rules that decide
// which facts can exist (session-record-service.ts, session-deletion-service.ts); a step the product refuses changes
// nothing here either, so any subset of a sequence can run, which is what lets the shrinker drop steps freely.

export class FactStore {
  constructor() {
    this.projects = [];
    this.sessions = [];
    this.links = [];
    this.deleted = new Set();
    this.lastImport = undefined;
    this.counter = 0;
  }

  /** A copy, so a caller can hold the facts before a step. */
  facts() {
    const copy = (rows) => rows.map((row) => ({ ...row }));
    return { projects: copy(this.projects), sessions: copy(this.sessions), links: copy(this.links) };
  }

  next() {
    this.counter += 1;
    return this.counter;
  }

  session(id) {
    return this.sessions.find((session) => session.id === id);
  }

  tracked(session) {
    return this.projects.find((project) => project.id === session?.projectId)?.status === "tracked";
  }

  /** True when the step was accepted. */
  apply(step) {
    return this[step.type](step) !== false;
  }

  addProject({ id }) {
    if (this.projects.some((project) => project.id === id)) return false;
    this.projects.push({ id, status: "tracked", name: id });
  }

  addSession({ id, projectId, completedAt, startedAt = null }) {
    if (this.session(id) || this.deleted.has(id) || !this.projects.some((project) => project.id === projectId))
      return false;
    this.sessions.push({ id, projectId, walkSeq: this.next(), startedAt, completedAt, voidedAt: null, title: id });
  }

  /** At most one direction of a pair stays live, and a link made again takes its old row and place back. */
  link({ from, to, relation }) {
    if (from === to || !this.tracked(this.session(from)) || !this.tracked(this.session(to))) return false;
    for (const link of this.links) if (link.sessionId === to && link.relatedId === from) link.removedAt ??= "removed";
    const forward = this.links.find((link) => link.sessionId === from && link.relatedId === to);
    if (forward) Object.assign(forward, { relation, removedAt: null });
    else this.insertLink(`${from}>${to}`, from, to, relation);
  }

  insertLink(id, sessionId, relatedId, relation) {
    this.links.push({ id, sessionId, relatedId, relation, removedAt: null, walkSeq: this.next() });
  }

  unlink({ from, to }) {
    if (from === to || !this.tracked(this.session(from)) || !this.tracked(this.session(to))) return false;
    for (const link of this.links) {
      const ends = [link.sessionId, link.relatedId];
      if (ends.includes(from) && ends.includes(to)) link.removedAt ??= "removed";
    }
  }

  void({ id, voided }) {
    const session = this.session(id);
    if (!this.tracked(session)) return false;
    session.voidedAt = voided ? (session.voidedAt ?? "voided") : null;
  }

  complete({ id, completedAt }) {
    const session = this.session(id);
    if (!this.tracked(session) || (session.startedAt !== null && session.startedAt > completedAt)) return false;
    session.completedAt = completedAt;
  }

  start({ id, startedAt }) {
    const session = this.session(id);
    if (!this.tracked(session) || startedAt > session.completedAt) return false;
    session.startedAt = startedAt;
  }

  move({ id, projectId }) {
    const session = this.session(id);
    if (!session || !this.projects.some((project) => project.id === projectId)) return false;
    session.projectId = projectId;
  }

  project({ id, status }) {
    const project = this.projects.find((candidate) => candidate.id === id);
    if (!project) return false;
    project.status = status;
  }

  /** Changes only what no reader's rows depend on. */
  retitle({ id, projectId, title }) {
    const session = this.session(id);
    if (session) session.title = title;
    const project = this.projects.find((candidate) => candidate.id === projectId);
    if (project) project.name = title;
  }

  /**
   * Rows of another computer. New Sessions and links are added, both directions of a pair included; `update` rows are
   * newer than the local ones and replace them; every other known row stays as it is. A deleted Session never returns.
   */
  import(step) {
    this.lastImport = step;
    this.merge(step, true);
  }

  merge({ sessions, links }, first) {
    for (const row of sessions) {
      const local = this.session(row.id);
      if (!local) this.addSession(row);
      else if (row.update && first)
        Object.assign(local, { completedAt: row.completedAt, voidedAt: row.voided ? "voided" : null });
    }
    for (const { from, to, relation, removed = false, update = false } of links) {
      const local = this.links.find((link) => link.sessionId === from && link.relatedId === to);
      if (local) {
        if (update && first) Object.assign(local, { relation, removedAt: removed ? "removed" : null });
      } else if (this.session(from) && this.session(to) && from !== to) {
        this.insertLink(`${from}>${to}`, from, to, relation);
      }
    }
  }

  /** The same file once more: every row is known or refused, so only a link whose row went away could return. */
  reimport() {
    if (!this.lastImport) return false;
    this.merge(this.lastImport, false);
  }

  deleteSession({ id }) {
    if (!this.session(id) || this.session(id).voidedAt === null) return false;
    this.deleted.add(id);
    this.sessions = this.sessions.filter((session) => session.id !== id);
    this.links = this.links.filter((link) => link.sessionId !== id && link.relatedId !== id);
  }
}
