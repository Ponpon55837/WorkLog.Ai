// A reference page service that keeps the decided behaviour with plain sets. It is not a design: it shows that the
// decided behaviour can hold all at once, and it is what the mutants are made of (`rules`).
import { citedBy, contentOf, filesKey, matters, relevanceOf } from "./truth.mjs";

const LIMIT = 60;
const union = (left, right) => new Set([...left, ...right]);
const without = (set, labels) => new Set([...set].filter((label) => !labels.has(label)));
const inOrder = (left, right) => (left.at === right.at ? (left.label < right.label ? -1 : 1) : left.at - right.at);

/** Every decision a mutant replaces. */
export const RULES = {
  /** The facts relevance and credentials are judged by. */
  seen: (facts) => facts,
  /** Which relevance is passed over without being listed, and the name it is counted under. */
  passes: (relevance) => !matters(relevance),
  counted: (relevance) => (relevance === "partial" ? "partialEvidence" : "confirmedUnrelated"),
  /** The first version: what it was shown, and what existed then and was not shown. */
  firstRead: ({ listed, files }) => ({
    evidence: listed,
    unread: [...files.keys()].filter((label) => !listed.includes(label)),
  }),
  unreadHistory: (shown, listed) => shown.length - listed.length,
  /** What a mark or a save records, of what its read listed. */
  records: (listed) => listed,
  /** How an import dates a page with the same content. */
  dates: (ours, theirs) => Math.max(ours, theirs),
  /** What a save passes in silence, of what its content made matter (`returned`, `known` to its read) and what waits. */
  silent: () => [],
  /** Of the sources a Web edit starts to cite, the ones that stay unchecked: no read of the whole page reached them. */
  unseen: (labels) => labels,
  /** What a Web edit records, and which Session it says was read. */
  web: ({ shown, cited, changed, waiting, returned }) =>
    shown.filter((label) => (cited.has(label) ? !changed.has(label) : !waiting.has(label) && !returned.has(label))),
  /** The evidence a Web edit takes back. */
  withdraws: ({ cited, changed, returned }) => [...returned, ...[...changed].filter((label) => cited.has(label))],
  webClaims: () => undefined,
  /** What the Session that maintained the page records, given the others still to be listed. */
  maintains: (label, others) => (others.length === 0 ? [label] : []),
  /** Whether a credential is still current. */
  current: (then, now) => then === now,
  /** A mark that names a Session its read did not list. */
  beyond: () => [],
  onRead: () => [],
  mergeSame: (ours, theirs) => union(ours.evidence, theirs.evidence),
  adopt: (ours, theirs) => new Set(theirs.evidence),
  importsUnread: (ours, theirs) => union(ours.unread, theirs.unread),
  warns: true,
  refuses: false,
};

export class ModelMachine {
  sessions = new Map();
  links = new Map();
  deleted = new Set();
  page = undefined;

  constructor(rules = RULES) {
    this.rules = rules;
  }

  /** Sessions in completion order. */
  facts() {
    const live = ([left, right]) => this.sessions.has(left) && this.sessions.has(right);
    return {
      sessions: new Map(this.#rows([...this.sessions.keys()]).map((row) => [row.label, row])),
      links: [...this.links]
        .filter(([, link]) => link.linked)
        .map(([key]) => JSON.parse(key))
        .filter(live),
      page: this.page && { version: this.page.version, sections: this.page.sections },
    };
  }

  #rows(labels) {
    return labels.map((label) => ({ label, ...this.sessions.get(label) })).sort(inOrder);
  }

