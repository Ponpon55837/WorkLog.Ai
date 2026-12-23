// Seeded steps on two machines, the ledger of what was listed to whom, the properties after every step, and shrinking.
// The model and the product run the same steps. A step whose Sessions or credential do not exist does nothing, so every
// subsequence is a valid sequence.
import {
  checkedByEdit,
  citedBy,
  contentOf,
  countsAreRight,
  filesKey,
  leaksOf,
  matters,
  newlyMattering,
  relevanceOf,
  sourceFiles,
} from "./truth.mjs";

export const MACHINES = ["a", "b"];
const START = Date.UTC(2030, 0, 1, 12);
const MINUTE = 60_000;
const INSUFFICIENT = "資料不足";
const HEADINGS = ["Harbor", "Lantern", "Orchard"];
const POOL = ["src/harbor.ts", "src/lantern.ts", "src/orchard.ts", "docs/notes.md"];

export const PROPERTIES = [
  "K1 fresh hides nothing",
  "K2 a claim names only listed Sessions",
  "K2 unread history is not new data",
  "K2 irrelevant is only counted",
  "K2 the counts are right",
  "K3 reading and marking ends",
  "K3 nothing marked is given again",
  "K4 a stale credential moves nothing",
  "K4 a stale credential is warned about",
  "K5 a repeated import writes nothing",
  "K5 a reading counts only for its content",
  "K6 an export holds nothing deleted",
  "(extra) a read alone marks nothing",
];

