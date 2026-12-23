// node docs/experiments/exit-upgrade-writes/run-origins.mjs
// What an older release or a file says of Git stays a claim. The project is a real repository and the old records name
// its real HEAD, so the claim is true and a rule that confirms by comparing would confirm it. The old events look like
// the server's own facts of this version. After the upgrade, after an import and after every later write, neither the
// commit of an old Session nor an old event may read as something this server observed.
import { execFileSync } from "node:child_process";
import process from "node:process";
import { operationsOf } from "./operations.mjs";
import { each, Report } from "./report.mjs";
import { emptyWorld, exportAll, importOnce, WAY_NAMES } from "./transfer.mjs";
import { originBreaches } from "./truth.mjs";
import {
  chosenSamples,
  NEW,
  openMcp,
  openRest,
  prepareBeforePrints,
  prepareSample,
  SAMPLE_VERSIONS,
  START_KEYS,
  withDatabase,
} from "./world.mjs";

const report = new Report("origins");
const NEWEST = SAMPLE_VERSIONS.at(-1);
const open = (kind, world, options) => (kind === "mcp" ? openMcp : openRest)(NEW, world, options);

function repository(root) {
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
      env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "start");
  return git("rev-parse", "HEAD");
}

/** Old records that claim the real HEAD, and old events with the fields of this version's own facts. */
function claim(world) {
  world.head = repository(world.roots.alpha);
  withDatabase(world.file, (db) => {
    const keys = ["alpha-session-1", "alpha-session-2", ...START_KEYS];
    for (const key of keys) {
      const { id } = db.prepare("SELECT id FROM sessions WHERE idempotency_key = ?").get(key);
      db.prepare("UPDATE sessions SET commit_sha = ?, git_branch = 'main' WHERE id = ?").run(world.head, id);
      const at = "2026-12-03T00:00:00.000Z";
      const seen = {
        source: "server_observed_git",
        ref: "main",
        headCommit: world.head,
        branch: "main",
        observedAt: at,
      };
      for (const field of ["startSource", "segmentBase", "baselineFingerprint", "git"])
        db.prepare(
          `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at)
           VALUES (?, ?, 'note', 'Observed by the server.', ?, ?)`,
        ).run(`${field}-${key}`, id, JSON.stringify({ field, ...seen, worktree: "x", capturedAt: at, paths: [] }), at);
    }
  });
  return world;
}

const read = (world) =>
  withDatabase(
    world.file,
    (db) => ({
      sessions: db.prepare("SELECT id, checkout, commit_sha, verification_json FROM sessions").all(),
      events: db.prepare("SELECT id, origin FROM work_events").all(),
    }),
    { readOnly: true },
  );
const stateOf = ({ sessions }) =>
  new Map(
    sessions.map(({ id, checkout, verification_json: text }) => [
      id,
      { checkout, inProgress: JSON.parse(text ?? "{}")?.status === "in_progress" },
    ]),
  );

/** The commit the record already holds is sent again, whole and as a prefix this repository confirms. */
function sameCommit(kind, world, sessionId) {
  const send = (git) => (entry) =>
    kind === "mcp"
      ? entry.call("work_write_overwrite", "work_update_session_metadata", { sessionId, git })
      : entry.call("PATCH", `/api/sessions/${sessionId}/metadata`, { git });
  return [
    { name: "metadata: the commit the record holds", send: send({ commitSha: world.head, branch: "main" }) },
    { name: "metadata: a prefix of it", send: send({ commitSha: world.head.slice(0, 12) }) },
  ];
}

/** Every write of the entry, each followed by the question who vouches for the rows of `known`. */
async function writeAll(kind, world, entry, known) {
  const breaches = [];
  const id = (key) =>
    withDatabase(world.file, (db) => db.prepare("SELECT id FROM sessions WHERE idempotency_key = ?").get(key).id);
  const finished = id("alpha-session-1");
  let judged = 0;
  let observed = 0;
  let before = stateOf(read(world));
  for (const { name, send } of [...sameCommit(kind, world, finished), ...operationsOf(kind, world)]) {
    await send(entry);
    const now = read(world);
    const finalizing = name.startsWith("finalize:");
    const found = originBreaches({ known, ...now, before, head: world.head, finalizing });
    breaches.push(...found.map((breach) => `${name}: ${breach}`));
    const next = stateOf(now);
    for (const [key, { checkout }] of next) if (checkout !== null && before.get(key)?.checkout === null) observed += 1;
    before = next;
    judged += 1;
  }
  const answer =
    kind === "mcp"
      ? await entry.call("work_read", "work_get_session", { sessionId: finished })
      : await entry.call("GET", `/api/sessions/${finished}`);
  const shown = answer.value.session ?? answer.value;
  if (shown.id !== finished) breaches.push("the finished record could not be read");
  if (shown.checkout !== undefined) breaches.push("the entry shows the finished record with a checkout");
  return { breaches, judged, observed };
}

