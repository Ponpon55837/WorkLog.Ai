// Runs the list of one entry over one prepared sample and says which invariants broke. The same judge serves the run
// over the product and the run over the wrong versions.
import { operationsOf } from "./operations.mjs";
import { failedAttemptBreaches, filledPrints, kindBreaches, retryBreaches } from "./truth.mjs";
import {
  comparable,
  delta,
  engineProblems,
  installFaults,
  LATEST,
  NEW,
  Observer,
  openMcp,
  openRest,
  prepareSample,
  snapshot,
  withDatabase,
  wording,
} from "./world.mjs";

export const INVARIANTS = [
  "the upgrade reaches the latest schema and fills in no print",
  "an operation does what its kind allows",
  "a write that fails at any row leaves nothing",
  "a retry after a failure does what the write does",
  "the engine finds nothing wrong after a write",
];
const [UPGRADED, KIND, FAILED, RETRIED, ENGINE] = INVARIANTS;
const MOST_ROWS = 400;

const openEntry = (kind, world, options) => (kind === "mcp" ? openMcp : openRest)(NEW, world, options);

/** One run without failures. Answers what every operation changed, which is what a run with failures is held to. */
async function control(kind, version, options, found) {
  const world = await (options.prepare ?? prepareSample)(version);
  const entry = await openEntry(kind, world, options);
  const observer = new Observer(world.file);
  const { sessions, schema } = withDatabase(world.file, (db) => ({
    sessions: db.prepare("SELECT id, request_fingerprint FROM sessions").all(),
    schema: db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get().version,
  }));
  found(UPGRADED, "open", [...filledPrints(sessions), ...(schema === LATEST ? [] : [`the schema is ${schema}`])]);
  let before = snapshot(world.file);
  const say = wording(world, before);
  const effects = new Map();
  for (const { name, expected, send } of operationsOf(kind, world)) {
    observer.mark();
    const answer = await send(entry);
    const committed = observer.committed();
    const after = committed ? snapshot(world.file) : before;
    const changes = delta(before, after);
    if (expected !== "read") found(KIND, name, kindBreaches({ expected, answer, changes, committed }));
    if (committed) found(ENGINE, name, engineProblems(world.file));
    effects.set(name, comparable(changes, say));
    before = after;
  }
  observer.close();
  await entry.close();
  return effects;
}

/** The same list, each write failed at its first row, then at its second, … until it is taken. */
async function withFailures(kind, version, options, found) {
  const world = await (options.prepare ?? prepareSample)(version);
  const entry = await openEntry(kind, world, options);
  installFaults(world.file);
  const observer = new Observer(world.file);
  let before = snapshot(world.file);
  const say = wording(world, before);
  const effects = new Map();
  let attempts = 0;
  for (const { name, expected, send } of operationsOf(kind, world)) {
    if (expected !== "write") {
      observer.failAt(0);
      await send(entry);
      before = snapshot(world.file);
      continue;
    }
    for (let k = 1; ; k += 1) {
      if (k > MOST_ROWS) throw new Error(`${name} was not taken after ${MOST_ROWS} failures.`);
      observer.failAt(k);
      const answer = await send(entry);
      attempts += 1;
      const committed = observer.committed();
      const after = committed ? snapshot(world.file) : before;
      // A commit can hold nothing: the whole call was one transaction, and the part that failed was taken back in it.
      const kept = delta(before, after);
      const changes = comparable(kept, say);
      const breaches = failedAttemptBreaches({ k, committed: kept.length > 0, answer });
      // Taken: the last row was reached before the k-th one. Anything else is an attempt that failed.
      if (breaches.length === 2) {
        effects.set(name, changes);
        before = after;
        break;
      }
      found(FAILED, name, breaches);
      before = after;
      // A part that stayed behind changes what the next attempts mean, so the operation ends here.
      if (breaches.length > 0) {
        effects.set(name, changes);
        observer.failAt(0);
        await send(entry);
        before = snapshot(world.file);
        break;
      }
    }
    found(ENGINE, `${name}, after failures`, engineProblems(world.file));
  }
  observer.close();
  await entry.close();
  return { effects, attempts };
}

/** `found(invariant, where, breaches)` is called for everything judged. */
export async function judge(kind, version, found, { patch, prepare, failures = true } = {}) {
  const [plain, failed] = await Promise.all([
    control(kind, version, { patch, prepare }, found),
    failures ? withFailures(kind, version, { patch, prepare }, found) : undefined,
  ]);
  for (const [name, changes] of failed?.effects ?? []) found(RETRIED, name, retryBreaches(changes, plain.get(name)));
  return failed?.attempts ?? 0;
}
