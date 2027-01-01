// Loaded by `node --require`, in every process and worker of a test run (a worker made from a text runs before what
// `--import` names): the clock stands TEST_CLOCK_AHEAD_DAYS days after the real one and goes on from there, so a test
// that holds only until some date is red before that date comes (docs/testing.md). The times of files and processes
// stay real, as the system gives them.
import process from "node:process";

const ahead = Number(process.env.TEST_CLOCK_AHEAD_DAYS) * 86_400_000;
if (!(ahead > 0)) throw new Error("TEST_CLOCK_AHEAD_DAYS has to be a number of days above 0");

const RealDate = Date;
const now = () => RealDate.now() + ahead;

class DateAhead extends RealDate {
  constructor(...given) {
    if (given.length === 0) super(now());
    else super(...given);
  }
  static now() {
    return now();
  }
}
// `Date()` without `new` is a text, which a class cannot be called for.
globalThis.Date = new Proxy(DateAhead, { apply: () => new DateAhead().toString() });
