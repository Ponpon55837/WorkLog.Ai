// The independent answer. No SQL, no MAX and no comparison of two latest times: a computer is the set of statements it
// has heard of, an import is their union, a cancellation is a statement about another one, and the state is what
// a reader ends with after hearing the statements that count one by one in the order of their times.
export class Heard {
  /** @param sessions id -> completion time */
  constructor(sessions) {
    this.said = new Map(); // name -> { kind, session, at }
    this.cancelled = new Set(); // names
    this.sessions = new Map([...sessions].map(([id, at]) => [id, { at, touched: 0, voided: false }]));
  }
  hear(other) {
    for (const [name, statement] of other.said) {
      const mine = this.said.get(name);
      this.said.set(name, mine && mine.at < statement.at ? mine : statement);
    }
    for (const name of other.cancelled) this.cancelled.add(name);
    // A Session is one row to an import: the later touched copy replaces the other as a whole.
    for (const [id, theirs] of other.sessions)
      if (theirs.touched > this.sessions.get(id).touched) this.sessions.set(id, theirs);
  }
  touch(id, change = {}) {
    this.sessions.set(id, { ...this.sessions.get(id), ...change, touched: (Heard.clock += 1) });
  }
  live(name) {
    return this.said.has(name) && !this.cancelled.has(name);
  }
  confirm(at) {
    this.said.set(`person ${at}`, { kind: "yes", session: null, at });
  }
  /** What the receipt should say; the product takes a voided Session's report too, which counts once it is restored. */
  report(id, kind) {
    this.touch(id);
    const [mine, opposite] = [`${id} ${kind}`, `${id} ${kind === "yes" ? "no" : "yes"}`];
    if (this.cancelled.has(mine)) return "used";
    const known = this.said.has(mine);
    if (!known) this.said.set(mine, { kind, session: id, at: this.sessions.get(id).at });
    if (this.live(opposite)) {
      this.cancelled.add(opposite);
      return "corrected";
    }
    return known ? "repeated" : "recorded";
  }
  /** The person's last standing confirmation; it can be taken back only while nothing confirmed later. */
  lastOfPerson() {
    return [...this.said]
      .filter(([name, { session }]) => session === null && this.live(name))
      .map(([, { at }]) => at)
      .sort()
      .at(-1);
  }
  withdraw(at) {
    if (this.state().at !== at) return false;
    this.cancelled.add(`person ${at}`);
    return true;
  }
  state() {
    const counting = [...this.said]
      .filter(([name, { session }]) => this.live(name) && (session === null || !this.sessions.get(session).voided))
      .map(([, statement]) => statement);
    const torn = new Set();
    const voices = Map.groupBy(counting, ({ session }) => session);
    for (const [session, statements] of voices) if (session !== null && statements.length > 1) torn.add(session);
    const heard = counting.filter(({ session }) => !torn.has(session));
    // At one instant the doubt is heard first, so a confirmation of the same instant answers it.
    heard.sort((x, y) => (x.at === y.at ? (x.kind === "no" ? -1 : 1) : x.at < y.at ? -1 : 1));
    let yes = null;
    let doubts = [];
    for (const statement of heard) {
      if (statement.kind === "yes") [yes, doubts] = [statement, []];
      else doubts.push(statement);
    }
    for (const session of torn) doubts.push(this.said.get(`${session} no`));
    doubts.sort((x, y) => (x.at < y.at ? -1 : 1));
    return {
      at: yes?.at ?? null,
      session: yes?.session ?? null,
      review: doubts.at(-1)?.session ?? null,
      confirmed: heard.filter(({ kind }) => kind === "yes").length,
      contradicted: heard.filter(({ kind }) => kind === "no").length,
    };
  }
  facts() {
    return [...this.said.keys()].map((name) => `${name}${this.cancelled.has(name) ? " taken back" : ""}`).sort();
  }
}
Heard.clock = 0;