  #shown() {
    return this.#rows([...this.sessions.keys()].filter((label) => this.sessions.get(label).shown));
  }

  #relevance() {
    return relevanceOf(this.rules.seen(this.facts()));
  }

  /** The Sessions still to be listed, before and after the position, and how many unrelated ones are only counted. */
  #split() {
    const { evidence, unread, position } = this.page;
    const split = { late: [], news: [], counts: {} };
    for (const [label, relevance] of this.#relevance()) {
      if (evidence.has(label) || unread.has(label)) continue;
      if (!position || inOrder({ label, ...this.sessions.get(label) }, position) > 0) split.news.push(label);
      else if (this.rules.passes(relevance)) {
        const name = this.rules.counted(relevance);
        split.counts[name] = (split.counts[name] ?? 0) + 1;
      } else split.late.push(label);
    }
    return split;
  }

  /** What a credential depends on: the content, its sources, and the page's progress. New Sessions are not part of it. */
  #basis() {
    const { sections, evidence } = this.page;
    const { sessions } = this.rules.seen(this.facts());
    const state = [...citedBy(this.page)].sort().map((label) => {
      const source = sessions.get(label);
      return [label, source?.shown ?? null, source?.files ?? null];
    });
    return JSON.stringify([sections, state, [...evidence].sort()]);
  }

  status() {
    if (!this.page?.version) return { version: 0, fresh: false, newCount: 0, late: [], news: [] };
    const { late, news } = this.#split();
    const newCount = late.length + news.length;
    return { version: this.page.version, fresh: newCount === 0, newCount, late, news, claimed: this.page.claimed };
  }

  request() {
    this.page ??= { version: 0, sections: [], evidence: new Set(), unread: new Set(), changed: new Set(), at: 0 };
    this.page.requested = true;
    return {};
  }

  read() {
    if (!this.page) return { refused: "no page" };
    const full = this.page.version === 0 || this.page.requested;
    const shown = this.#shown().map((row) => row.label);
    const { late, news, counts } = this.#split();
    const listed = full ? shown.slice(-LIMIT) : [...late.slice(0, LIMIT), ...news.slice(0, LIMIT)];
    const unreadHistory = this.rules.unreadHistory(shown, listed);
    this.page.evidence = union(this.page.evidence, this.rules.onRead(listed));
    const files = new Map([...this.sessions].map(([label, session]) => [label, filesKey(session)]));
    const token = { version: this.page.version, basis: this.#basis(), listed, late, files, upTo: this.#newest() };
    return { full, listed, token, counts: this.page.version === 0 ? { unreadHistory } : counts };
  }

  /** The latest time anything here was received. */
  #newest() {
    return Math.max(0, ...[...this.sessions.values()].map((session) => session.rev));
  }

  #record({ listed, late, upTo }) {
    const { page } = this;
    page.knownAt = Math.max(page.knownAt ?? 0, upTo);
    const cut = late.length > LIMIT;
    const recorded = [...this.rules.records(listed, page, this, { cut, late })];
    page.evidence = union(page.evidence, recorded);
    page.changed = without(page.changed, new Set(listed));
    this.#reach(recorded);
  }

  /** The position and the claim go to the newest of these, never back. */
  #reach(labels) {
    const newest = this.#rows(labels.filter((label) => this.sessions.has(label))).at(-1);
    if (!newest || (this.page.position && inOrder(newest, this.page.position) <= 0)) return;
    this.page.position = { at: newest.at, label: newest.label };
    this.page.claimed = newest.label;
  }

  #warned(moved) {
    return moved || !this.rules.warns ? {} : { warned: true };
  }

  mark({ token, through }) {
    if (!this.page?.version) return { refused: "no version" };
    const current = token !== undefined && this.rules.current(token.basis, this.#basis());
    if (!current && this.rules.refuses) return { refused: "stale" };
    if (current) this.#record(token);
    this.page.evidence = union(this.page.evidence, this.rules.beyond(through, this));
    return this.#warned(current);
  }

  save({ token, sections, upsert, now }) {
    const page = this.page;
    if (!page) return { refused: "no page" };
    if (token && token.version !== page.version) return { refused: "version conflict" };
    if (upsert && !token) return { refused: "no token" };
    const current = token !== undefined && this.rules.current(token.basis, this.#basis());
    const before = this.#standing();
    if (page.version === 0 && token) {
      const first = this.rules.firstRead(token);
      page.evidence = new Set(first.evidence);
      page.unread = new Set(first.unread);
      page.knownAt = token.upTo;
      this.#reach(token.listed);
    } else if (current) this.#record(token);
    this.#write(upsert ? merged(page.sections, sections) : sections, now);
    const { waiting } = before;
    const returned = this.#returned(before);
    const known = [...returned].filter((label) => token?.files.get(label) === filesKey(this.sessions.get(label)));
    const passed = this.rules.silent({ credential: current, returned, known, waiting });
    page.evidence = union(page.evidence, passed);
    return this.#warned(current);
  }

  web({ sections, now }) {
    if (!this.page) return { refused: "no page" };
    const { page } = this;
    const cited = citedBy(page);
    const before = this.#standing();
    this.#write(sections, now);
    const unseen = [...citedBy(page)].filter(
      (label) => !cited.has(label) && !page.evidence.has(label) && this.sessions.get(label)?.rev > page.knownAt,
    );
    const returned = this.#returned(before);
    const shown = this.#shown().map((row) => row.label);
    const checked = this.rules.web({ shown, cited, changed: page.changed, waiting: before.waiting, returned });
    const withdrawn = new Set(this.rules.withdraws({ cited, changed: page.changed, returned }));
    page.evidence = union(without(page.evidence, withdrawn), checked);
    page.changed = union(page.changed, this.rules.unseen(unseen));
    page.position = { at: now, label: "\uffff" };
    page.claimed = this.rules.webClaims(shown);
    return {};
  }

  /** Before the position: the Sessions that wait to be listed, and the unrelated ones. No version has no position. */
  #standing() {
    const { late, news } = this.#split();
    const after = new Set(news);
    const unrelated = [...this.#relevance()].filter(([label, value]) => this.rules.passes(value) && !after.has(label));
    return { waiting: new Set(late), unrelated: unrelated.map(([label]) => label) };
  }

  /** The Sessions passed as unrelated that the content now makes matter. */
  #returned({ unrelated }) {
    const relevance = this.#relevance();
    return new Set(unrelated.filter((label) => relevance.has(label) && !this.rules.passes(relevance.get(label))));
  }

  #write(sections, now) {
    this.page.knownAt ??= this.#newest();
    Object.assign(this.page, { sections, version: this.page.version + 1, at: now, requested: false });
  }

  session(label, { at, files, related = [], maintains, now }) {
    this.sessions.set(label, { at, files, shown: true, rev: now });
    for (const other of related) this.link(label, other, true, now);
    if (!maintains) return {};
    const { late, news } = this.#split();
    const others = [...late, ...news].filter((other) => other !== label);
    const recorded = this.rules.maintains(label, others);
    this.page.evidence = union(this.page.evidence, recorded);
    this.#reach(recorded);
    return {};
  }

  change(label, values, now) {
    this.#put(label, { ...this.sessions.get(label), ...values, rev: now });
    return {};
  }

  /** Another file list makes it a new arrival. */
  #put(label, row) {
    const was = this.sessions.get(label);
    this.sessions.set(label, row);
    if (!this.page || !was || filesKey(was) === filesKey(row)) return;
    this.page.unread.delete(label);
    if (citedBy(this.page).has(label)) this.page.changed.add(label);
  }

  #forget(label) {
    if (!this.page) return;
    for (const set of [this.page.evidence, this.page.unread, this.page.changed]) set.delete(label);
    if (this.page.claimed === label) this.page.claimed = undefined;
  }

  link(left, right, linked, now) {
    this.links.set(JSON.stringify([left, right].sort()), { linked, rev: now });
    return {};
  }

  remove(label) {
    this.sessions.delete(label);
    this.deleted.add(label);
    for (const key of this.links.keys()) if (JSON.parse(key).includes(label)) this.links.delete(key);
    this.#forget(label);
    return {};
  }

  file() {
    const { sessions, links, page } = this;
    return globalThis.structuredClone({ sessions, links, page });
  }

  import(file, { strategy }) {
    const before = this.exported();
    const localOnly = [...this.sessions.keys()].filter((label) => !file.sessions.has(label));
    const newer = strategy === "newer-wins";
    for (const [mine, theirs, put] of [
      [this.sessions, file.sessions, (label, row) => this.#put(label, row)],
      [this.links, file.links, (key, row) => this.links.set(key, row)],
    ]) {
      for (const [key, value] of theirs) {
        if (this.deleted.has(key)) continue;
        if (!mine.has(key) || (newer && value.rev > mine.get(key).rev)) put(key, { ...value });
      }
    }
    if (file.page) this.#importPage(globalThis.structuredClone(file.page), newer, localOnly);
    for (const label of this.deleted) this.#forget(label);
    return { changed: before !== this.exported() };
  }

  #importPage(theirs, newer, localOnly) {
    const ours = this.page;
    if (!ours) {
      this.page = {
        ...theirs,
        evidence: this.rules.adopt({ evidence: new Set(), unread: new Set() }, theirs, localOnly),
        unread: this.rules.importsUnread({ unread: new Set() }, theirs),
      };
      return;
    }
    if (!newer) return;
    const unread = this.rules.importsUnread(ours, theirs);
    const changed = union(ours.changed, theirs.changed);
    if (contentOf(ours) === contentOf(theirs)) {
      const evidence = this.rules.mergeSame(ours, theirs, this);
      Object.assign(ours, { evidence, unread, changed, version: Math.max(ours.version, theirs.version) });
      ours.at = this.rules.dates(ours.at, theirs.at);
    } else if (theirs.at > ours.at || (theirs.at === ours.at && contentOf(theirs) > contentOf(ours))) {
      const version = Math.max(ours.version, theirs.version);
      this.page = { ...theirs, version, unread, changed, evidence: this.rules.adopt(ours, theirs, localOnly) };
    }
  }

  /** The file as text, sorted: equal texts mean nothing was written. */
  exported() {
    const { page } = this;
    const sorted = ({ evidence, unread, changed }) =>
      Object.fromEntries(Object.entries({ evidence, unread, changed }).map(([name, set]) => [name, [...set].sort()]));
    const sets = page && { ...page, ...sorted(page) };
    const text = (label) => `Fictional ${label}.`;
    return JSON.stringify([
      [...this.sessions].sort().map(([key, row]) => [text(key), row]),
      [...this.links].sort(),
      sets,
    ]);
  }
}

