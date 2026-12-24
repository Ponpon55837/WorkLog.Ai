/* Random histories of the product's writers; after every step the projection is put in some state and is read. */
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { isProjectionCurrent, resetProjection } from "../../../packages/storage/dist/projector/projector.js";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { h3, h48 } from "./projection.mjs";
import { createReaders } from "./readers.mjs";
import { firstPage, hintsFor, historyOf, hotspotsOf, incomplete, membersOf, parent, snapshot } from "./reader-truth.mjs";
import { History, settle, slice } from "./world.mjs";

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1);
const INPUTS = [
  "a.ts", "A.ts", "src/a.ts", "SRC/a.ts", "src\\b.ts", "./src/lib/c.ts", "caf\u00e9.ts", "cafe\u0301.ts", "\u01f0.ts", "\u0130.ts",
  "\u6587/x.ts", "src/lib", "src0.ts", "a.ts:12", "src/a.ts#L7", "p1/src/a.ts", "p2/a.ts:3:4", "wide/3.ts", "w7.ts", "/abs/a.ts", "never.ts", "", "r3", "o3",
];
const DIRECTORIES = [".", "src", "src/lib", "wide", "\u6587", "/abs", "", "never"];
const PROJECTION_TABLES = /session_paths|path_stats/;

/** Follows one list a page at a time while the database changes between its pages. */
class Walk {
  constructor(name, page, members) {
    Object.assign(this, { name, page, members });
    this.restart();
  }
  restart() {
    this.cursor = undefined;
    this.listed = [];
    this.stable = undefined;
    this.certain = true;
    this.resolved = undefined;
  }
  /** Promised while every page was complete but for its cursor: a member that stayed one at one time is listed once. */
  next(world, history) {
    const before = this.cursor;
    const page = this.page(this.cursor);
    this.resolved ??= page.resolved;
    const now = new Map(this.members(world, this.resolved).map((item) => [item.id, item.completedAt]));
    this.stable ??= new Map(now);
    for (const [id, at] of this.stable) if (now.get(id) !== at) this.stable.delete(id);
    assert.notEqual(page.outcome, "invalid_cursor", `${this.name}: a cursor of the same list was refused`);
    const { completeness } = page;
    if (completeness.state === "pending" && page.items.length === 0 && completeness.nextCursor === before) {
      if (before === undefined) this.restart();
      return;
    }
    if (completeness.state === "pending") this.certain = false;
    for (const item of page.items) assert.ok(world.live.has(item.id), `${this.name}: lists a voided or deleted Session`);
    if (completeness.state !== "pending") for (const item of page.items) assert.ok(now.has(item.id), `${this.name}: no member now`);
    this.listed.push(...page.items.map((item) => item.id));
    this.cursor = completeness.nextCursor;
    if (this.cursor !== undefined) return;
    if (this.certain) {
      history.tally("walks ended");
      for (const id of this.stable.keys()) assert.equal(this.listed.filter((each) => each === id).length, 1, `${this.name}: a stable Session is listed once`);
    }
    this.restart();
  }
}

const without = (object, field) => Object.fromEntries(Object.entries(object).filter(([name]) => name !== field));

export class ReaderHistory extends History {
  constructor(seed, { readerFault, ...options } = {}) {
    super(seed, { K: 30, ...options });
    this.readerFault = readerFault;
    this.results = {};
    this.walks = [];
  }
  tally(name) {
    this.results[name] = (this.results[name] ?? 0) + 1;
  }
  get hash() {
    return this.options.bits === 3 ? h3 : h48;
  }

  /** Readers on the connection open now (a history closes and opens its store), with limits drawn anew. */
  readers() {
    return createReaders(this.db, {
      projection: this.projection,
      hash: this.hash,
      fault: this.readerFault,
      pMax: this.pick([1, 3, 20_000]),
      driveSessions: this.pick([2, 5, 1_000]),
      catchUp: { maxEntities: 1 + this.next(6), budgetMs: this.pick([0.001, 1_000, 1_000]) },
    });
  }

