import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const MAX_HOLD_MS = 120_000;

/** Finalizes in this process and stops on one side of the COMMIT until the test kills it. */
const [databasePath, side, request] = process.argv.slice(2) as [string, "before" | "after", string];

function hold(): never {
  process.send?.({ type: "held" });
  // A test that dies without killing its worker must not leave it behind.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, MAX_HOLD_MS);
  process.exit(3);
}

const store = new WorkIntelligenceStore(databasePath);
const db = store.databaseHandle;
const exec = db.exec.bind(db);
db.exec = (sql) => {
  if (sql !== "COMMIT") return exec(sql);
  if (side === "before") hold();
  exec(sql);
  hold();
};
store.finalizeSession(JSON.parse(request) as Parameters<typeof store.finalizeSession>[0]);
