// Random histories on two computers through the product's own entry points, each write told to the model too, and all six
// answers of both computers compared after every step while the projections stop at random places.
import { Machine, folder, must, tick, now } from "./machine.mjs";
import { FRAME, Model, OTHER, QUEEN } from "./model.mjs";
import { wired } from "./copy.mjs";

const whole = await wired("p30-whole.js");
const { SESSION_PATHS, pathHash } = await wired("projector/session-paths.js");
const projector = await wired("projector/projector.js");
const gate = await wired("projector/read-gate.js");
const { LIVE_FEEDBACK_SQL } = await wired("query/validity.js");
const { runReadTransaction } = await wired("sqlite-transaction.js");
export const PROJECTIONS = [SESSION_PATHS];
const FILES = [[FRAME], [FRAME, OTHER], [QUEEN], [OTHER], [OTHER], null];
const MINUTE = 60_000;
const iso = (ms) => new Date(ms).toISOString();

export function generator(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** A computer and what the model knows of it. */
class Side {
  constructor(name) {
    this.name = name;
    this.m = new Machine();
    this.model = new Model();
  }
  get db() {
    return this.m.db;
  }
}

export class World {
  constructor(seed) {
    const random = generator(seed);
    this.random = random;
    this.pick = (list) => list[Math.floor(random() * list.length)];
    this.chance = (part) => random() < part;
    this.seed = seed;
    this.log = [];
    this.differences = [];
    this.tally = {};
    this.count = 0;
    const a = (this.a = new Side("A"));
    a.m.addProject();
    this.rules = [];
    for (const appliesTo of [[FRAME], [QUEEN], [FRAME, QUEEN]]) {
      const id = a.m.rule(appliesTo);
      const at = iso(now());
      a.model.rules.set(id, { title: "Fictional rule", appliesTo, created: at, modified: at });
      a.model.said.set(id, new Map());
      this.rules.push(id);
    }
    this.source = this.add(a, { files: [FRAME], items: 0, future: 0 });
    this.savePage();
    for (let n = 0; n < 4; n += 1) this.add(a);
    const b = (this.b = new Side("B"));
    this.send(a, b);
    b.m.root = folder("copy");
    b.m.projectId = a.m.projectId;
    b.db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(b.m.root, b.m.projectId);
    b.m.store.updateProject(b.m.projectId, { status: "tracked" });
  }

  add(side, { files = this.pick(FILES), items = this.pick([0, 0, 1, 2]), future = this.pick([0, 0, 0, 4]) } = {}) {
    const { m, model } = side;
    this.count += 1;
    const time = Date.parse(tick());
    const early = this.count > 6 && this.chance(0.25) ? Math.floor(this.random() * 300) * MINUTE : 0;
    // One in seven completes at the very time of another.
    const same = this.count > 1 && this.chance(1 / 7);
    const completed = same ? this.pick([...model.sessions.values()]).completed : iso(time - early + future * MINUTE);
    const started = this.chance(0.8) ? iso(Date.parse(completed) - Math.floor(this.random() * 40 * 60) * MINUTE - 1) : null;
    const status = this.pick(["passed", "passed", "failed", null]);
    const texts = Array.from({ length: items }, (_, n) => `Fictional item ${this.count}-${n}`);
    const reports = this.chance(0.3) ? [this.pick(this.rules), this.pick(["applied", "contradicted"])] : undefined;
    const title = `Fictional work ${this.count}`;
    const result = m.store.finalizeSession({
      projectRoot: m.root,
      idempotencyKey: `s-${this.seed}-${this.count}`,
      title,
      summary: "Fictional work.",
      completedAt: completed,
      ...(started ? { startedAt: started } : {}),
      ...(files === null ? {} : { changedFiles: files }),
      ...(status ? { verification: { status } } : {}),
      ...(reports ? { [`${reports[1]}KnowledgeIds`]: [reports[0]] } : {}),
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: texts },
    });
    const id = must(result, "finalized").session.id;
    const at = iso(now());
    model.addSession(
      id,
      {
        files,
        verified: status !== null,
        status,
        started,
        completed,
        title,
        items: new Map(texts.map((text) => [text, { status: "pending", modified: at }])),
      },
      at,
    );
    if (reports) model.say(reports[0], { session: id, kind: reports[1], at: completed, now: at });
    return id;
  }

  savePage() {
    const { m, model } = this.a;
    const id = m.writePage([this.source]);
    const read = [...model.sessions.values()].filter(({ live, completed }) => live && completed <= iso(now()));
    const position = read.map(({ completed }) => completed).sort().at(-1);
    model.page = { id, source: this.source, review: new Set(), position, saved: iso(now()) };
    for (const [other, session] of model.sessions) session.passed = session.live && model.mayMatter(this.source, other);
  }

  send(from, to) {
    tick();
    const { bundle, file } = { bundle: from.m.file(), file: from.model.file() };
    to.m.import(bundle);
    to.model.hear(file);
  }

  step() {
    this.act();
    for (const { model } of [this.a, this.b]) model.unmark();
  }
  act() {
    const side = this.chance(0.6) ? this.a : this.b;
    const other = side === this.a ? this.b : this.a;
    const { m, model, db } = side;
    const { pick } = this;
    const id = pick([...model.sessions.keys()]);
    const session = model.sessions.get(id);
    const rule = pick(this.rules);
    const kind = pick(
      ("add add report report report report confirm withdraw void void restore restore files files retime delete send send send " +
        "link unlink close reopen edit tags mark mark hide hide hide show save project").split(" "),
    );
    this.log.push(`${side.name}:${kind}:${[...model.sessions.keys()].indexOf(id)}:${this.rules.indexOf(rule)}`);
    // The page's own Session stays, and only its owner changes it: what a file says of a cited one is `run-pairs`.
    const own = id === this.source;
    if (kind === "add") this.add(side);
    else if (kind === "report" && session.live) {
      const said = pick(["applied", "contradicted"]);
      const at = tick();
      must(m.store.updateSessionMetadata({ sessionId: id, [`${said}KnowledgeIds`]: [rule] }), "updated");
      model.say(rule, { session: id, kind: said, at: session.completed, now: at });
      model.touch(id, at, { content: false });
    } else if (kind === "confirm") {
      const at = tick();
      const input = { projectRoot: m.root, knowledgeId: rule, confirm: true };
      const { knowledge } = must(m.store.updateKnowledge(input), "knowledge_updated");
      model.say(rule, { session: null, kind: "manual_confirm", at: knowledge.lastConfirmedAt, now: at });
      model.rules.get(rule).modified = at;
      // The person has seen every doubt that was shown, so none is left.
      if (model.state(rule).doubts.length) this.differ(side, "a confirmation leaves a doubt", rule);
    } else if (kind === "withdraw") {
      const { confirmedAt, by } = model.state(rule);
      if (!confirmedAt || !by.includes(null)) return;
      const at = tick();
      const { withdrawn } = m.store.knowledgeService.withdrawConfirmation(m.projectId, rule, confirmedAt);
      if (!withdrawn) return this.differ(side, "the latest confirmation cannot be withdrawn", rule);
      model.said.get(rule).get(`person ${confirmedAt}`).reversed = at;
    } else if (((kind === "void" && session.live) || (kind === "restore" && !session.live)) && !(own && side === this.b)) {
      const at = tick();
      session.live = kind === "restore";
      const input = { sessionId: id, voided: !session.live, ...(session.live ? {} : { reason: "Fictional." }) };
      must(m.store.setSessionVoid(input), "session_void_updated");
      model.touch(id, at);
      if (session.live) session.passed = false;
      if (own) model.page.review.add(kind).add("updated");
    } else if (kind === "files" && session.live && !(own && side === this.b)) {
      const files = pick(FILES) ?? [FRAME];
      m.confirmFiles(id, files);
      const content = JSON.stringify([...(session.files ?? ["?"])].sort()) !== JSON.stringify([...files].sort());
      if (content) {
        session.passed = false;
        if (own) model.page.review.add("updated");
        session.files = files;
      }
      model.touch(id, iso(now()), { content });
    } else if (kind === "retime" && session.live && !own) {
      const at = tick();
      const completed = iso(Date.parse(session.completed) + pick([-90, -1, 1, 3, 1500]) * MINUTE);
      if (completed > at || (session.started && completed < session.started)) return;
      must(m.store.updateSessionMetadata({ sessionId: id, completedAt: completed }), "updated");
      session.passed = model.staysPassed(session, { ...session, completed });
      session.completed = completed;
      model.touch(id, at);
    } else if (kind === "delete" && !own && this.chance(0.5)) {
      tick();
      if (session.live) must(m.store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." }), "session_void_updated");
      must(m.store.deleteSession(id), "session_deleted");
      model.remove(id);
      this.leftovers(side, id);
    } else if (kind === "send") this.send(other, side);
    else if (kind === "link" || kind === "unlink") {
      const to = this.chance(0.7) ? this.source : pick([...model.sessions.keys()]);
      if (to === id) return;
      const at = tick();
      const input = { sessionId: id, relatedSessionId: to, relation: "related", linked: kind === "link" };
      const linked = m.store.linkSessions(input);
      if (linked.outcome !== "session_link_updated" || linked.duplicate) return;
      const key = [id, to].sort().join("|");
      const live = kind === "link";
      model.links.set(key, { live, modified: at });
      // The product moves `updated_at` of both ends, and an import takes a whole row by it.
      for (const end of [id, to]) model.touch(end, at, { content: false });
    } else if (kind === "close" || kind === "reopen") {
      const [was, will] = kind === "close" ? ["pending", "completed"] : ["completed", "pending"];
      const text = pick([...session.items].filter(([, item]) => item.status === was).map(([name]) => name));
      if (text === undefined || !session.live) return;
      const at = tick();
      const item = db.prepare("SELECT id FROM outstanding_items WHERE source_session_id = ? AND text = ?").get(id, text);
      m.store.updateOutstandingItemStatus(item.id, will);
      session.items.set(text, { status: will, modified: at });
    } else if (kind === "edit") {
      const change = this.chance(0.5) ? { title: `Fictional ${pick([1, 2])}` } : { appliesTo: pick([[FRAME], [QUEEN], [FRAME, QUEEN]]) };
      m.editRule(rule, change);
      const known = model.rules.get(rule);
      // An Agent's new text takes the mark along: the person marked another one.
      if (change.title !== undefined && change.title !== known.title) known.mark = false;
      Object.assign(known, change, { modified: iso(now()) });
    } else if (kind === "mark") {
      tick();
      const confirmed = this.chance(0.8);
      const marked = m.store.setKnowledgeConvention({ projectRoot: m.root, knowledgeId: rule, confirmed });
      if (marked.outcome === "knowledge_updated") model.rules.get(rule).mark = confirmed;
      else if (!model.state(rule).doubts.length) this.differ(side, "a mark is refused", JSON.stringify(marked));
    } else if (kind === "tags") {
      m.editRule(rule, { tags: [pick(["one", "two"])] });
      model.rules.get(rule).modified = iso(now());
    } else if (kind === "hide" || kind === "show") {
      const reminders = model.reminders();
      const name = pick(Object.keys(reminders));
      if (name === undefined || (name === "page" && side === this.b)) return;
      const [type, source] = this.keyOf(side, name);
      if (!m.item(type, source)) return;
      m.prefer(type, source, kind);
      if (kind === "hide") model.hidden.set(name, reminders[name]);
      else model.hidden.delete(name);
    } else if (kind === "save" && this.a.model.sessions.get(this.source).live && side === this.a) this.savePage();
    else if (kind === "project" && this.chance(0.3)) this.secondProject(side);
  }

  /** A second project with a Session, a rule, a report and a hidden reminder, deleted for good: nothing of it is left. */
  secondProject(side) {
    const { m, db } = side;
    const first = [m.root, m.projectId];
    const name = `Second ${this.count}-${this.log.length}`;
    m.addProject(name);
    const gone = m.projectId;
    const rule = m.rule([FRAME]);
    m.session({ files: [FRAME], contradicts: [rule], items: ["Fictional."] });
    m.prefer("knowledge", rule);
    this.advance(side);
    tick();
    m.store.updateProject(gone, { status: "paused" });
    must(m.store.deleteProject(gone, name), "project_deleted");
    [m.root, m.projectId] = first;
    for (const table of ["knowledge_feedback", "session_paths", "attention_preferences", "sessions"])
      if (db.prepare(`SELECT 1 FROM ${table} WHERE project_id = ?`).get(gone)) this.differ(side, `project left in ${table}`, gone);
  }
  leftovers({ db, name }, id) {
    if (db.prepare("SELECT 1 FROM knowledge_feedback WHERE instr(seen_json, ?)").get(id)) this.differ({ name }, "Session left in seen_json", id);
    for (const table of ["session_paths", "knowledge_feedback"])
      if (db.prepare(`SELECT 1 FROM ${table} WHERE session_id = ?`).get(id)) this.differ({ name }, `Session left in ${table}`, id);
  }

  keyOf(side, name) {
    if (name === "page") return ["knowledge_page", side.model.page.id];
    return name === "outstanding" || name === "metadata" ? [name, side.m.projectId] : ["knowledge", name];
  }

  /** Projections stop anywhere: nothing, one queue row, a full catch-up, a piece of a rebuild, or a reset. */
  advance(side) {
    const projection = this.pick(PROJECTIONS);
    const kind = this.pick(["none", "none", "one", "one", "all", "all", "walk", "walk", "walkall", "reset"]);
    const run = (work, maxEntities) => projector.runProjectionSlice(side.db, projection, work, { maxEntities });
    if (kind === "one") run("changes", 1);
    else if (kind === "walk") run("walk", 1);
    else if (kind === "all" || kind === "walkall") {
      run("walk", 1000);
      run("changes", 1000);
    } else if (kind === "reset" && this.chance(0.3)) {
      side.db.exec("BEGIN IMMEDIATE");
      projector.resetProjection(side.db, projection);
      side.db.exec("COMMIT");
    }
  }

  differ({ name }, what, detail) {
    this.tally[what] = (this.tally[what] ?? 0) + 1;
    if (this.differences.length < 6) this.differences.push(`seed ${this.seed} ${name} ${what}: ${detail}\n    ${this.log.slice(-12).join(" ")}`);
  }

  /** All six answers of one computer. */
  compare(side, seen) {
    const { m, model, db } = side;
    const same = (what, got, want) => {
      seen[what] = (seen[what] ?? 0) + 1;
      if (JSON.stringify(got) !== JSON.stringify(want)) this.differ(side, what, `${JSON.stringify(got)} not ${JSON.stringify(want)}`);
    };
    // 1, 2: what a record's own view says.
    for (const rule of this.rules) {
      const { knowledge } = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId: rule, view: "current" });
      const want = model.state(rule);
      same("1 confirmation state", [knowledge.lastConfirmedAt ?? null, Boolean(knowledge.review)], [want.confirmedAt, want.doubts.length > 0]);
      const counts = knowledge.evidence ?? {};
      same("2 counts", [counts.confirmed ?? counts.confirmedCount ?? 0, counts.contradicted ?? counts.contradictedCount ?? 0], [want.confirmed, want.contradicted]);
    }
    // 3, 5: the reminders, shown or hidden.
    // Every reader of a mark, and of "still counts", from the same facts.
    same("1 marks", this.rules.filter((id) => db.prepare("SELECT convention_confirmed_at AS at FROM knowledge WHERE id = ?").get(id).at), this.rules.filter((id) => model.rules.get(id).mark));
    const live = this.rules.map((id) => [...model.said.get(id).values()].filter((one) => model.counts(one)).length);
    same("2 live to every reader", this.rules.map((id) => db.prepare(`SELECT COUNT(*) AS n FROM knowledge_feedback f WHERE f.knowledge_id = ? AND ${LIVE_FEEDBACK_SQL("f")}`).get(id).n), live);
    const factors = m.store.searchIndex.evidenceFactors(this.rules);
    same("2 search factor", this.rules.map((id) => Number((factors.get(id) ?? 1).toFixed(6))), this.rules.map((id) => {
      const { doubts, confirmed } = model.state(id);
      return Number((doubts.length ? 0.7 : 1 + 0.04 * Math.min(confirmed, 5)).toFixed(6));
    }));
    const want = model.reminders();
    const got = {};
    for (const view of [undefined, "suppressed"])
      for (const item of m.attention(undefined, view).items) got[JSON.stringify([item.kind, item.sourceId])] = { hidden: view !== undefined, count: item.count };
    for (const name of [...this.rules, "outstanding", "metadata", ...(side === this.a ? ["page"] : [])]) {
      const item = got[JSON.stringify(this.keyOf(side, name))];
      if (name !== "page") same(name === "outstanding" ? "3 open items" : "5 reminder there", Boolean(item), Boolean(want[name]));
      if (!item || !want[name]) continue;
      if (want[name].count !== undefined) same(name === "outstanding" ? "3 open items" : "5 missing details", item.count, want[name].count);
      const stored = model.hidden.get(name);
      same(name === "page" ? "4 page reminder hidden" : "5 reminder hidden", item.hidden, stored?.text === want[name].text);
    }
    // 4: pages about a file, from the path projection and the pages, complete or said not to be.
    for (const file of [FRAME, QUEEN]) {
      const { complete, ids } = pagesByFile(db, m.projectId, [file]);
      const truth = side === this.a ? this.pagesAbout(model, file) : undefined;
      if (!truth) continue;
      const key = "4 pages by file";
      if (complete) same(key, ids, truth);
      else {
        seen[`${key}: said incomplete`] = (seen[`${key}: said incomplete`] ?? 0) + 1;
        if (JSON.stringify(ids) !== JSON.stringify(truth)) seen[`${key}: and it was wrong`] = (seen[`${key}: and it was wrong`] ?? 0) + 1;
      }
    }
    // 6: time.
    same("6 per day", db.prepare(whole.DAILY_SQL()).all(m.projectId).map((row) => ({ ...row })), model.daily());
    same("6 longest", db.prepare(whole.LONGEST_SQL()).get(m.projectId)?.ms ?? 0, model.longest());
    const at = iso(now() - Math.floor(this.random() * 60 * 24 * 3) * MINUTE);
    same("6 in progress", whole.crossing(db, m.projectId, at), model.crossing(at));
  }
  pagesAbout(model, file) {
    const near = [...model.sessions].filter(([, s]) => s.live && s.files?.includes(file)).map(([id]) => id);
    return near.some((id) => id === this.source || model.linked(id, this.source)) ? [model.page.id] : [];
  }

  /** Every projection taken to rest equals one built again. */
  rest(side) {
    const dump = () => PROJECTIONS.map(({ tables, aggregates }) => [...tables, ...aggregates].map((t) => side.db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all()));
    const settle = () => {
      for (const projection of PROJECTIONS)
        while (!projector.isProjectionCurrent(side.db, projection))
          for (const work of ["changes", "walk"]) projector.runProjectionSlice(side.db, projection, work, { maxEntities: 500 });
    };
    settle();
    const kept = JSON.stringify(dump());
    side.db.exec("BEGIN IMMEDIATE");
    for (const projection of PROJECTIONS) projector.resetProjection(side.db, projection);
    side.db.exec("COMMIT");
    settle();
    if (kept !== JSON.stringify(dump())) this.differ(side, "a projection at rest is not its rebuild", "");
  }
  close() {
    this.a.m.close();
    this.b?.m.close();
  }
}

/** The pages about these files: the path projection, then the pages themselves. */
export function pagesByFile(db, projectId, files, { ignoreGate = globalThis.p30Mutant === "the gate is ignored" } = {}) {
  return runReadTransaction(db, () => {
    const words = JSON.stringify(files.map((file) => [pathHash(projectId, file), file]));
    const { readable, completeness } = gate.projectionReadState(db, PROJECTIONS, [projectId]);
    return {
      complete: ignoreGate || (readable && completeness.state === "complete"),
      ids: db.prepare(whole.PAGES_BY_FILE()).all(projectId, words).map(({ id }) => id),
    };
  });
}
