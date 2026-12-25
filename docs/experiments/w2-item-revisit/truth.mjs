// What a person who watched every step would say, from the steps and the released list of open and closed items: no preference row, revision or `updated_at` is
// read. An item waits from the moment a date is set until the first instant of that day where it was set, or until the
// date is taken away or the item is seen closed, whichever is first.
export class Truth {
  constructor() {
    this.dates = new Map();
  }

  /** The first instant of `date` in `zone`, by a scan of the clock and not by the product's day arithmetic. */
  static dayStart(zone, date) {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
    const from = Date.parse(`${date}T00:00:00Z`) - 26 * 3_600_000;
    for (let at = from; ; at += 900_000) if (day.format(at) >= date) return at;
  }

  set(ids, zone, date) {
    for (const id of ids) {
      if (date === null) this.dates.delete(id);
      else this.dates.set(id, Truth.dayStart(zone, date));
    }
  }

  /** After every step: an item that is closed now has no date left, whoever closed it. */
  observe(closedIds) {
    for (const id of closedIds) this.dates.delete(id);
  }

  waits(id, now) {
    return (this.dates.get(id) ?? Number.NEGATIVE_INFINITY) > now;
  }

  view(pending, view, now) {
    return view === "all" ? pending : pending.filter((item) => this.waits(item.id, now) === (view === "later"));
  }
}
