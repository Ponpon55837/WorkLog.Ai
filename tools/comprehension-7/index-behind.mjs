// Whether an MCP server whose path index was held catches up by itself once nothing holds it: `index-behind.mjs <tree>`.
// Each case holds the index of a running server in one way, lets go, and sends the same verdicts again four times
// without a pause; where none of them was taken, it goes on until one is.
import console from "node:console";
import process from "node:process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { connect } from "../comprehension-rw/client.mjs";
import { storageOf } from "../comprehension-rw/store.mjs";

const tree = resolve(process.argv[2]);
const { withStore, buildIndexes } = await storageOf(tree);
const TRIES = 4;
const PAUSE_MS = 250;
const GIVE_UP_MS = 20_000;
const RULES = ["cache", "lint"];
const OF_PATHS = "WHERE name = 'session_paths'";

const triggers = (...conditions) => ({
  hold: conditions.map((when, index) => `CREATE TRIGGER hold_${index} ${when} BEGIN SELECT RAISE(IGNORE); END`),
  letGo: conditions.map((_, index) => `DROP TRIGGER hold_${index}`),
});
const CHECKPOINT = "BEFORE UPDATE ON projection_state WHEN NEW.name = 'session_paths'";
const ROWS = "BEFORE INSERT ON session_paths";
/** `sessions` finalized meanwhile, each with `files`. */
const CASES = {
  "checkpoint and rows held": { ...triggers(CHECKPOINT, ROWS), sessions: 1, files: 1 },
  "checkpoint held": { ...triggers(CHECKPOINT), sessions: 1, files: 1 },
  "checkpoint and rows held, large backlog": { ...triggers(CHECKPOINT, ROWS), sessions: 60, files: 200 },
  "large backlog, nothing held": { hold: [], letGo: [], sessions: 60, files: 200 },
  "index told as a newer version's": {
    hold: [`UPDATE projection_state SET version = version + 1 ${OF_PATHS}`],
    letGo: [`UPDATE projection_state SET version = version - 1 ${OF_PATHS}`],
    sessions: 1,
    files: 1,
  },
  "index cleared, large backlog": {
    hold: [`DELETE FROM projection_state ${OF_PATHS}`],
    letGo: [],
    sessions: 30,
    files: 200,
  },
};

function finalize(store, root, key, changedFiles) {
  const verification = { status: "passed", summary: "ok" };
  const asked = { projectRoot: root, idempotencyKey: key, title: key, summary: key, changedFiles, verification };
  const { outcome } = store.finalizeSession(asked);
  if (outcome !== "finalized") throw new Error(outcome);
}

/** Two rules that later work put in doubt, and a review request that holds both. */
function seed(store, root) {
  store.updateProject(store.addProject("Cedar Shop", root).id, { status: "tracked" });
  for (const name of RULES) {
    const rule = { kind: "pattern", title: name, body: name, appliesTo: [`scripts/${name}.mjs`] };
    store.recordKnowledge({ projectRoot: root, idempotencyKey: name, ...rule });
  }
  for (const name of RULES) finalize(store, root, `change ${name}`, [`scripts/${name}.mjs`]);
  buildIndexes(store);
  return store.requestAgentReview({ projectRoot: root, idempotencyKey: "review" }).request.id;
}

function standing(store) {
  const db = store.databaseHandle;
  const state = db.prepare(`SELECT last_revision FROM projection_state ${OF_PATHS}`).get();
  const { newest } = db.prepare("SELECT MAX(revision) AS newest FROM record_changes").get();
  return `index at ${state?.last_revision ?? "no state"} of ${newest}`;
}

async function run(name, { hold, letGo, sessions, files }) {
  const dir = mkdtempSync(join(tmpdir(), "behind-"));
  const root = join(dir, "cedar-shop");
  const database = join(dir, "db.sqlite");
  mkdirSync(root);
  const requestId = withStore(database, (store) => seed(store, root));
  const client = await connect(tree, dir, database);
  const call = async (dispatcher, operation, args) => JSON.parse(await client.call(dispatcher, operation, args));
  const { items } = await call("work_write_idempotent", "work_get_agent_review_context", { projectRoot: root });
  const verdicts = items.map(({ itemKind, id }) => ({ itemKind, itemId: id, verdict: "confirm", reason: "ok" }));
  const said = [`== ${name}`];
  const submit = async (when) => {
    const started = Date.now();
    const sent = { requestId, idempotencyKey: "verdicts", verdicts };
    const answer = await call("work_write_overwrite", "work_submit_agent_review_verdicts", sent);
    const took = Date.now() - started;
    const told = [answer.outcome, answer.reason, answer.completeness?.reason, answer.duplicate && "duplicate"];
    said.push(`  ${when}: ${told.filter(Boolean).join(" ")} (${took} ms; ${withStore(database, standing)})`);
    return answer.outcome !== "rejected";
  };
  const execute = (store, statements) => statements.forEach((sql) => store.databaseHandle.exec(sql));
  withStore(database, (store) => {
    execute(store, hold);
    for (let session = 0; session < sessions; session += 1) {
      const changed = Array.from({ length: files }, (_, file) => `web/${session}/${file}.svg`);
      finalize(store, root, `meanwhile ${session}`, changed);
    }
  });
  await submit("held");
  withStore(database, (store) => execute(store, letGo));
  const freed = Date.now();
  let taken = false;
  for (let repeat = 1; repeat <= TRIES; repeat += 1) taken = await submit(`let go, try ${repeat}`);
  while (!taken && Date.now() - freed < GIVE_UP_MS) {
    await sleep(PAUSE_MS);
    taken = await submit(`${Date.now() - freed} ms after letting go`);
  }
  await client.close();
  return said.join("\n");
}

for (const [name, how] of Object.entries(CASES)) console.log(await run(name, how));
