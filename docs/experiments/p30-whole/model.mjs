// The independent answer for one computer: plain objects changed only by what a write or an import says. No SQL, no
// product call, no stored column. Knowledge state is what a reader ends with after hearing the statements that count one
// by one in the order of their times; every other answer is one pass over the Sessions.

export const FRAME = "src/hive/frame.ts";
export const QUEEN = "src/hive/queen.ts";
export const OTHER = "docs/other.md";

const clone = (value) => globalThis.structuredClone(value);
const earliest = (a, b) => (a && b ? (a < b ? a : b) : (a ?? b ?? null));

export class Model {
  constructor() {
    /** id -> { files, verified, live, completed, started, modified, open:Set, items: Map(text -> {status, modified}), passed } */
    this.sessions = new Map();
    this.deleted = new Set();
    /** id -> { title, appliesTo, created, modified, mark } ; `mark` is this computer's own. */
    this.rules = new Map();
    /** rule -> Map(natural key -> { session, kind, at, reversed }) */
    this.said = new Map();
    /** "a|b" -> { live, modified } */
    this.links = new Map();
    this.hidden = new Map();
  }

  addSession(id, fields, at) {
    this.sessions.set(id, { live: true, passed: false, modified: at, content: at, ...fields });
  }
  /** `content: false` is a write beside the content (a report, a link). */
  touch(id, at, { content = true } = {}) {
    const session = this.sessions.get(id);
    if (content) session.modified = at;
    if (content) session.content = at;
  }