const idsOf = ({ sessions, events }) => new Set([...sessions, ...events].map(({ id }) => id));
async function upgraded(kind, prepare, patch) {
  const world = claim(await prepare());
  const known = withDatabase(
    world.file,
    (db) =>
      new Set(
        db
          .prepare("SELECT id FROM sessions UNION ALL SELECT id FROM work_events")
          .all()
          .map(({ id }) => id),
      ),
  );
  const entry = await open(kind, world, { patch });
  const first = originBreaches({ known, ...read(world) }).map((breach) => `the upgrade: ${breach}`);
  const { breaches, judged, observed } = await writeAll(kind, world, entry, known);
  await entry.close();
  return { breaches: [...first, ...breaches], judged, observed };
}

// ---- After the upgrade -----------------------------------------------------------------------------------------------
const old = [
  ...chosenSamples().map((version) => [`schema ${version}`, () => prepareSample(version)]),
  ["the schema before prints", () => prepareBeforePrints()],
].flatMap(([name, prepare]) => ["mcp", "rest"].map((kind) => ({ name, kind, prepare })));
await each(old, 4, async (run) => Object.assign(run, await upgraded(run.kind, run.prepare)));
for (const kind of ["mcp", "rest"]) {
  const own = old.filter((run) => run.kind === kind);
  report.check(
    `${kind}: what an older release stored stays a claim, after the upgrade and after every write`,
    own.flatMap(({ name, breaches }) => breaches.map((breach) => `${name}, ${breach}`)),
    own.reduce((sum, { judged }) => sum + judged, 0),
  );
}
// Without this the checks above could be green because the server never reads the repository at all.
report.check(
  "the server does observe the HEAD of these repositories, for a record that is completed now",
  old.filter(({ observed }) => observed === 0).map(({ name, kind }) => `${kind}, ${name}: nothing was observed`),
  old.length,
);

// ---- After an import -------------------------------------------------------------------------------------------------
const source = claim(prepareSample(NEWEST));
const maker = await openRest(NEW, source);
for (const { send } of operationsOf("rest", source).filter(({ name }) => name.startsWith("finalize:")))
  await send(maker);
const honest = await exportAll(maker);
await maker.close();
const own = read(source);
const imports = WAY_NAMES.map((way, index) => ({ text: honest, way, kind: index === 0 ? "rest" : "mcp" }));
await each(imports, 3, async (run) => {
  const world = { ...emptyWorld(), version: NEWEST, roots: source.roots, head: source.head };
  await importOnce(run.way, world, run.text, "newer-wins");
  const now = read(world);
  const known = idsOf(now);
  run.breaches = originBreaches({ known, ...now }).map((breach) => `the import: ${breach}`);
  if (now.sessions.length !== own.sessions.length) run.breaches.push("the import did not bring every Session");
  withDatabase(world.file, (db) => db.exec("UPDATE projects SET status = 'tracked'"));
  const entry = await open(run.kind, world);
  const later = await writeAll(run.kind, world, entry, known);
  await entry.close();
  run.breaches.push(...later.breaches);
  run.judged = later.judged;
});
console.log(`\nthe exported database held ${own.sessions.filter(({ checkout }) => checkout).length} observed commits`);
report.check(
  "what an import brought stays a claim, after the import and after every write",
  imports.flatMap(({ way, breaches }) => breaches.map((breach) => `${way}, ${breach}`)),
  imports.reduce((sum, { judged }) => sum + judged, 0),
);

/** A file that says of itself that the server saw it: a source for every commit, or an origin for every event. */
const forged = [
  ["sessions", "checkout", "main"],
  ["work_events", "origin", "server"],
].flatMap(([table, column, value]) => {
  const bundle = JSON.parse(honest);
  for (const row of bundle.tables[table]) row[column] = value;
  return WAY_NAMES.map((way) => ({ name: `${table}.${column}`, way, text: JSON.stringify(bundle) }));
});
await each(forged, 3, async (run) => {
  const world = { ...emptyWorld(), version: NEWEST };
  await (await openRest(NEW, world)).close();
  const refusal = await importOnce(run.way, world, run.text, "newer-wins").then(
    () => "",
    (error) => error.message,
  );
  const now = read(world);
  const vouched = originBreaches({ known: idsOf(now), ...now });
  run.answer = refusal ? "refused" : "taken without the source";
  run.breaches = [
    ...vouched.slice(0, 1),
    ...(refusal && now.sessions.length > 0 ? ["rows of the refused file were stored"] : []),
    ...(refusal && !refusal.includes("supported columns") ? [`refused for another reason: ${refusal}`] : []),
  ];
});
for (const { name, way, answer } of forged) console.log(`  a file with ${name}, ${way}: ${answer}`);
report.check(
  "a file that says the server saw its rows is refused, or taken without what it says",
  forged.flatMap(({ name, way, breaches }) => breaches.map((breach) => `${way}, ${name}: ${breach}`)),
  forged.length,
);

// ---- The wrong versions ------------------------------------------------------------------------------------------------
const WRONG = ["upgrade-trusts-old-events", "upgrade-confirms-old-commits", "same-commit-confirms"];
const wrong = WRONG.map((patch) => ({ patch }));
await each(wrong, 3, async (run) => Object.assign(run, await upgraded("mcp", () => prepareSample(NEWEST), run.patch)));
console.log("");
for (const { patch, breaches } of wrong) {
  console.log(`wrong version ${patch}: ${breaches[0]}`);
  report.check(`wrong version: ${patch} is seen`, breaches.length > 0 ? [] : ["not seen"]);
}
report.finish();
