/* global structuredClone */
// What one computer stores, and how a scheme stores what the Agent said. A scheme's rules:
//   links      atomic: the decision holds all it left | column: each item names one decision | position: places in nextSteps
//   newItem    unsaid: a write whose list has an open item in words the list before it had none open in, and says
//              nothing, leaves the answer open to doubt | created: only an item with a new row does | kept: none does
//   linkMerge  session: a link comes with its Session's content | item: with the item's own row
//   missing    unsaid: a file without the field says nothing | here: it is taken for done
//   ruleFirst  a rule is stored as a rule, whatever is left of it

/** Stands in `left` for a part nobody spoke for. */
export const UNSAID = null;

export class Computer {
  sessions = new Map();
  items = new Map();
  purged = new Set();

  constructor(rules) {
    this.rules = rules;
  }

  take(step) {
    this[step.kind](step);
  }

  write({ session, decisions, nextSteps, closes, reworded, at }) {
    const before = this.sessions.get(session);
    const isOpen = (id) => this.items.get(id)?.status === "pending";
    const openBefore = (before?.nextSteps ?? []).filter(isOpen);
    const created = nextSteps.filter((item) => !this.items.has(item));
    for (const id of created) this.items.set(id, { session, status: "pending", at });
    for (const id of nextSteps)
      if (before && !before.nextSteps.includes(id) && !created.includes(id) && this.items.get(id).by === "source_session")
        this.#close(id, "pending", { by: undefined, actor: undefined, at });
    const told = nextSteps.filter((id) => isOpen(id) && (!openBefore.includes(id) || reworded.includes(id)));
    const added = this.rules.newItem === "created" ? created : told;
    for (const id of before?.nextSteps ?? [])
      if (!nextSteps.includes(id) && this.items.get(id).status === "pending")
        this.#close(id, "not_needed", { by: "source_session", actor: session, at });
    for (const { item, status } of closes) this.#close(item, status, { by: "later_session", actor: session, at });
    const said = decisions.map(({ id, says }) => ({
      id,
      ...(says ? this.#stored(says, nextSteps) : this.#kept(before, id, added)),
    }));
    this.sessions.set(session, { at, nextSteps, decisions: said, voided: false });
    if (this.rules.links === "column") this.#nameOneDecision(said, at);
  }

  #close(id, status, { by, actor, at }) {
    Object.assign(this.items.get(id), { status, by, actor, at });
  }

  #stored({ rule, left }, nextSteps) {
    if (rule && this.rules.ruleFirst) return { rule, left: [] };
    return { rule, left: this.rules.links === "position" ? left.map((item) => nextSteps.indexOf(item)) : left };
  }

  #kept(before, id, added) {
    const { rule = false, left = [UNSAID] } = before?.decisions.find((decision) => decision.id === id) ?? {};
    const doubt = added.length > 0 && this.rules.newItem !== "kept" && !left.includes(UNSAID);
    return { rule, left: doubt ? [...left, UNSAID] : left };
  }

  /** An item has room for one decision: the last to name it has it, and the others no longer do. */
  #nameOneDecision(said, at) {
    for (const { id, left } of said)
      for (const item of left)
        if (item !== UNSAID)
          Object.assign(this.items.get(item), { decision: id, ...(this.rules.linkMerge === "item" ? { at } : {}) });
    for (const decision of said)
      decision.left = decision.left.filter((item) => item === UNSAID || this.items.get(item).decision === decision.id);
  }

  byHand({ item, status, at }) {
    this.#close(item, status, { by: "user", actor: undefined, at });
  }

  void({ session }) {
    this.sessions.get(session).voided = true;
  }

  purge({ session }) {
    this.sessions.delete(session);
    this.purged.add(session);
    for (const [id, item] of this.items) if (item.session === session) this.items.delete(id);
  }

  oldFile() {
    if (this.rules.missing !== "here") return;
    for (const { decisions } of this.sessions.values())
      for (const decision of decisions) if (decision.left.includes(UNSAID)) decision.left = [];
  }

  /** Session content by its version, an item's status by its own time. */
  import(file) {
    for (const [id, session] of file.sessions)
      if ((this.sessions.get(id)?.at ?? 0) < session.at) this.sessions.set(id, structuredClone(session));
    for (const [id, item] of file.items)
      if ((this.items.get(id)?.at ?? 0) < item.at) this.items.set(id, structuredClone(item));
    if (this.rules.linkMerge === "item") this.#linksFromItems();
  }

  #linksFromItems() {
    for (const { decisions } of this.sessions.values())
      for (const decision of decisions)
        decision.left = decision.left.filter(
          (item) => item === UNSAID || this.items.get(item)?.decision === decision.id,
        );
  }
}

/** Both computers after a step; `sync` is each importing the file the other wrote before it. */
export function takeStep(computers, step) {
  if (step.kind !== "sync") return computers[step.computer].take(step);
  const file = structuredClone({ sessions: computers.A.sessions, items: computers.A.items });
  computers.A.import(computers.B);
  return computers.B.import(file);
}