  /** Puts the projection in one of the states and returns how to leave it. */
  enter() {
    const kind = this.pick(["current", "current", "as it is", "as it is", "behind", "behind", "rebuilding", "newer"]);
    const done = () => {};
    // Nothing done here: the reader's own attempt to catch up is what makes the answer complete.
    if (kind === "as it is") return done;
    if (kind === "behind") {
      if (!this.db.prepare("SELECT 1 FROM projection_state").get()) settle(this.db, this.projection);
      const other = (this.locker ??= new DatabaseSync(this.db.location()));
      if (this.lockedFile !== this.db.location()) this.lockedFile = this.db.location();
      other.exec("BEGIN IMMEDIATE");
      return () => other.exec("ROLLBACK");
    }
    if (kind === "rebuilding") {
      runImmediateTransaction(this.db, () => resetProjection(this.db, this.projection));
      if (this.next(4)) slice(this.db, this.projection, "walk", 1 + this.next(3));
      return done;
    }
    settle(this.db, this.projection, 50);
    if (kind !== "newer") return done;
    this.db.exec("UPDATE projection_state SET version = version + 1");
    return () => this.db.exec("UPDATE projection_state SET version = version - 1");
  }

  advance() {
    if (isProjectionCurrent(this.db, this.projection) && this.next(8) === 0) this.verify();
    const leave = this.enter();
    const { db } = this;
    const prepared = [];
    db.prepare = (sql) => (prepared.push(sql), DatabaseSync.prototype.prepare.call(db, sql));
    try {
      this.read(prepared);
    } finally {
      delete db.prepare;
      leave();
    }
  }

  /** The build as it stands: "" when there is none to go on with. */
  walkOf() {
    const get = (sql) => JSON.stringify(DatabaseSync.prototype.prepare.call(this.db, sql).all());
    const walks = get("SELECT * FROM projection_walks");
    const state = get("SELECT version FROM projection_state");
    return walks === "[]" && state !== "[]" ? "" : walks + state;
  }

  read(prepared) {
    const { db } = this;
    const world = snapshot(db, this.options);
    const tracked = world.projects.filter((project) => project.status === "tracked");
    const readers = this.readers();

    /** One read, held against the state the database was in when it was taken. */
    const ask = (name, ids, act, compare) => {
      prepared.length = 0;
      const walk = this.walkOf();
      const answer = act();
      if (walk !== "") assert.equal(this.walkOf(), walk, `${name}: a read moved the rebuild`);
      const { completeness } = answer;
      const row = DatabaseSync.prototype.prepare.call(db, "SELECT version, EXISTS (SELECT 1 FROM projection_walks) AS walk FROM projection_state WHERE name = 'session_paths'").get();
      const readable = row !== undefined && row.version === this.projection.version && !row.walk;
      const current = isProjectionCurrent(db, this.projection);
      const wanted = !readable ? (row?.version > this.projection.version ? "newer_version" : "rebuilding") : !current ? "behind" : incomplete(world, ids) ? "skipped" : undefined;
      assert.equal(completeness.state === "pending" ? completeness.reason : undefined, wanted, `${name}: what the answer says of the projection`);
      this.tally(`${name}: ${wanted ?? "complete"}`);
      if (!readable) assert.deepEqual(prepared.filter((sql) => PROJECTION_TABLES.test(sql)), [], `${name}: read the projection`);
      if (wanted === undefined) compare(answer);
      return answer;
    };
    const listed = (items) => items.forEach((item) => assert.ok(world.live.has(item.id), "lists a voided or deleted Session"));

    if (tracked.length > 0) {
      const project = this.pick(tracked);
      const asked = { id: project.id, name: project.name, rootPath: project.root_path };
      const match = this.pick(["key", "key", "exact"]);
      const limit = 1 + this.next(5);
      const input = this.pick(INPUTS);
      const answer = ask("history", [project.id], () => readers.fileHistory({ project: asked, paths: [input], match, limit }), ({ files: [file] }) => {
        const { recent, resolved, ...rest } = file;
        delete rest.path;
        const history = historyOf(world, project, input, match);
        assert.equal(resolved, history.wanted);
        assert.deepEqual({ items: recent.items, ...rest }, firstPage(history, limit));
      });
      for (const file of answer.files) listed([...file.recent.items, ...file.attention]);
      if (this.next(2)) this.whole(`history ${match}`, historyOf(world, project, input, match).items, (cursor) => {
        const page = readers.fileHistory({ project: asked, paths: [input], match, limit, cursor });
        return page.outcome === "file_history" ? { ...(page.files[0]?.recent ?? { items: [], completeness: page.completeness }) } : page;
      }, listed);

      const paths = [input, this.pick(INPUTS), this.pick(INPUTS)];
      const since = START + this.next(8) * DAY;
      ask("hints", [project.id], () => readers.hints({ project: asked, paths, since }), ({ items }) => assert.deepEqual(items, hintsFor(world, project, paths, since)));
    }
    if (tracked.length > 0) {
      const project = this.next(2) ? this.pick(tracked).id : undefined;
      const ids = project ? [project] : tracked.map((each) => each.id);
      const edge = () => (this.next(3) ? START + this.next(9) * DAY + this.pick([0, 0, 1, -1]) : undefined);
      const range = this.next(3) ? { from: edge(), before: edge() } : undefined;
      const groupBy = this.pick(["file", "file", "directory"]);
      const limit = 1 + this.next(12);
      const wanted = { projectId: project, range, groupBy, limit };
      const { items } = ask("hotspots", ids, () => readers.hotspots(wanted), ({ items: found }) => {
        assert.deepEqual(found.map((each) => without(each, "path")), hotspotsOf(world, wanted));
        for (const { path, key, projectId, recentSessions: [newest] } of found) {
          const own = world.rows.filter((row) => row.session_id === newest.id && row.project_id === projectId && row.role === "changed");
          if (groupBy === "file") assert.equal(path, own.find((row) => row.key_head === 1 && row.path_key === key).path_exact);
          else assert.ok(own.some((row) => row.key_head === 1 && parent(row.path_key) === key && parent(row.path_exact) === path));
        }
      });
      for (const item of items) listed(item.recentSessions);

      const owner = this.pick(tracked).id;
      const list = { projectId: owner, groupBy, range: range ?? {}, key: groupBy === "file" ? this.pick(world.rows)?.path_key ?? "a.ts" : this.pick(DIRECTORIES) };
      const size = 1 + this.next(4);
      const page = ask("members", [owner], () => readers.members({ ...list, limit: size }), ({ items: found, completeness }) => {
        const all = membersOf(world, list);
        assert.deepEqual(found, all.slice(0, found.length));
        if (completeness.state === "complete") assert.equal(found.length, all.length);
        else if (completeness.reason === "page_limit") assert.equal(found.length, size);
      });
      listed(page.items);
      if (this.next(2)) this.whole(`members ${groupBy}`, membersOf(world, list), (cursor) => this.readers().members({ ...list, limit: size, cursor }), listed);
    }

    // Walks that stay open over the steps, each page by readers made anew.
    if (this.walks.length === 0 && tracked.length > 0) this.openWalks(tracked[0]);
    for (const walk of this.walks) {
      const project = world.projects.find((each) => each.id === walk.projectId);
      if (project?.status !== "tracked") walk.gone = project === undefined;
      else walk.next(world, this);
    }
    this.walks = this.walks.filter((walk) => !walk.gone);
  }