  /* --- reports --- */
  say(rule, { session, kind, at, now }) {
    const said = this.said.get(rule);
    if (!session) {
      const seen = [...said.values()].filter((one) => one.kind === "contradicted" && this.counts(one)).map((one) => one.session);
      return void said.set(`person ${at}`, { session: null, kind, at, reversed: null, seen });
    }
    const other = said.get(`${session} ${kind === "applied" ? "contradicted" : "applied"}`);
    const same = said.get(`${session} ${kind}`);
    if (same?.reversed) return; // one correction per Session
    if (other && !other.reversed) other.reversed = now;
    if (!same) said.set(`${session} ${kind}`, { session, kind, at, reversed: null });
  }
  counts({ session, reversed }) {
    return !reversed && (session === null || this.sessions.get(session)?.live === true);
  }
  /** The statements that count, in the order they are heard: a confirmation of the same instant is heard last. */
  heard(rule) {
    const said = [...this.said.get(rule).values()]
      .filter((one) => this.counts(one))
      .map((one) => (one.session !== null ? { ...one, at: this.sessions.get(one.session).completed } : one));
    const both = (one) => one.session !== null && said.some((o) => o.session === one.session && o.kind !== one.kind);
    return said
      .map((one) => ({ ...one, conflict: both(one) }))
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : (a.kind === "contradicted" ? 0 : 1) - (b.kind === "contradicted" ? 0 : 1)));
  }
  state(rule) {
    let confirmedAt = null;
    let by = [];
    const counts = { confirmed: 0, contradicted: 0 };
    for (const one of this.heard(rule)) {
      if (!one.conflict) counts[one.kind === "contradicted" ? "contradicted" : "confirmed"] += 1;
      if (one.kind !== "contradicted" && !one.conflict) {
        by = one.at === confirmedAt ? [...by, one.session] : [one.session];
        confirmedAt = one.at;
      }
    }
    // A doubt is left when no person saw it and no other Session used the item at its time or later.
    const heard = this.heard(rule);
    const settles = (doubt) => (one) =>
      !one.conflict && (one.session === null ? one.seen.includes(doubt.session) : one.kind === "applied" && one.at >= doubt.at);
    const doubts = heard.filter((one) => one.kind === "contradicted" && !heard.some(settles(one))).map(({ session }) => session);
    return { confirmedAt, by, doubts: doubts.sort(), ...counts };
  }
  hits(id) {
    const rule = this.rules.get(id);
    const { confirmedAt, by } = this.state(id);
    const since = confirmedAt && confirmedAt > rule.created ? confirmedAt : rule.created;
    // Of two confirmations at one instant the person's is the one that is shown, then the lower Session id.
    const confirmer = by.includes(null) ? null : [...by].sort()[0];
    const ids = [];
    for (const [session, { live, files, completed }] of this.sessions)
      if (live && files && completed > since && session !== confirmer && files.some((f) => rule.appliesTo.includes(f)))
        ids.push(session);
    return { since, ids: ids.sort() };
  }

  /* --- sets --- */
  /** A checked Session is listed again when it became readable, finished earlier, names other files or left the checked range. */
  staysPassed(was, is) {
    const files = (session) => JSON.stringify(session.files && [...session.files].sort());
    const { position = "" } = this.page ?? {};
    return was.passed && !(is.live && !was.live) && is.completed >= was.completed && is.completed <= position && files(was) === files(is);
  }
  linked(a, b) {
    return this.links.get([a, b].sort().join("|"))?.live === true;
  }
  open() {
    const ids = [];
    for (const [id, session] of this.sessions)
      if (session.live) for (const [text, item] of session.items) if (item.status === "pending") ids.push(`${id} ${text}`);
    return ids.sort();
  }
  missing() {
    return [...this.sessions].filter(([, s]) => s.live && (s.files === null || !s.verified)).map(([id]) => id).sort();
  }
  related(source, id) {
    const from = this.sessions.get(source);
    if (this.linked(source, id)) return true;
    return Boolean(from?.live && (this.sessions.get(id).files ?? []).some((file) => (from.files ?? []).includes(file)));
  }
  mayMatter(source, id) {
    const from = this.sessions.get(source);
    return this.sessions.get(id).files === null || !from.live || !from.files?.length || this.related(source, id);
  }
  waiting(source) {
    return [...this.sessions]
      .filter(([id, s]) => s.live && id !== source && !s.passed && this.related(source, id))
      .map(([id]) => id)
      .sort();
  }

  /** What each reminder is about, as facts only: no time is one. */
  reminders() {
    const found = {};
    for (const [id, rule] of this.rules) {
      const { doubts } = this.state(id);
      const { ids } = this.hits(id);
      const content = [rule.title, [...rule.appliesTo].sort()];
      if (doubts.length) found[id] = { text: JSON.stringify(["review", content, doubts]) };
      else if (ids.length) found[id] = { text: JSON.stringify(["stale", content, ids]) };
    }
    const [open, missing] = [this.open(), this.missing()];
    if (open.length) found.outstanding = { text: JSON.stringify(open), count: open.length };
    if (missing.length) found.metadata = { text: JSON.stringify(missing), count: missing.length };
    if (this.page) found.page = { text: JSON.stringify([[...this.page.review].sort(), this.waiting(this.page.source)]) };
    return found;
  }

  /* --- time --- */
  daily() {
    const days = new Map();
    for (const { live, completed, status } of this.sessions.values()) {
      if (!live) continue;
      const day = completed.slice(0, 10);
      const row = days.get(day) ?? { day, n: 0, passed: 0, failed: 0 };
      row.n += 1;
      if (status === "passed") row.passed += 1;
      if (status === "failed") row.failed += 1;
      days.set(day, row);
    }
    return [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  }
  longest() {
    let most = 0;
    for (const { live, started, completed } of this.sessions.values())
      if (live && started && started < completed) most = Math.max(most, Date.parse(completed) - Date.parse(started));
    return most;
  }
  crossing(at) {
    return [...this.sessions.values()].filter((s) => s.live && s.started && s.started < at && s.completed >= at).length;
  }

  /* --- another computer's file, newer wins --- */
  file() {
    const { sessions, rules, said, links } = this;
    return clone({ sessions, rules, said, links });
  }
  hear(file) {
    const kept = (id) => !this.deleted.has(id);
    for (const [id, theirs] of file.sessions) {
      if (!kept(id)) continue;
      const mine = this.sessions.get(id);
      if (!mine) this.sessions.set(id, { ...theirs, passed: false });
      else {
        const items = mine.items;
        for (const [text, item] of theirs.items)
          if (!items.has(text) || item.modified > items.get(text).modified) items.set(text, item);
        const said = ({ files, live, completed, started, verified, status, title }) =>
          JSON.stringify([files, live, completed, started, verified, status, title]);
        if (theirs.modified > mine.modified) {
          const changed = said(theirs) !== said(mine);
          this.sessions.set(id, { ...theirs, items, passed: this.staysPassed(mine, theirs) });
          if (changed && id === this.page?.source) {
            // A later write of the other computer takes its older content along, whatever that wrote (`run-pairs`, 10
            // and 20): a void is lost, and the reminder no longer says that the source changed.
            if (!mine.live && theirs.live) this.page.review.delete("void");
            this.page.review[theirs.content > this.page.saved ? "add" : "delete"]("updated");
          }
        }
      }
    }
    for (const [id, theirs] of file.rules)
      if (!(this.rules.get(id)?.modified >= theirs.modified)) {
        const mine = this.rules.get(id);
        this.rules.set(id, { ...theirs, mark: mine ? mine.mark && mine.title === theirs.title : theirs.mark });
      }
    for (const [key, theirs] of file.links)
      if (key.split("|").every(kept) && !(this.links.get(key)?.modified >= theirs.modified)) this.links.set(key, theirs);
    for (const [rule, theirs] of file.said) {
      if (!this.said.has(rule)) this.said.set(rule, new Map());
      const mine = this.said.get(rule);
      for (const [key, one] of theirs) {
        if (one.session !== null && !kept(one.session)) continue;
        const own = mine.get(key);
        if (!own) mine.set(key, one);
        else if (own.seen) own.seen = [...new Set([...own.seen, ...one.seen])];
        if (own) Object.assign(own, { at: earliest(own.at, one.at), reversed: earliest(own.reversed, one.reversed) });
      }
    }
  }
  /** After every write: a mark does not stand beside a doubt, and does not come back with its end. */
  unmark() {
    for (const [id, rule] of this.rules) if (rule.mark && this.state(id).doubts.length) rule.mark = false;
  }
  remove(id) {
    this.sessions.delete(id);
    this.deleted.add(id);
    for (const said of this.said.values()) for (const [key, { session }] of said) if (session === id) said.delete(key);
    for (const key of this.links.keys()) if (key.split("|").includes(id)) this.links.delete(key);
  }
}
