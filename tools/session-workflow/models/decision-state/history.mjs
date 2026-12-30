// One random history: the steps two computers store, and what is true after each step at which both know the same.
import { drawsOf } from "./random.mjs";
import { World } from "./world.mjs";

const COMPUTERS = ["A", "B"];

class Teller {
  world = new World();
  steps = [];
  sessions = new Map();
  items = new Map();
  /** What each computer has seen of an item: `{ status, at }`. */
  seen = { A: new Map(), B: new Map() };
  clock = 0;
  names = 0;

  constructor(seed) {
    this.draws = drawsOf(seed);
    this.computers = this.draws.chance(0.5) ? COMPUTERS : ["A"];
  }

  name(kind) {
    this.names += 1;
    return `${kind}${this.names}`;
  }

  tell(step, together = this.computers.length === 1) {
    this.clock += 1;
    this.steps.push({ ...step, at: this.clock, truths: together ? this.world.truths() : undefined });
  }

  see(computer, item, status) {
    this.seen[computer].set(item, { status, at: this.clock + 1 });
  }

  /** Items of Sessions that stand, which are the ones a list has. */
  itemsOf(computer, status) {
    return [...this.seen[computer]]
      .filter(([id, item]) => item.status === status && !this.sessions.get(this.items.get(id).session).voided)
      .map(([id]) => id);
  }

  newItem(computer, session, covers) {
    const id = this.name("i");
    this.items.set(id, { session, covers: [...covers] });
    this.see(computer, id, "pending");
    return id;
  }

  /** Places still open, put into one or two items together. Decisions that share a place share its item. */
  itemsFor(computer, session, places) {
    const half = this.draws.chance(0.5) ? places.length : Math.ceil(places.length / 2);
    return [places.slice(0, half), places.slice(half)]
      .filter((covers) => covers.length)
      .map((covers) => this.newItem(computer, session, covers));
  }

  /**
   * What the Agent says of a decision, truthfully: the next steps that are part of it, finished or not. It speaks only
   * when it can: every place without a next step is one this Session itself finished.
   */
  sayingOf(session, id, nextSteps) {
    const { rule, places } = this.world.decisions.get(id);
    const left = nextSteps.filter((item) => this.items.get(item).covers.some((place) => places.includes(place)));
    const held = new Set(left.flatMap((item) => this.items.get(item).covers));
    return places.every((place) => held.has(place) || this.world.doneBy(place, session)) ? { rule, left } : undefined;
  }

  newDecisions(session) {
    const shared = this.name("p");
    return Array.from({ length: 1 + this.draws.upTo(3) }, () => {
      const id = this.name("d");
      const rule = this.draws.chance(0.25);
      const own = Array.from({ length: rule ? this.draws.upTo(3) : 1 + this.draws.upTo(3) }, () => this.name("p"));
      this.world.decide(id, { session, rule, places: own.length && this.draws.chance(0.3) ? [...own, shared] : own });
      return id;
    });
  }

  placesOf(decisions) {
    return [...new Set(decisions.flatMap((id) => this.world.decisions.get(id).places))];
  }

  finalize(computer) {
    const session = this.name("s");
    const decisions = this.newDecisions(session);
    this.sessions.set(session, { computer, decisions, nextSteps: [] });
    const places = this.placesOf(decisions);
    for (const place of places) this.world.happens(place, this.draws.chance(0.6) ? "done" : "open", session);
    const open = places.filter((place) => this.world.stateOf(place) === "open");
    const nextSteps = this.itemsFor(computer, session, open);
    if (this.draws.chance(0.4)) nextSteps.unshift(this.newItem(computer, session, []));
    const closes = this.closing(computer, session, nextSteps);
    this.store(computer, session, nextSteps, this.draws.chance(0.8) ? decisions : [], closes);
  }

  /** Earlier items this Session finishes, or replaces with a next step of its own. */
  closing(computer, session, nextSteps) {
    const earlier = this.draws.some(
      this.itemsOf(computer, "pending").filter((id) => this.items.get(id).session !== session),
      0.4,
    );
    return earlier.map((item) => {
      const replaced = this.draws.chance(0.35);
      const { covers } = this.items.get(item);
      if (!replaced) for (const place of covers) this.world.happens(place, "done", session);
      if (replaced) nextSteps.push(this.newItem(computer, session, covers));
      this.see(computer, item, replaced ? "not_needed" : "completed");
      return { item, status: replaced ? "not_needed" : "completed" };
    });
  }

  store(computer, session, nextSteps, spokenFor, closes = [], reworded = []) {
    const kept = this.sessions.get(session);
    kept.nextSteps = nextSteps;
    const decisions = kept.decisions.map((id) => ({
      id,
      says: spokenFor.includes(id) ? this.sayingOf(session, id, nextSteps) : undefined,
    }));
    this.tell({ kind: "write", computer, session, decisions, nextSteps: [...nextSteps], closes, reworded });
  }

  /** The Session's own computer writes it again: a gap found, a rest finished or let go, a decision reworded. */
  rewrite(computer) {
    const own = [...this.sessions].filter(([, session]) => session.computer === computer && !session.voided);
    if (own.length === 0) return this.finalize(computer);
    const [session, kept] = this.draws.one(own);
    let nextSteps = this.draws.chance(0.3) ? this.withoutFinished(computer, kept.nextSteps) : [...kept.nextSteps];
    if (this.draws.chance(0.35)) nextSteps = this.letGo(computer, session, nextSteps);
    if (this.draws.chance(0.35)) nextSteps.unshift(this.gap(computer, session, kept));
    if (this.draws.chance(0.35)) this.putBack(computer, session, kept, nextSteps);
    const reworded = this.draws.chance(0.35) ? this.rewordItem(computer, session, kept, nextSteps) : [];
    if (this.draws.chance(0.2)) this.reword(session, kept);
    return this.store(computer, session, nextSteps, this.draws.chance(0.5) ? kept.decisions : [], [], reworded);
  }

