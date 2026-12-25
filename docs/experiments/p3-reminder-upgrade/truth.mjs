// What the user expects, kept in plain values and written from the rulings, not from the product's formula. It is told
// each event in the reminder's own words ("a record about it arrived", "one of them was voided") and never reads the
// database. `news` is the test: something about the reminder is there now that was not on screen when it was put away.
export class Truth {
  constructor(kind, records, { standing = false } = {}) {
    this.kind = kind;
    /** A reminder that stays while its records come and go; the others are gone with the last record. */
    this.standing = standing;
    this.live = new Set(records);
    this.voided = [];
    this.text = 0;
    this.untold = 0;
    this.away = undefined;
  }

  arrived(record) {
    this.live.add(record);
  }

  /** The record a void names next: the newest live one. */
  newest() {
    return [...this.live].at(-1);
  }

  void(record) {
    this.live.delete(record);
    this.voided.push(record);
  }

  restore() {
    const record = this.voided.pop();
    this.live.add(record);
    return record;
  }

  rewritten() {
    this.text += 1;
  }

  put(until = Infinity) {
    this.away = { until, records: new Set(this.live), text: this.text };
  }

  /** At the upgrade: what was hidden is put away as it stands, what was not was never put away. */
  upgraded(hidden) {
    if (hidden) this.put(this.away.until);
    else this.away = undefined;
  }

  /** The user rewrote a page by hand: they checked all of it, so nothing waits and no request stands. */
  checked() {
    this.rewritten();
    this.live.clear();
    this.untold = 0;
    this.standing = false;
    this.least = 3;
  }

  exists() {
    return this.standing || this.live.size + (this.least ? this.untold : 0) >= (this.least ?? 1);
  }

  hidden(now) {
    if (!this.away || now >= this.away.until) return false;
    if (this.text !== this.away.text) return false;
    for (const record of this.live) if (!this.away.records.has(record)) return false;
    return true;
  }
}
