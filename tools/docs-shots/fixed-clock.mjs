// Preloaded into the fixture server: the clock stands still where the seed puts it, and ids are a counter,
// so two runs of one commit store the same rows.
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import process from "node:process";

const RealDate = Date;
let now = RealDate.parse(process.env.DOCS_SHOTS_NOW);

class FixedDate extends RealDate {
  constructor(...args) {
    super(...(args.length === 0 ? [now] : args));
  }
  static now() {
    return now;
  }
}
globalThis.Date = FixedDate;
globalThis.docsClock = {
  set(at) {
    now = RealDate.parse(at);
  },
};

let next = 0;
const uuid = () => `00000000-0000-4000-8000-${(next += 1).toString(16).padStart(12, "0")}`;
crypto.randomUUID = uuid;
globalThis.crypto.randomUUID = uuid;
syncBuiltinESMExports();
