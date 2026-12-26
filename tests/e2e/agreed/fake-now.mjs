// Preloaded into the processes that write and answer the agreed screens' records: their clock starts at the
// agreed file's "now" and runs on from there, so dates and "today" read as the agreed screens do.
// `setAgreedClock` moves it, for a record that was written on an earlier day.
const RealDate = Date;
// One offset for every process of a run, so a record one of them wrote is never later than another's "now".
const shared = Number(process.env.AGREED_CLOCK_OFFSET ?? RealDate.parse("2026-12-25T14:30:00+08:00") - RealDate.now());
let offset = shared;
globalThis.setAgreedClock = (instant) => {
  offset = instant ? RealDate.parse(instant) - RealDate.now() : shared;
};
class AgreedDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(RealDate.now() + offset);
    else super(...args);
  }
  static now() {
    return RealDate.now() + offset;
  }
}
globalThis.Date = AgreedDate;
