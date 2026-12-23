// In-memory driver: keeps path rows up to date per write and answers pages from them, as a projection would.
// The mutants (run-mutants.mjs) are one-line edits of this file, so keep each rule on one line.
import { Buffer } from "node:buffer";
import { pathExact, pathKey } from "./truth.mjs";

const ATTENTION_SHOWN = 3;

function newestFirst(left, right) {
  if (left.completedAt !== right.completedAt) return left.completedAt < right.completedAt ? 1 : -1;
  return right.walkSeq - left.walkSeq;
}

export class ReferenceModel {
  name = "reference model";
  #maxRows;
  #hintChars;
  #walkSeq = 0;
  #projects = new Map();
  #sessions = new Map();
  /** (project, key) -> [{ session, exact }]: one entry per path row. */
  #index = new Map();
  #oversize = new Map();

  /** `maxRows`: K. `hintChars`: what one page may spend on rename hints; a hint past it is reported as omitted. */
  constructor({ maxRows = 800, hintChars = 4_000 } = {}) {
    this.#maxRows = maxRows;
    this.#hintChars = hintChars;
  }

  apply(step) {
    const session = step.id === undefined ? undefined : this.#sessions.get(step.id);
    switch (step.op) {
      case "project":
        this.#projects.set(step.project, step.status ?? "tracked");
        break;
      case "finalize":
        if (!session && this.#projects.has(step.project)) this.#insert(step.project, step);
        break;
      case "import":
        if (!this.#projects.has(step.project)) break;
        for (const row of step.sessions) if (!this.#sessions.has(row.id)) this.#insert(step.project, row);
        break;
      case "files":
        if (session) this.#write(session, step.files, step.changes ?? []);
        break;
      case "rename":
        if (session)
          this.#write(
            session,
            [...session.files, step.to, step.from],
            [...session.changes, { path: step.to, previousPath: step.from, status: "renamed" }],
          );
        break;
      case "void":
      case "restore":
        if (session) session.voided = step.op === "void";
        break;
      case "retime":
        if (session) session.completedAt = step.at;
        break;
      case "delete":
        if (session) {
          this.#unindex(session);
          this.#sessions.delete(session.id);
        }
        break;
      default:
        throw new Error(`Unknown step ${step.op}.`);
    }
  }

  facts() {
    const sessions = [...this.#sessions.values()];
    return {
      projects: [...this.#projects].map(([name, status]) => ({ name, status })),
      outstanding: sessions.flatMap((row) => Array(row.pending).fill({ session: row.id, status: "pending" })),
      sessions: sessions.map(({ files, changes, ...row }) => ({
        ...row,
        filesJson: JSON.stringify(files),
        changesJson: JSON.stringify(changes),
      })),
    };
  }

  /** `paths` is one path for a cursor read; the answer has one file per distinct path of the mode. */
  read({ project, paths, mode, cursor, pageSize }) {
    if (this.#projects.get(project) !== "tracked") return { outcome: "skipped" };
    const same = mode === "exact" ? (exact) => exact : pathKey;
    const asked = new Map(paths.map((path) => [same(pathExact(path)), path]).reverse());
    const files = [];
    for (const [wanted, path] of [...asked].reverse()) {
      const file = this.#page(project, path, wanted, mode, cursor, pageSize);
      if (file === undefined) return { outcome: "invalid_cursor" };
      files.push(file);
    }
    return { outcome: "ok", files, unsupported: [] };
  }

  close() {}

  #page(project, path, wanted, mode, cursor, pageSize) {
    const binding = [project, mode, wanted];
    const members = this.#select(project, path, mode);
    let after = 0;
    if (cursor !== undefined) {
      const [bound, completedAt, walkSeq] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
      if (JSON.stringify(bound) !== JSON.stringify(binding)) return undefined;
      after = members.filter((row) => newestFirst(row, { completedAt, walkSeq }) <= 0).length;
    }
    const shown = members.slice(after, after + pageSize);
    const last = shown.at(-1);
    const more = after + shown.length < members.length;
    const counted = members;
    const watched = members.slice(after + shown.length);
    const owing = members;
    const alerts = watched.filter((row) => row.status === "failed" || row.status === "not_run");
    const oversize = [...this.#oversize].filter(([id, owner]) => owner === project && !this.#sessions.get(id).voided);
    const verification = {};
    for (const row of counted) verification[row.status] = (verification[row.status] ?? 0) + 1;
    let hintChars = this.#hintChars;
    const items = shown.map((row) => {
      const hint = this.#hint(row, project, wanted, mode);
      const cost = hint ? JSON.stringify(hint).length : 0;
      const fits = cost <= hintChars;
      if (fits) hintChars -= cost;
      return {
        id: row.id,
        completedAt: row.completedAt,
        status: row.status,
        pending: row.pending,
        ...(hint ? { hint: fits ? hint : { omitted: true } } : {}),
      };
    });
    return {
      path,
      items,
      totals: { sessions: counted.length, verification, pending: owing.reduce((sum, row) => sum + row.pending, 0) },
      attention: {
        ids: alerts.slice(0, ATTENTION_SHOWN).map((row) => row.id),
        omitted: Math.max(alerts.length - ATTENTION_SHOWN, 0),
      },
      ...(mode === "key" ? { spellings: this.#spellings(project, wanted) } : {}),
      complete: oversize.length === 0,
      ...(more
        ? { nextCursor: Buffer.from(JSON.stringify([binding, last.completedAt, last.walkSeq])).toString("base64url") }
        : {}),
    };
  }

  #rows(project, key) {
    const rows = this.#index.get(JSON.stringify([project, key])) ?? [];
    return rows.filter((row) => !row.session.voided);
  }

  #select(project, path, mode) {
    const exact = pathExact(path);
    const hits = this.#rows(project, pathKey(exact)).filter((row) => mode === "key" || row.exact === exact);
    const sessions = [...new Set(hits.map((row) => row.session))];
    return sessions.sort(newestFirst);
  }

  #spellings(project, key) {
    return [...new Set(this.#rows(project, key).map((row) => row.exact))].sort();
  }

  #hint(session, project, wanted, mode) {
    const same = mode === "exact" ? (exact) => exact : pathKey;
    const edges = session.changes
      .filter((change) => change.status === "renamed")
      .map((change) => ({ from: pathExact(change.previousPath), to: pathExact(change.path) }))
      .filter((edge) => same(edge.from) !== same(edge.to));
    const into = edges.filter((edge) => same(edge.to) === wanted);
    if (into.length === 0) return undefined;
    const previousPaths = [...new Set(into.map((edge) => edge.from))].sort();
    const starts = new Set(edges.map((edge) => same(edge.from)));
    const ends = new Set(edges.map((edge) => same(edge.to)));
    const uncertain = previousPaths.length > 1 || starts.has(wanted) || into.some((edge) => ends.has(same(edge.from)));
    const until = session;
    return { previousPaths, uncertain, until: { session: until.id, completedAt: until.completedAt } };
  }

  #insert(project, row) {
    this.#walkSeq += 1;
    const session = {
      id: row.id,
      project,
      completedAt: row.at,
      walkSeq: this.#walkSeq,
      voided: false,
      status: row.status ?? "passed",
      pending: row.pending ?? 0,
    };
    this.#sessions.set(row.id, session);
    this.#write(session, row.files ?? [], row.changes ?? []);
  }

  #write(session, files, changes) {
    this.#unindex(session);
    session.files = files;
    session.changes = changes;
    const exacts = new Set(files.map(pathExact));
    for (const change of changes.filter((entry) => entry.status === "renamed"))
      for (const end of [change.path, change.previousPath]) exacts.add(pathExact(end));
    exacts.delete("");
    const rows = [...exacts];
    if (rows.length > this.#maxRows) {
      this.#oversize.set(session.id, session.project);
      return;
    }
    for (const exact of rows) {
      const key = JSON.stringify([session.project, pathKey(exact)]);
      if (!this.#index.has(key)) this.#index.set(key, []);
      this.#index.get(key).push({ session, exact });
    }
  }

  #unindex(session) {
    this.#oversize.delete(session.id);
    for (const [key, rows] of this.#index) {
      const kept = rows.filter((row) => row.session !== session);
      if (kept.length < rows.length) this.#index.set(key, kept);
    }
  }
}