/** mulberry32: a 32-bit seed gives the whole sequence. */
export function randomOf(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function generate({ seed, steps }) {
  const random = randomOf(seed);
  const below = (count) => Math.floor(random() * count);
  const pick = (list) => list[below(list.length)];
  let labels = 0;
  let texts = 0;
  const label = () => `s${random() < 0.6 ? Math.max(labels - 1 - below(5), 0) : below(Math.max(labels, 1))}`;
  const files = () => {
    const kind = random();
    if (kind < 0.2) return null;
    if (kind < 0.25) return [];
    return kind < 0.65 ? [pick(POOL)] : [`src/alone-${labels}.ts`];
  };
  const session = (on, extra = {}) => ({
    op: "session",
    on,
    label: `s${labels++}`,
    files: files(),
    // Every step is a minute, so an age of whole minutes often gives the same millisecond as an older Session.
    ago: random() < 0.5 ? 0 : 1 + below(25),
    related: random() < 0.15 && labels > 1 ? [label()] : [],
    ...extra,
  });
  const sections = () =>
    HEADINGS.slice(0, 1 + below(3)).map((heading) => ({
      heading,
      text: random() < 0.3 ? 0 : (texts += 1),
      cites: Array.from({ length: random() < 0.1 ? 0 : 1 + below(2) }, label),
    }));
  const agent = () => pick(["one", "one", "two"]);
  const across = () => {
    const from = pick(MACHINES);
    return { from, to: from === "a" ? "b" : "a" };
  };
  const way = () => ({ strategy: random() < 0.8 ? "newer-wins" : "merge", entry: pick(["bundle", "stream"]) });
  const makers = [
    [8, () => session(pick(MACHINES))],
    [1, () => session(pick(MACHINES), { ago: 0, maintains: true })],
    [3, () => ({ op: "files", on: pick(MACHINES), label: label(), files: files() ?? [pick(POOL)] })],
    [2, () => ({ op: "link", on: pick(MACHINES), left: label(), right: label(), linked: random() < 0.7 })],
    [2, () => ({ op: "void", on: pick(MACHINES), label: label(), voided: random() < 0.5 })],
    [1, () => ({ op: "delete", on: pick(MACHINES), label: label() })],
    [7, () => ({ op: "read", on: pick(MACHINES), agent: agent(), only: random() < 0.4 })],
    [5, () => ({ op: "mark", on: pick(MACHINES), agent: agent(), how: "token" })],
    [1, () => ({ op: "mark", on: pick(MACHINES), agent: agent(), how: pick(["bare", "beyond"]) })],
    [2, () => ({ op: "save", on: pick(MACHINES), agent: agent(), how: "full", sections: sections() })],
    [2, () => ({ op: "save", on: pick(MACHINES), agent: agent(), how: "part", sections: sections().slice(-1) })],
    [1, () => ({ op: "save", on: pick(MACHINES), agent: agent(), how: "blind", sections: sections() })],
    [1, () => ({ op: "web", on: pick(MACHINES), sections: sections() })],
    [1, () => ({ op: "request", on: pick(MACHINES) })],
    [4, () => ({ op: "import", ...across(), ...way() })],
  ];
  const weighted = makers.flatMap(([weight, make]) => Array(weight).fill(make));
  const sequence = Array.from({ length: 2 + below(4) }, () => session("a"));
  if (seed % 10 === 0) sequence.unshift({ op: "burst", on: "a", label: "old", count: 70, files: files(), ago: 60 });
  sequence.push(
    { op: "request", on: "a" },
    { op: "read", on: "a", agent: "one" },
    { op: "save", on: "a", agent: "one", how: "full", sections: sections() },
  );
  if (random() < 0.4) sequence.push(session("b", { ago: 10 }));
  sequence.push({ op: "import", from: "a", to: "b", strategy: "newer-wins", entry: "bundle" });
  while (sequence.length < steps) sequence.push(pick(weighted)());
  return sequence;
}

/**
 * What one machine's page owes its readers.
 *   given    listed on this page, on either machine
 *   books    content -> what accounts for a Session under that content: `listed` to a reader, `checked` by the person who
 *            made a Web edit, `limited` by the decided limit of a save with a credential: it was unrelated
 *            when that credential was read, and that save's own content made it matter
 *   unread   older than the first read; `firm` when that read is known
 *   adopted  what was unread when the content came with a file, and that file's citations and sources; once these are
 *            others here, each of the unread may be listed once (`reopened`)
 *   changed  its files changed while the page cited it, and no read listed it since
 */
const newLedger = () => ({
  given: new Set(),
  books: new Map(),
  unread: new Set(),
  firm: true,
  adopted: undefined,
  reopened: new Set(),
  changed: new Set(),
});
const bookOf = ({ books }, content) => {
  if (!books.has(content)) books.set(content, { listed: new Set(), checked: new Set(), limited: new Set() });
  return books.get(content);
};
const addAll = (set, labels) => labels.forEach((label) => set.add(label));
const addBook = (into, from) => Object.keys(into).forEach((kind) => addAll(into[kind], [...from[kind]]));
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const EMPTY = { version: 0, fresh: false, newCount: 0, late: [], news: [] };
const pendingOf = ({ late, news }) => [...late, ...news];

class Run {
  /** property -> its first breach { index, step, detail }, and `every` one of them. */
  breaches = new Map();
  own = new Set();
  removed = new Set();
  clock = START;
  index = 0;
  step = undefined;
  /** Every read, in order: { on, full, listed, asNew, counts }. */
  reads = [];
  #credentials = new Map();
  #machines = Object.fromEntries(
    MACHINES.map((on) => [on, { ledger: newLedger(), changes: [], facts: undefined, status: EMPTY }]),
  );

  constructor(world, only) {
    this.world = world;
    this.only = only;
  }

  statusOf(on) {
    return this.#machines[on].status;
  }

  found(property, detail) {
    if (this.only !== undefined && this.only !== property) return;
    const breach = { index: this.index, step: this.step, detail };
    if (!this.breaches.has(property)) this.breaches.set(property, { ...breach, every: [] });
    this.breaches.get(property).every.push(breach);
  }

  async start() {
    for (const on of MACHINES) this.#machines[on].facts = await this.world.facts(on);
  }

  async take(step) {
    this.step = step;
    this.clock += MINUTE;
    if (step.op === "import") await this.#import(step);
    else if (step.op === "read") await this.#read(step.on, step.agent, step.only);
    else {
      const machine = this.#machines[step.on];
      const input = this.#inputOf(step, machine);
      if (!input) return;
      const before = { status: machine.status, facts: machine.facts, changes: machine.changes.length };
      const result = await this.world.act(step.on, step.op === "burst" ? "session" : step.op, input[0]);
      for (const more of input.slice(1)) await this.world.act(step.on, "session", more);
      await this.#look(step.on, step.agent ?? "elsewhere");
      if (step.op === "web") this.#checked(machine, before);
      if (step.op === "mark" || step.op === "save") this.#credited(step, machine, before, result);
      if (!before.status.version && machine.status.version) this.#firstVersion(step, machine, before);
      if (step.op === "delete") {
        this.removed.add(step.label);
        await this.#exports(step.on);
      }
      this.#judge(machine);
    }
  }

  /** The inputs of the world's operation, or undefined when the step has nothing to act on. */
  #inputOf(step, { facts, status }) {
    const now = this.clock;
    const has = (label) => facts.sessions.has(label);
    const shown = (label) => facts.sessions.get(label)?.shown === true;
    if (step.op === "session" || step.op === "burst") {
      if (step.maintains && status.version) this.own.add(step.label);
      const labels =
        step.op === "burst" ? Array.from({ length: step.count }, (_, i) => `${step.label}.${i}`) : [step.label];
      return labels.map((label, i) => ({
        label,
        files: step.files ?? null,
        related: (step.related ?? []).filter((other) => other !== label && shown(other)),
        maintains: Boolean(step.maintains && status.version),
        at: now - (step.ago ?? 0) * MINUTE + (step.op === "burst" ? i : 0),
        now: now + i,
      }));
    }
    if (step.op === "files") return shown(step.label) ? [{ label: step.label, files: step.files, now }] : undefined;
    if (step.op === "link") {
      const { left, right, linked } = step;
      return left !== right && shown(left) && shown(right) ? [{ left, right, linked, now }] : undefined;
    }
    if (step.op === "void") {
      const { label, voided } = step;
      return has(label) && shown(label) === voided ? [{ label, voided, now }] : undefined;
    }
    if (step.op === "delete") return has(step.label) ? [{ label: step.label, now }] : undefined;
    // The page starts on machine a and travels: two pages made apart would be two pages.
    if (step.op === "request") return step.on === "a" || facts.page ? [{ now }] : undefined;
    if (!facts.page) return undefined;
    const sections = step.sections?.map(({ heading, text, cites }) => {
      const sources = [...new Set(cites.filter(shown))];
      return { heading, content: sources.length > 0 ? `Text ${text}.` : INSUFFICIENT, sources };
    });
    if (step.op === "web") return [{ sections, now }];
    const credential = this.#credentials.get(`${step.on}/${step.agent}`);
    if (step.how === "blind") return [{ sections, now }];
    if (step.how === "beyond") return [{ through: [...facts.sessions.keys()].filter(shown).at(-1), beyond: true, now }];
    if (!credential) return undefined;
    const { token, through } = credential;
    if (step.op === "mark") return [{ through, now, ...(step.how === "bare" ? {} : { token }) }];
    return [{ token, sections, now, ...(step.how === "part" ? { through, upsert: true } : {}) }];
  }

  /** Reads one machine again and notes whether the step moved the page's progress or what a credential rests on. */
  async #look(on, by) {
    const machine = this.#machines[on];
    const before = { facts: machine.facts, status: machine.status };
    const content = contentOf(before.facts.page);
    machine.facts = await this.world.facts(on);
    machine.status = await this.world.status(on);
    const moved = this.#lost(before.status, machine);
    if (moved.length > 0 || basisOf(before.facts) !== basisOf(machine.facts)) machine.changes.push({ by, moved });
    const { ledger } = machine;
    const cited = citedBy(before.facts.page);
    for (const [label, session] of machine.facts.sessions) {
      const was = before.facts.sessions.get(label);
      if (!was || filesKey(was) === filesKey(session)) continue;
      // Other files make it a new arrival here.
      ledger.unread.delete(label);
      if (cited.has(label)) ledger.changed.add(label);
    }
    // An edit made here keeps what accounted for the old content; an import settles it itself.
    const next = contentOf(machine.facts.page);
    if (by !== "an import" && next !== content) addBook(bookOf(ledger, next), bookOf(ledger, content));
    this.#reopen(machine);
    const { claimed } = machine.status;
    if (claimed && !ledger.given.has(claimed) && !this.own.has(claimed)) {
      this.found("K2 a claim names only listed Sessions", { checkedThrough: claimed });
    }
  }

  #reopen({ facts, ledger }) {
    const { adopted, reopened } = ledger;
    if (adopted && adopted.sources !== sourcesOf(facts)) addAll(reopened, adopted.unread);
  }

  /** The Sessions a page was still offering and offers no more, although its content does not account for them. */
  #lost(before, { facts, status }) {
    if (!facts.page || !before.version) return [];
    const relevance = relevanceOf(facts);
    const offered = new Set(pendingOf(status));
    // One read lists 60; what is behind them waits, and the page's own count says so.
    if (status.newCount > offered.size) return [];
    return pendingOf(before).filter((label) => !offered.has(label) && matters(relevance.get(label)));
  }

  /** After a Web edit the person's own check replaces the earlier ones. */
  #checked({ facts, ledger }, before) {
    const book = bookOf(ledger, contentOf(facts.page));
    book.checked = checkedByEdit(before.facts, before.status, facts, ledger.changed);
    book.limited = new Set();
    for (const label of citedBy(before.facts.page)) if (ledger.changed.has(label)) book.listed.delete(label);
  }

  #credited(step, machine, before, result) {
    const credential = this.#credentials.get(`${step.on}/${step.agent}`);
    if (!credential || !["token", "full", "part"].includes(step.how)) return;
    if (this.#stale(step, machine, before, result, credential) || result.refused || !before.status.version) return;
    // The page is judged against its sources as they are from here on.
    const { facts, ledger, status } = machine;
    const { limited } = bookOf(ledger, contentOf(facts.page));
    const relevance = relevanceOf(facts);
    if (status.late.length === 0) {
      for (const label of limited) if (!matters(relevance.get(label))) limited.delete(label);
    }
    if (contentOf(before.facts.page) !== contentOf(facts.page)) {
      const known = (label) => credential.files.get(label) === filesKey(before.facts.sessions.get(label));
      addAll(limited, [...newlyMattering(before.facts, before.status, facts)].filter(known));
    }
  }

  /** Whether somebody else moved what the credential rests on since its read; if so, K4. */
  #stale(step, machine, before, result, credential) {
    // What this Agent changed itself is not "changed by somebody else", and a basis that is back as it was is the one read.
    const others = machine.changes.slice(credential.changes, before.changes).filter(({ by }) => by !== step.agent);
    const exists = (label) => machine.facts.sessions.has(label);
    const moved = [...new Set(others.flatMap((change) => change.moved))].filter(exists);
    const sources = basisChanges(credential.facts, before.facts);
    if (others.length === 0 || (sources.length === 0 && moved.length === 0)) return false;
    const why = {
      on: step.on,
      write: `${step.op} ${step.how}`,
      changedBy: [...new Set(others.map(({ by }) => by))],
      ...(moved.length > 0 ? { alreadyReviewed: moved } : {}),
      ...(sources.length > 0 ? { changed: sources } : {}),
    };
    if (result.refused) {
      // Only other content, or a Session that is gone, is a reason to refuse.
      const { version, facts } = credential;
      const usable = version === before.facts.page.version && allStillShown(facts, before.facts);
      if (usable) this.found("K4 a stale credential is warned about", { ...why, refused: result.refused });
      return true;
    }
    const lost = this.#lost(before.status, machine);
    if (lost.length > 0) this.found("K4 a stale credential moves nothing", { ...why, noLongerOffered: lost });
    if (!result.warned) this.found("K4 a stale credential is warned about", { ...why, answered: "no warning" });
    return true;
  }

  #firstVersion(step, { ledger }, before) {
    const credential = ["full", "part"].includes(step.how) && this.#credentials.get(`${step.on}/${step.agent}`);
    const existing = [...(credential ? credential.files : before.facts.sessions).keys()];
    ledger.unread = new Set(existing.filter((label) => !ledger.given.has(label)));
    ledger.firm = Boolean(credential);
  }

  async #read(on, agent, only) {
    const machine = this.#machines[on];
    const { ledger, facts, status } = machine;
    if (!facts.page) return undefined;
    const read = await this.world.act(on, "read", { only: Boolean(only), now: this.clock });
    if (read.refused) return undefined;
    const asNew = read.asNew ?? (read.full ? [] : read.listed);
    const relevance = status.version ? relevanceOf(facts) : new Map();
    if (!read.full && status.version) {
      const { firm, unread, given, reopened } = ledger;
      const old = asNew.filter((label) => firm && unread.has(label) && !given.has(label) && !reopened.has(label));
      if (old.length > 0) this.found("K2 unread history is not new data", old);
      // New ones are listed whatever they are; of the ones before the position, only those that matter.
      const passed = asNew.filter((label) => status.late.includes(label) && !matters(relevance.get(label)));
      if (passed.length > 0) this.found("K2 irrelevant is only counted", passed);
    }
    const counts = read.counts ?? {};
    if (!countsAreRight(facts, { version: status.version, listed: read.listed, said: counts })) {
      this.found("K2 the counts are right", {
        said: counts,
        listed: read.listed.length,
        sessions: facts.sessions.size,
      });
    }
    this.reads.push({ on, full: read.full, listed: read.listed, asNew, counts });
    addAll(ledger.given, read.listed);
    addAll(bookOf(ledger, contentOf(facts.page)).listed, read.listed);
    for (const label of read.listed) ledger.changed.delete(label);
    // null: this read is marked with its credential alone.
    const through = read.through === undefined ? asNew.at(-1) : read.through;
    const files = new Map([...facts.sessions].map(([label, session]) => [label, filesKey(session)]));
    this.#credentials.set(`${on}/${agent}`, {
      token: read.token,
      through,
      files,
      version: facts.page.version,
      facts,
      changes: machine.changes.length,
    });
    await this.#look(on, agent);
    if (!same([status.fresh, status.newCount], [machine.status.fresh, machine.status.newCount])) {
      this.found("(extra) a read alone marks nothing", { before: status, after: machine.status });
    }
    this.#judge(machine);
    return { ...read, asNew, through };
  }

  async #import({ from, to, strategy, entry }) {
    const [source, target] = [this.#machines[from], this.#machines[to]];
    const file = await this.world.file(from);
    const hadPage = target.facts.page !== undefined;
    const content = contentOf(target.facts.page);
    await this.world.import(to, file, { strategy, entry, now: this.clock });
    if (source.facts.page) addAll(target.ledger.given, [...source.ledger.given]);
    await this.#look(to, "an import");
    if (source.facts.page) {
      const theirs = contentOf(source.facts.page);
      addBook(bookOf(target.ledger, theirs), bookOf(source.ledger, theirs));
      addAll(target.ledger.unread, [...source.ledger.unread]);
      if (!hadPage || content !== contentOf(target.facts.page)) {
        target.ledger.adopted = { unread: [...target.ledger.unread], sources: sourcesOf(source.facts) };
        // What the file's own page may list again, this one may too.
        target.ledger.reopened = new Set(source.ledger.reopened);
        this.#reopen(target);
      }
      target.ledger.firm = source.ledger.firm && (target.ledger.firm || !hadPage);
    }
    this.#judge(target);
    const written = await this.world.exported(to);
    const again = await this.world.import(to, file, { strategy, entry, now: this.clock + 1 });
    const rewritten = await this.world.exported(to);
    if ((again.changed || written !== rewritten) && !onlyRequestReturns(written, rewritten)) {
      this.found("K5 a repeated import writes nothing", { from, to, strategy, entry });
    }
    await this.#look(to, "an import");
    this.#judge(target);
    await this.#exports(to);
  }

  #judge({ facts, status, ledger }) {
    if (!status.version || !facts.page || !status.fresh) return;
    const { listed, checked, limited } = bookOf(ledger, contentOf(facts.page));
    const accounted = { ...ledger, evidence: new Set([...listed, ...checked, ...limited]), own: this.own };
    for (const { property, ...leak } of leaksOf(facts, accounted)) this.found(property, leak);
  }

  async #exports(on) {
    if (this.removed.size === 0) return;
    const { facts } = this.#machines[on];
    const text = await this.world.exported(on);
    const held = [...this.removed].filter(
      (label) => !facts.sessions.has(label) && text.includes(`Fictional ${label}.`),
    );
    if (held.length > 0) this.found("K6 an export holds nothing deleted", { on, held });
  }

  /**
   * Reads and marks with no other write. Every round lists something new, so it takes at most one round per Session. A
   * read of the whole page is saved, not marked: what it lists is not yet given.
   */
  async drain(on) {
    const machine = this.#machines[on];
    const agent = "the last reader";
    const seen = new Set();
    const marked = new Set();
    this.step = { op: "read and mark until fresh", on };
    for (let round = 0; machine.status.version && !machine.status.fresh; round += 1) {
      this.clock += MINUTE;
      const read = await this.#read(on, agent, on === "b");
      const again = read.asNew.filter((label) => marked.has(label));
      if (again.length > 0) this.found("K3 nothing marked is given again", { round, again });
      if (!read.full && read.asNew.every((label) => seen.has(label))) {
        this.found("K3 reading and marking ends", { round, left: machine.status.newCount, listed: read.asNew });
        break;
      }
      if (!read.full) addAll(seen, read.listed);
      this.clock += MINUTE;
      const base = { token: read.token, now: this.clock };
      const result = read.full
        ? await this.world.act(on, "save", {
            ...base,
            sections: machine.facts.page.sections.map(citable(machine.facts)),
          })
        : await this.world.act(on, "mark", { ...base, through: read.through });
      const { late } = machine.status;
      await this.#look(on, agent);
      // While late Sessions are left over, a mark holds for the late ones listed; the new ones may be given again.
      const cut = machine.status.late.some((label) => !read.listed.includes(label));
      const held = cut ? read.asNew.filter((label) => late.includes(label)) : read.asNew;
      if (!result.refused && !result.warned) addAll(marked, held);
      this.#judge(machine);
      if (read.full && result.refused) throw new Error(`The page could not be saved again: ${result.refused}`);
    }
  }
}