export function merged(sections, updates) {
  const byHeading = new Map([...sections, ...updates].map((section) => [section.heading, section]));
  return [...byHeading.values()];
}

/** Two model machines behind the interface `run` in sequences.mjs drives. */
export class ModelWorld {
  constructor(rules = {}) {
    const all = { ...RULES, ...rules };
    this.machines = { a: new ModelMachine(all), b: new ModelMachine(all) };
  }

  async facts(on) {
    return globalThis.structuredClone(this.machines[on].facts());
  }

  async status(on) {
    return globalThis.structuredClone(this.machines[on].status());
  }

  async act(on, op, input) {
    const machine = this.machines[on];
    if (op === "session") return machine.session(input.label, input);
    if (op === "files") return machine.change(input.label, { files: input.files }, input.now);
    if (op === "void") return machine.change(input.label, { shown: !input.voided }, input.now);
    if (op === "link") return machine.link(input.left, input.right, input.linked, input.now);
    if (op === "delete") return machine.remove(input.label);
    return machine[op](input);
  }

  async file(on) {
    return this.machines[on].file();
  }

  async import(to, file, options) {
    return this.machines[to].import(globalThis.structuredClone(file), options);
  }

  async exported(on) {
    return this.machines[on].exported();
  }

  async close() {}
}