  openWalks(project) {
    const asked = { id: project.id, name: project.name, rootPath: project.root_path };
    for (const [match, input, limit] of [["key", "src/a.ts", 1], ["exact", "src/a.ts", 2], ["key", "a.ts:12", 2]])
      this.walks.push(new Walk(`open ${match} ${input}`, (cursor) => {
        const page = this.readers().fileHistory({ project: asked, paths: [input], match, limit, cursor });
        return page.outcome === "file_history" ? { resolved: page.files[0]?.resolved, ...(page.files[0]?.recent ?? { items: [], completeness: page.completeness }) } : page;
      }, (world, resolved) => historyOf(world, project, input, match, resolved).items));
    for (const [groupBy, key] of [["file", "a.ts"], ["directory", "src"], ["directory", "."]])
      this.walks.push(new Walk(`open ${groupBy} ${key}`, (cursor) => this.readers().members({ projectId: project.id, groupBy, key, limit: 2, cursor }),
        (world) => membersOf(world, { projectId: project.id, groupBy, key, range: {} })));
    for (const walk of this.walks) walk.projectId = project.id;
  }

  /** All pages of one list with nothing written between them. */
  whole(name, wanted, page, listed) {
    const items = [];
    let cursor;
    for (let pages = 0; ; pages += 1) {
      assert.ok(pages < 2_000, `${name}: the walk does not end`);
      const answer = page(cursor);
      assert.notEqual(answer.outcome, "invalid_cursor", `${name}: a cursor of the same list was refused`);
      assert.equal(answer.totals === undefined || cursor === undefined, true, `${name}: totals after the first page`);
      listed(answer.items);
      if (answer.completeness.state === "pending" && answer.completeness.reason !== "skipped") return;
      items.push(...answer.items);
      if ((cursor = answer.completeness.nextCursor) === undefined) {
        // Skipped Sessions are in neither: the truth leaves them out too.
        assert.deepEqual(items, wanted, name);
        this.tally(`${name} whole`);
        return;
      }
    }
  }

  close() {
    this.locker?.close();
    super.close();
  }
}