  /** An item that left the list in an earlier write is on it again: what it covers is to be done after all. */
  putBack(computer, session, kept, nextSteps) {
    const gone = [...this.items].filter(
      ([id, item]) =>
        item.session === session &&
        item.letGo &&
        !kept.nextSteps.includes(id) &&
        this.seen[computer].get(id).status === "not_needed",
    );
    if (gone.length === 0) return;
    const [id, item] = this.draws.one(gone);
    item.letGo = false;
    for (const place of item.covers) this.world.happens(place, "open", session);
    this.see(computer, id, "pending");
    nextSteps.unshift(id);
  }

  /** An open item is written in other words and covers one place more. Another computer would close it by its old words. */
  rewordItem(computer, session, { decisions }, nextSteps) {
    const open = nextSteps.filter((item) => this.seen[computer].get(item).status === "pending");
    if (this.computers.length > 1 || open.length === 0) return [];
    const [id, place] = [this.draws.one(open), this.name("p")];
    this.world.happens(place, "open", session);
    this.world.decisions.get(this.draws.one(decisions)).places.push(place);
    this.items.get(id).covers.push(place);
    return [id];
  }

  gap(computer, session, { decisions }) {
    const place = this.name("p");
    this.world.happens(place, "open", session);
    if (this.draws.chance(0.7)) this.world.decisions.get(this.draws.one(decisions)).places.push(place);
    return this.newItem(computer, session, [place]);
  }

  withoutFinished(computer, nextSteps) {
    return nextSteps.filter((item) => this.seen[computer].get(item).status !== "completed");
  }

  /** An open item leaves the list, finished or only dropped from it. */
  letGo(computer, session, nextSteps) {
    const open = nextSteps.filter((item) => this.seen[computer].get(item).status === "pending");
    if (open.length === 0) return nextSteps;
    const item = this.draws.one(open);
    if (this.draws.chance(0.6))
      for (const place of this.items.get(item).covers) this.world.happens(place, "done", session);
    this.see(computer, item, "not_needed");
    this.items.get(item).letGo = true;
    return nextSteps.filter((other) => other !== item);
  }

  reword(session, kept) {
    const at = this.draws.upTo(kept.decisions.length);
    const id = this.name("d");
    this.world.decisions.set(id, this.world.decisions.get(kept.decisions[at]));
    this.world.decisions.delete(kept.decisions[at]);
    kept.decisions = kept.decisions.with(at, id);
  }

  /** A person closes or reopens an item on the web page, unless the computers already differ about its place. */
  byHand(computer) {
    const status = this.draws.one(["completed", "not_needed", "pending"]);
    const choices = this.itemsOf(computer, status === "pending" ? "completed" : "pending").filter((id) => {
      const { covers, session } = this.items.get(id);
      return covers.every((place) => this.world.stateOf(place) !== "either" && !this.world.doneBy(place, session));
    });
    if (choices.length === 0) return this.finalize(computer);
    const item = this.draws.one(choices);
    const state = { completed: "done", not_needed: "dropped", pending: "open" }[status];
    for (const place of this.items.get(item).covers) this.world.happens(place, state, "web");
    this.see(computer, item, status);
    return this.tell({ kind: "byHand", computer, item, status });
  }

  /** A Session is voided as a duplicate, or because what it says never happened. */
  voidOne(computer) {
    const standing = [...this.sessions].filter(([, { voided }]) => !voided);
    if (this.computers.length > 1 || standing.length < 2) return this.finalize(computer);
    const [session, kept] = this.draws.one(standing);
    kept.voided = true;
    this.world.gone.add(session);
    if (this.draws.chance(0.5)) this.world.untrue.add(session);
    this.tell({ kind: "void", computer, session });
    if (this.draws.chance(0.4)) this.tell({ kind: "purge", computer, session });
  }

  /** A file from before the fields existed, of what this computer already has. */
  oldFile(computer) {
    this.tell({ kind: "oldFile", computer });
  }

  /** Each computer imports the other's file. */
  sync() {
    if (this.computers.length === 1) return;
    const both = new Map(this.seen.A);
    for (const [id, item] of this.seen.B) if ((both.get(id)?.at ?? 0) < item.at) both.set(id, item);
    this.seen = { A: new Map(both), B: new Map(both) };
    this.tell({ kind: "sync" }, true);
    this.world.syncs += 1;
  }
}

const TURNS = [
  "finalize",
  "finalize",
  "finalize",
  "rewrite",
  "rewrite",
  "byHand",
  "byHand",
  "voidOne",
  "oldFile",
  "sync",
];

export function historyOf(seed) {
  const teller = new Teller(seed);
  const take = (turn, computer) => {
    teller.world.speaker = computer;
    teller[turn](computer);
  };
  take("finalize", "A");
  const turns = 3 + teller.draws.upTo(10);
  for (let turn = 0; turn < turns; turn += 1) take(teller.draws.one(TURNS), teller.draws.one(teller.computers));
  teller.sync();
  return teller.steps;
}
