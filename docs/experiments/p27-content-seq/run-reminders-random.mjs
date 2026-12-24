// C, random: 20,000 histories in two halves, and a third part whose seeds nobody had seen when the model was final. A
// history begins where the last one of its project ended: all five reminders over records are hidden at that moment;
// after every later write, a reminder must come back exactly when a model says that what it is about changed. The model
// keeps plain objects from the writes themselves; it runs no SQL and calls nothing of the product. Every Session here
// completed after both Knowledge records were written.
// Usage: node --no-warnings run-reminders-random.mjs 1|2|3 [histories of the half]
import process from "node:process";
import { check, finish, table } from "./report.mjs";
import { answer, inShards, mine, shard } from "./shards.mjs";
import { folder, Machine, tick } from "./machine.mjs";
import { ATTENTION_FACTS, DECIDED, useDatabase, WRONG } from "./reminder-extra.mjs";

const HALF = Number(process.argv[2] ?? 1);
const HISTORIES = Number(process.argv[3] ?? 10_000);
/** Histories of one project, and projects of one database. */
const [CHAIN, PROJECTS] = [20, 25];
/** Wrong versions are read again after every write, so only every n-th history does it. */
const SPOILED = 50;
const [FRAME, QUEEN, OTHER] = ["src/hive/frame.ts", "src/hive/queen.ts", "docs/other.md"];
const FILES = [[FRAME], [FRAME, OTHER], [QUEEN], [OTHER], [OTHER], null];

