// A reference page service that keeps the decided behaviour with plain sets. It is not a design: it shows that the
// decided behaviour can hold all at once, and it is what the mutants are made of (`rules`).
import { contentOf, relevanceOf } from "./truth.mjs";

const LIMIT = 60;
const union = (left, right) => new Set([...left, ...right]);
const inOrder = (left, right) => (left.at === right.at ? (left.label < right.label ? -1 : 1) : left.at - right.at);

/** Every decision a mutant replaces. */
export const RULES = {
  /** Which relevance is passed over without being listed. */
  passes: (relevance) => relevance === "irrelevant",
  /** The first version: what it was shown, and what existed then and was not shown. */
  firstRead: ({ listed, existing }) => ({
    evidence: listed,
    unread: existing.filter((label) => !listed.includes(label)),
  }),
  /** What a mark or a save records, of what its read listed. */
  records: (listed) => listed,
  /** Whether a credential is still current. */
  current: (then, now) => then === now,
  /** A mark that names a Session its read did not list. */
  beyond: () => [],
  onRead: () => [],
  mergeSame: (ours, theirs) => union(ours.evidence, theirs.evidence),
  adopt: (ours, theirs) => new Set(theirs.evidence),
  warns: true,
};

export class ModelMachine {
  sessions = new Map();
  links = new Map();
  deleted = new Set();
  page = undefined;

  constructor(rules = RULES) {
    this.rules = rules;
  }

  facts() {
    const live = ([left, right]) => this.sessions.has(left) && this.sessions.has(right);
    return {
      sessions: this.sessions,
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

  /** The Sessions still to be listed, and the two groups that are only counted. */
  #split() {
    const { evidence, unread } = this.page;
    const split = { pending: [], unread: 0, irrelevant: 0 };
    for (const [label, relevance] of relevanceOf(this.facts())) {
      if (evidence.has(label)) continue;
      if (unread.has(label)) split.unread += 1;
      else if (this.rules.passes(relevance)) split.irrelevant += 1;
      else split.pending.push(label);
    }
    split.pending = this.#rows(split.pending).map((row) => row.label);
    return split;
  }

  /** What a credential depends on: the content, its sources, and the page's progress. New Sessions are not part of it. */
  #basis() {
    const { sections, evidence } = this.page;
    const sources = [...new Set(sections.flatMap((section) => section.sources))].sort();
    const state = sources.map((label) => {
      const source = this.sessions.get(label);
      return [label, source?.shown ?? null, source?.files ?? null];
    });
    return JSON.stringify([sections, state, [...evidence].sort()]);
  }

  status() {
    if (!this.page?.version) return { version: 0, fresh: false, newCount: 0 };
    const { pending, unread, irrelevant } = this.#split();
    return {
      version: this.page.version,
      fresh: pending.length === 0,
      newCount: pending.length,
      pending: this.page.requested ? undefined : pending,
      counts: { unread, irrelevant },
    };
  }

  request() {
    this.page ??= { version: 0, sections: [], evidence: new Set(), unread: new Set(), at: 0 };
    this.page.requested = true;
    return {};
  }

  read() {
    if (!this.page) return { refused: "no page" };
    const full = this.page.version === 0 || this.page.requested;
    const listed = full
      ? this.#shown()
          .slice(-LIMIT)
          .map((row) => row.label)
      : this.#split().pending.slice(0, LIMIT);
    this.page.evidence = union(this.page.evidence, this.rules.onRead(listed));
    const token = { version: this.page.version, basis: this.#basis(), listed, existing: [...this.sessions.keys()] };
    return { full, listed, token, counts: this.status().counts };
  }

  #record(listed) {
    const page = this.page;
    page.evidence = union(page.evidence, this.rules.records(listed, page, this));
  }

  #warned(moved) {
    return moved || !this.rules.warns ? {} : { warned: true };
  }

  mark({ token, through }) {
    if (!this.page?.version) return { refused: "no version" };
    const current = token !== undefined && this.rules.current(token.basis, this.#basis());
    if (current) this.#record(token.listed);
    this.page.evidence = union(this.page.evidence, this.rules.beyond(through, this));
    return this.#warned(current);
  }

  save({ token, sections, upsert, now }) {
    const page = this.page;
    if (!page) return { refused: "no page" };
    if (token && token.version !== page.version) return { refused: "version conflict" };
    if (upsert && !token) return { refused: "no token" };
    const current = token !== undefined && this.rules.current(token.basis, this.#basis());
    if (page.version === 0 && token) {
      const first = this.rules.firstRead(token);
      page.evidence = new Set(first.evidence);
      page.unread = new Set(first.unread);
    } else if (current) this.#record(token.listed);
    this.#write(upsert ? merged(page.sections, sections) : sections, now);
    return this.#warned(current);
  }

  web({ sections, now }) {
    if (!this.page) return { refused: "no page" };
    this.#write(sections, now);
    return {};
  }

  #write(sections, now) {
    Object.assign(this.page, { sections, version: this.page.version + 1, at: now, requested: false });
  }

  session(label, { at, files, related = [], now }) {
    this.sessions.set(label, { at, files, shown: true, rev: now });
    for (const other of related) this.link(label, other, true, now);
    return {};
  }

  change(label, values, now) {
    this.sessions.set(label, { ...this.sessions.get(label), ...values, rev: now });
    return {};
  }

  link(left, right, linked, now) {
    this.links.set(JSON.stringify([left, right].sort()), { linked, rev: now });
    return {};
  }

  remove(label) {
    this.sessions.delete(label);
    this.deleted.add(label);
    for (const key of this.links.keys()) if (JSON.parse(key).includes(label)) this.links.delete(key);
    this.page?.evidence.delete(label);
    this.page?.unread.delete(label);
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
    for (const [mine, theirs] of [
      [this.sessions, file.sessions],
      [this.links, file.links],
    ]) {
      for (const [key, value] of theirs) {
        if (this.deleted.has(key)) continue;
        if (!mine.has(key) || (newer && value.rev > mine.get(key).rev)) mine.set(key, { ...value });
      }
    }
    if (file.page) this.#importPage(globalThis.structuredClone(file.page), newer, localOnly);
    for (const label of this.deleted) {
      this.page?.evidence.delete(label);
      this.page?.unread.delete(label);
    }
    return { changed: before !== this.exported() };
  }

  #importPage(theirs, newer, localOnly) {
    const ours = this.page;
    if (!ours) {
      this.page = {
        ...theirs,
        evidence: this.rules.adopt({ evidence: new Set(), unread: new Set() }, theirs, localOnly),
      };
      return;
    }
    if (!newer) return;
    const unread = union(ours.unread, theirs.unread);
    if (contentOf(ours) === contentOf(theirs)) {
      const evidence = this.rules.mergeSame(ours, theirs, this);
      Object.assign(ours, { evidence, unread, version: Math.max(ours.version, theirs.version) });
      ours.at = Math.max(ours.at, theirs.at);
    } else if (theirs.at > ours.at || (theirs.at === ours.at && contentOf(theirs) > contentOf(ours))) {
      const version = Math.max(ours.version, theirs.version);
      this.page = { ...theirs, version, unread, evidence: this.rules.adopt(ours, theirs, localOnly) };
    }
  }

  /** The file as text, sorted: equal texts mean nothing was written. */
  exported() {
    const { page } = this;
    const sets = page && { ...page, evidence: [...page.evidence].sort(), unread: [...page.unread].sort() };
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