const sourceStates = ({ page, sessions }) =>
  [...citedBy(page)].sort().map((label) => [label, sessions.get(label)?.shown, filesKey(sessions.get(label))]);

/** What a credential rests on besides progress: the content, and the state and files of the Sessions it cites. */
const basisOf = (facts) => JSON.stringify([facts.page?.sections, sourceStates(facts)]);

/** What of it differs, in words; nothing when the basis is the same. */
/** Whether every Session shown then still is; a read's position is one of them, though no answer says which. */
const allStillShown = (then, now) =>
  [...then.sessions].every(([label, { shown }]) => !shown || now.sessions.get(label)?.shown === true);

function basisChanges(then, now) {
  if (contentOf(then.page) !== contentOf(now.page)) return ["the content"];
  // Lists that name the same files together, with every section as grounded, leave every Session as relevant as it was.
  const together = (facts) => {
    const { files, grounded } = sourceFiles(facts);
    return JSON.stringify([[...files].sort(), grounded]);
  };
  if (together(then) === together(now)) return [];
  // A source that is no longer shown has an unknown file list, so one that had none says the same before and after.
  const say = ([, shown, files]) => (shown ? files : "null");
  const after = sourceStates(now);
  return sourceStates(then)
    .map((state, i) => [state[0], say(state), say(after[i])])
    .filter(([, was, is]) => was !== is)
    .map(([label, was, is]) => `${label}: ${was} -> ${is}`);
}

