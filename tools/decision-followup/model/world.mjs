// What is really so. No scheme reads this file's state: a scheme sees only the steps a computer stored.

/** The answers a read may give. */
export const STATES = { rule: "準則", open: "還開著", done: "做完", notNeeded: "不需要動手", unknown: "分不出來" };

/** Decisions, the places each covers, and every fact about a place with the Session that made it so. */
export class World {
  decisions = new Map();
  facts = new Map();
  gone = new Set();
  untrue = new Set();

  decide(id, { session, rule, places }) {
    this.decisions.set(id, { session, rule, places: [...places] });
  }

  /** `state` is open, done or dropped; `either` when one computer drops what the other has done. */
  happens(place, state, session) {
    const both = this.facts.has(place) && ["done dropped", "dropped done"].includes(`${this.stateOf(place)} ${state}`);
    this.facts.set(place, [...(this.facts.get(place) ?? []), { state: both ? "either" : state, session }]);
  }

  /** The last fact of a place that was not made by a Session recorded in error. */
  #lastOf(place) {
    return this.facts.get(place).findLast(({ session }) => !this.untrue.has(session));
  }

  stateOf(place) {
    return this.#lastOf(place)?.state ?? "open";
  }

  doneBy(place, session) {
    const last = this.#lastOf(place);
    return last?.state === "done" && last.session === session;
  }

  /** The answers that are true of each decision a list has now. A rule with nothing left is also what its work came to. */
  truths() {
    const listed = [...this.decisions].filter(([, { session }]) => !this.gone.has(session));
    return new Map(listed.map(([id, decision]) => [id, this.#truthOf(decision)]));
  }

  #truthOf({ rule, places }) {
    const states = places.map((place) => this.stateOf(place));
    if (states.includes("open")) return [STATES.open];
    const dropped = states.includes("dropped");
    return [
      ...(rule ? [STATES.rule] : []),
      ...(places.length && !dropped ? [STATES.done] : []),
      ...(dropped || states.includes("either") ? [STATES.notNeeded] : []),
    ];
  }
}