function generator(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

class History {
  constructor(machine, seed) {
    const random = generator(seed);
    this.pick = (list) => list[Math.floor(random() * list.length)];
    this.chance = (part) => random() < part;
    this.m = machine;
    this.seed = seed;
    /** The model: what each write said, by Session. */
    this.sessions = new Map();
    this.log = [];
  }

  begin() {
    const { m } = this;
    m.root = folder("project");
    m.projectId = m.store.addProject(`Fictional ${this.seed}`, m.root).id;
    m.store.updateProject(m.projectId, { status: "tracked" });
    this.rule = { id: m.rule([FRAME]), title: "Fictional rule", appliesTo: [FRAME] };
    this.doubted = { id: m.rule([QUEEN]), title: "Fictional rule", appliesTo: [QUEEN], conflicts: new Set() };
    this.gaps = [tick(60)];
    this.source = this.add({ files: [FRAME] });
    this.save();
    this.gaps.push(tick(60));
    this.add({ contradicts: true });
    for (let index = 0; index < 3; index += 1) this.add({ files: [FRAME], items: 1 });
    this.add({ files: null });
    for (let more = this.pick([0, 1, 2]); more > 0; more -= 1) this.add();
  }

  add({ files = this.pick(FILES), items = this.pick([0, 0, 1, 2]), contradicts = false, at } = {}) {
    const { m } = this;
    const texts = Array.from({ length: items }, (_, index) => `Fictional item ${this.sessions.size}-${index}`);
    const verified = this.chance(0.8);
    const id = m.session({
      files,
      items: texts,
      verified,
      at,
      ...(contradicts ? { contradicts: [this.doubted.id] } : {}),
    });
    this.sessions.set(id, {
      files,
      verified,
      live: true,
      open: new Set(texts),
      closed: new Set(),
      links: new Set(),
      passed: false,
    });
    if (contradicts) this.doubted.conflicts.add(id);
    return id;
  }

  save() {
    this.m.writePage([this.source]);
    this.review = new Set();
    // The Agent was shown every live Session that may be about the page, and no other: what an earlier writing was shown
    // for other sources says nothing about this one.
    for (const [id, session] of this.sessions) session.passed = session.live && this.mayMatter(id, session);
  }

  isRelated(id, { files }) {
    const source = this.sessions.get(this.source);
    if (source.links.has(id)) return true;
    return source.live && (files ?? []).some((file) => source.files.includes(file));
  }

  mayMatter(id, session) {
    return session.files === null || !this.sessions.get(this.source).live || this.isRelated(id, session);
  }

  /** What each reminder is about now: a text that changes exactly when one of its facts does. */
  facts() {
    const [hits, waiting, open, missing] = [[], [], [], []];
    for (const [id, session] of this.sessions) {
      if (!session.live) continue;
      if ((session.files ?? []).some((file) => this.rule.appliesTo.includes(file))) hits.push(id);
      if (id !== this.source && !session.passed && this.isRelated(id, session)) waiting.push(id);
      for (const item of session.open) open.push(item);
      if (session.files === null || !session.verified) missing.push(id);
    }
    const text = (...parts) =>
      JSON.stringify(parts.map((part) => (part instanceof Array || part instanceof Set ? [...part].sort() : part)));
    return {
      "Knowledge 可能過時": text(this.rule.title, this.rule.appliesTo, hits),
      "Knowledge 需要複查": text(this.doubted.title, this.doubted.appliesTo, this.doubted.conflicts),
      知識頁: text(this.review, waiting),
      未結項: text(open),
      缺資料: text(missing),
    };
  }

  step() {
    const { m, pick } = this;
    const ids = [...this.sessions.keys()];
    const id = pick(ids);
    const session = this.sessions.get(id);
    const kind = pick([
      "add",
      "add",
      "early",
      "early",
      "files",
      "files",
      "void",
      "void",
      "restore",
      "restore",
      "link",
      "unlink",
      "close",
      "reopen",
      "summary",
      "rule",
      "tags",
      "conflict",
      "save",
    ]);
    this.log.push(`${kind} ${ids.indexOf(id)}`);
    if (kind === "add") this.add();
    else if (kind === "early") this.add({ at: pick(this.gaps) });
    else if (kind === "conflict") this.add({ contradicts: true });
    else if (kind === "files" && session.live) {
      const files = pick(FILES) ?? [FRAME];
      m.confirmFiles(id, files);
      if (JSON.stringify([...(session.files ?? ["?"])].sort()) !== JSON.stringify([...files].sort())) {
        session.passed = false;
        if (id === this.source) this.review.add("updated");
      }
      session.files = files;
    } else if ((kind === "void" && session.live) || (kind === "restore" && !session.live)) {
      tick();
      session.live = kind === "restore";
      m.store.setSessionVoid({
        sessionId: id,
        voided: !session.live,
        ...(session.live ? {} : { reason: "Fictional." }),
      });
      if (session.live) session.passed = false;
      // Voiding and restoring count as changes of the source too (`touchSession` with `content`).
      if (id === this.source) this.review.add(kind).add("updated");
    } else if (kind === "link" || kind === "unlink") {
      const other = this.chance(0.7) ? this.source : pick(ids);
      if (other === id) return;
      const changes = { sessionId: id, relatedSessionId: other, relation: "related", linked: kind === "link" };
      tick();
      if (m.store.linkSessions(changes).outcome !== "session_link_updated") return;
      for (const [from, to] of [
        [id, other],
        [other, id],
      ])
        this.sessions.get(from).links[kind === "link" ? "add" : "delete"](to);
    } else if (kind === "close" || kind === "reopen") {
      const [from, to] = kind === "close" ? [session.open, session.closed] : [session.closed, session.open];
      const text = pick([...from]);
      if (text === undefined || !session.live) return;
      tick();
      const item = m.db
        .prepare("SELECT id FROM outstanding_items WHERE source_session_id = ? AND text = ?")
        .get(id, text);
      m.store.updateOutstandingItemStatus(item.id, kind === "close" ? "completed" : "pending");
      from.delete(text);
      to.add(text);
    } else if (kind === "summary" && session.live) {
      m.store.updateSessionTitle({ sessionId: id, title: `Fictional title ${tick()}` });
      if (id === this.source) this.review.add("updated");
    } else if (kind === "rule") {
      const rule = pick([this.rule, this.doubted]);
      const change = this.chance(0.5)
        ? { title: `Fictional ${pick([1, 2])}` }
        : { appliesTo: pick([[FRAME], [QUEEN], [FRAME, QUEEN]]) };
      m.editRule(rule.id, change);
      Object.assign(rule, change);
    } else if (kind === "tags") m.editRule(this.rule.id, { tags: [pick(["one", "two"])] });
    else if (kind === "save" && this.sessions.get(this.source).live) this.save();
  }

  /** Every reminder of the project now, by name: the revision the product gives it. */
  read() {
    const { items } = this.m.attention();
    const names = { outstanding: "未結項", metadata: "缺資料", knowledge_page: "知識頁" };
    const found = {};
    for (const { kind, sourceId, sourceRevision } of items) {
      const name =
        sourceId === this.rule.id
          ? "Knowledge 可能過時"
          : sourceId === this.doubted.id
            ? "Knowledge 需要複查"
            : names[kind];
      if (name) found[name] = sourceRevision;
    }
    return found;
  }
}

const readWith = (history, version) => {
  Object.assign(ATTENTION_FACTS, DECIDED, version);
  const found = history.read();
  Object.assign(ATTENTION_FACTS, DECIDED);
  return found;
};

function run(history, spoiled, tally) {
  history.log.length = 0;
  const versions = spoiled ? Object.keys(WRONG) : [];
  const was = {
    facts: history.facts(),
    found: history.last,
    wrong: versions.map((name) => readWith(history, WRONG[name])),
  };
  for (let steps = history.pick([1, 2, 3, 4]); steps > 0; steps -= 1) {
    history.step();
    const facts = history.facts();
    const found = (history.last = history.read());
    for (const name of Object.keys(facts)) {
      if (was.found[name] === undefined || found[name] === undefined) continue;
      const counts = (tally.judged[name] ??= { times: 0, changed: 0, alarm: 0, miss: 0 });
      const truth = facts[name] !== was.facts[name];
      const said = found[name] !== was.found[name];
      counts.times += 1;
      if (truth) counts.changed += 1;
      if (said === truth) continue;
      counts[said ? "alarm" : "miss"] += 1;
      if (tally.examples.length < 5)
        tally.examples.push(
          `${history.seed} ${name} ${said ? "誤" : "漏"} ${history.log.join(", ")} ${was.facts[name]} ${facts[name]}`,
        );
    }
    versions.forEach((version, at) => {
      const now = readWith(history, WRONG[version]);
      for (const name of Object.keys(facts))
        if (
          was.wrong[at][name] !== undefined &&
          now[name] !== undefined &&
          (now[name] !== was.wrong[at][name]) !== (facts[name] !== was.facts[name])
        )
          tally.wrong[version] = (tally.wrong[version] ?? 0) + 1;
    });
  }
}

if (shard) {
  const tally = { judged: {}, examples: [], wrong: {} };
  let machine;
  mine(Array.from({ length: HISTORIES / CHAIN }, (_, index) => index + 1)).forEach((project, index) => {
    // A fresh database now and then, so the later projects cost what the first ones do.
    if (index % PROJECTS === 0) {
      machine?.close();
      machine = new Machine();
      useDatabase(machine.db);
    }
    const history = new History(machine, HALF * 1_000_000 + project);
    history.begin();
    history.last = history.read();
    for (let at = 0; at < CHAIN; at += 1) run(history, (project * CHAIN + at) % SPOILED === 0, tally);
  });
  machine.close();
  await answer(tally);
}
const parts = await inShards(import.meta.url);
const names = Object.keys(parts[0].judged);
const sum = (of) => parts.reduce((total, part) => total + (of(part) ?? 0), 0);
console.log(
  `第 ${HALF} 半：${HISTORIES} 段歷史（${HISTORIES / CHAIN} 個專案各 ${CHAIN} 段），每段 1 到 4 步，每一步後比一次\n`,
);
const rows = names.map((name) => [
  name,
  ...["times", "changed", "alarm", "miss"].map((key) => sum((part) => part.judged[name]?.[key])),
]);
table(["提醒", "比對次數", "真的變了", "不該出現卻出現", "該出現卻隱藏"], rows);
const examples = parts.flatMap((part) => part.examples);
check(
  "每一次都和模型相同",
  rows.every(([, , , alarm, miss]) => alarm + miss === 0),
  examples.slice(0, 4).join("\n"),
);
check(
  "每種提醒都有變與不變的例子",
  rows.every(([, times, changed]) => changed > 0 && changed < times),
);
for (const name of Object.keys(WRONG)) {
  const times = sum((part) => part.wrong[name]);
  check(`錯版變紅「${name}」`, times > 0, `每 ${SPOILED} 段抽一段，${times} 次不同`);
}
finish();