/** What decides which Sessions matter: the citations of each section, their state and files, and the links to them. */
function sourcesOf(facts) {
  const cited = citedBy(facts.page);
  const links = facts.links.filter((link) => link.some((label) => cited.has(label))).map((link) => [...link].sort());
  const citations = (facts.page?.sections ?? []).map(({ sources }) => sources);
  return JSON.stringify([citations, sourceStates(facts), links.map(String).sort()]);
}

const REQUEST = /"update_requested_at":("[^"]*"|null)/g;
/** Whether all a repeated import wrote is the page's update request, which the first one had left answered. */
const onlyRequestReturns = (first, second) =>
  first.match(REQUEST)?.every((value) => value.endsWith("null")) === true &&
  first !== second &&
  first.replaceAll(REQUEST, "") === second.replaceAll(REQUEST, "");

const citable =
  ({ sessions }) =>
  ({ heading, content, sources }) => {
    const shown = sources.filter((label) => sessions.get(label)?.shown);
    return { heading, content: shown.length > 0 ? content : INSUFFICIENT, sources: shown };
  };

/** Runs the steps, then reads and marks both machines until fresh. */
export async function play(world, steps, { only, drains = true } = {}) {
  const run = new Run(world, only);
  await run.start();
  for (const [index, step] of steps.entries()) {
    run.index = index;
    await run.take(step);
    if (only !== undefined && run.breaches.size > 0) return run;
  }
  run.index = steps.length;
  if (drains) for (const on of MACHINES) await run.drain(on);
  return run;
}

/** The first breach of each broken property. `only` watches one, stops at it, and may leave out the last reads. */
export const breachesOf = async (world, steps, only, drains) => (await play(world, steps, { only, drains })).breaches;

/** Delta debugging to a 1-minimal sequence: dropping any one step loses the breach. */
export async function shrink(steps, fails) {
  let kept = steps;
  for (let size = Math.ceil(kept.length / 2); size >= 1;) {
    let dropped = false;
    for (let at = 0; at < kept.length;) {
      const candidate = [...kept.slice(0, at), ...kept.slice(at + size)];
      if (await fails(candidate)) {
        kept = candidate;
        dropped = true;
      } else at += size;
    }
    if (size === 1 && !dropped) break;
    size = size === 1 ? 1 : Math.ceil(size / 2);
  }
  return kept;
}

export const show = (steps) => steps.map((step) => `    ${JSON.stringify(step)}`).join("\n");
