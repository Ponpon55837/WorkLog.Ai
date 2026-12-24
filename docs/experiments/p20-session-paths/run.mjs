/*
 * `node run.mjs [--projection <module>] [--fault <name>] [--seed N] [--rounds N]`
 * Hand-written cases, seeded random sequences against the truth, and the same with key hashes cut to 3 bits, each
 * loaded into the prototype tables. Exit 0: all pass; 1: a difference, printed with the shortest data found.
 */
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs, inspect } from "node:util";
import { pathToFileURL, URL } from "node:url";
import { h48 } from "./path-key.mjs";
import { canonical, truth } from "./truth.mjs";
import { PROJECT } from "./cases/_shape.mjs";

const { values } = parseArgs({
  options: {
    projection: { type: "string" },
    fault: { type: "string" },
    seed: { type: "string", default: "659" },
    rounds: { type: "string", default: "300" },
  },
});
const module = await import(
  values.projection ? pathToFileURL(resolve(values.projection)).href : new URL("./reference.mjs", import.meta.url).href
);
const h3 = (projectId, text) => h48(projectId, text) % 8;
const OTHER = { id: "p2", name: "other", root_path: "/work/other" };
const create = (hash) => module.createProjection({ hash, fault: values.fault });

const DDL = `
CREATE TABLE session_paths (
  session_id TEXT NOT NULL, project_id TEXT NOT NULL, path_exact TEXT NOT NULL, path_key TEXT,
  key_hash INTEGER NOT NULL, exact_hash INTEGER NOT NULL, key_head INTEGER NOT NULL CHECK (key_head IN (0, 1)),
  rename_from_path TEXT, rename_to_path TEXT, change_kind INTEGER NOT NULL, role INTEGER NOT NULL,
  file_count INTEGER NOT NULL, completed_at INTEGER NOT NULL, session_walk_seq INTEGER NOT NULL,
  verification_status INTEGER NOT NULL, voided INTEGER NOT NULL CHECK (voided IN (0, 1)),
  in_progress INTEGER NOT NULL CHECK (in_progress IN (0, 1)), confirmed INTEGER NOT NULL CHECK (confirmed IN (0, 1)));
CREATE UNIQUE INDEX ux_session_paths_owner ON session_paths(session_id, path_exact);
CREATE INDEX idx_session_paths_key ON session_paths(key_hash, completed_at DESC, session_walk_seq DESC)
  WHERE voided = 0 AND key_head = 1;
CREATE INDEX idx_session_paths_exact ON session_paths(exact_hash, completed_at DESC, session_walk_seq DESC)
  WHERE voided = 0;
CREATE INDEX idx_session_paths_related ON session_paths(key_hash, completed_at DESC, session_walk_seq DESC)
  WHERE voided = 0 AND in_progress = 0 AND confirmed = 1 AND key_head = 1 AND file_count <= 20;`;

/** Reads by hash, then checks project and text: the answers must not depend on the hash. */
function checkReads(rows, expected, hash) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(DDL);
    const columns = db.prepare("SELECT name FROM pragma_table_info('session_paths')").all().map((c) => c.name);
    const insert = db.prepare(`INSERT INTO session_paths VALUES (${columns.map(() => "?").join(",")})`);
    for (const row of rows) insert.run(...columns.map((column) => row[column]));
    const where = `key_hash = ? AND project_id = ? AND COALESCE(path_key, path_exact) = ?
      AND voided = 0 AND key_head = 1`;
    const order = "ORDER BY completed_at DESC, session_walk_seq DESC";
    const history = db.prepare(`SELECT session_id FROM session_paths WHERE ${where} ${order}`);
    const related = db.prepare(`SELECT session_id FROM session_paths WHERE ${where}
      AND in_progress = 0 AND confirmed = 1 AND role = 0 AND file_count <= 20 ${order}`);
    const exact = db.prepare(`SELECT session_id FROM session_paths
      WHERE exact_hash = ? AND project_id = ? AND path_exact = ? AND voided = 0 ${order}`);
    const want = (matches) =>
      expected.rows
        .filter(matches)
        .sort((a, b) => b.completed_at - a.completed_at || b.session_walk_seq - a.session_walk_seq)
        .map((row) => row.session_id);
    const ids = (statement, ...parameters) => statement.all(...parameters).map((row) => row.session_id);
    for (const { project_id: p, path_exact: text, path_key } of expected.rows) {
      const key = path_key ?? text;
      const live = (r) => r.voided === 0 && r.project_id === p;
      const byKey = (r) => live(r) && r.key_head === 1 && (r.path_key ?? r.path_exact) === key;
      const usable = (r) => byKey(r) && !r.in_progress && r.confirmed && r.role === 0 && r.file_count <= 20;
      assert.deepEqual(ids(history, hash(p, key), p, key), want(byKey), `history of ${JSON.stringify(key)}`);
      assert.deepEqual(ids(related, hash(p, key), p, key), want(usable), `related by ${JSON.stringify(key)}`);
      const sameText = (r) => live(r) && r.path_exact === text;
      assert.deepEqual(ids(exact, hash(p, text), p, text), want(sameText), `exact ${JSON.stringify(text)}`);
    }
  } finally {
    db.close();
  }
}

function expand(step, hash) {
  const rows = step.rows.map(
    ([session_id, path_exact, path_key, key_head, from, to, change_kind, role, file_count]) => {
      const [completed_at, session_walk_seq, verification_status, voided, in_progress, confirmed] =
        step.of[session_id];
      return {
        session_id,
        project_id: PROJECT.id,
        path_exact,
        path_key,
        key_hash: hash(PROJECT.id, path_key ?? path_exact),
        exact_hash: hash(PROJECT.id, path_exact),
        key_head,
        rename_from_path: from,
        rename_to_path: to,
        change_kind,
        role,
        file_count,
        completed_at,
        session_walk_seq,
        verification_status,
        voided,
        in_progress,
        confirmed,
      };
    },
  );
  const stats = step.stats.map(([path, session_count, failed_count, last_completed_at]) => ({
    project_id: PROJECT.id,
    path,
    session_count,
    failed_count,
    last_completed_at,
  }));
  const skips = (step.skips ?? []).map(([session_id, column, reason]) => ({ session_id, column, reason }));
  return canonical({ rows, stats, skips });
}

/** Applies the operations one by one; after each, projection = truth = (when given) the hand-written answer. */
function play(operations, hash) {
  const projection = create(hash);
  const facts = { projects: [PROJECT, OTHER], sessions: [] };
  for (const operation of operations) {
    const upsert = operation.upsert ?? [];
    const changed = [...upsert.map((s) => s.id), ...(operation.remove ?? [])];
    facts.sessions = [...facts.sessions.filter((s) => !changed.includes(s.id)), ...upsert];
    projection.apply(facts, changed);
    const expected = truth(facts, { hash });
    if (operation.rows) assert.deepStrictEqual(expected, expand(operation, hash), "truth differs from the case");
    const got = canonical(projection.read());
    assert.deepStrictEqual(got, expected);
    checkReads(got.rows, expected, hash);
  }
}

const failure = (operations, hash) => {
  try {
    play(operations, hash);
  } catch (error) {
    return error;
  }
};

/** Drops operations, then Sessions, then list entries, while some difference remains. */
function shrink(operations, hash) {
  let best = operations;
  const attempt = (candidate) => (failure(candidate, hash) ? ((best = candidate), true) : false);
  for (let again = true; again; ) {
    again = false;
    for (let i = best.length - 1; i >= 0; i -= 1) if (attempt(best.toSpliced(i, 1))) again = true;
    for (let i = 0; i < best.length; i += 1) {
      for (let j = (best[i]?.upsert?.length ?? 0) - 1; j >= 0; j -= 1) {
        const upsert = best[i].upsert.toSpliced(j, 1);
        if (attempt(best.with(i, { ...best[i], upsert }))) again = true;
      }
      for (let j = 0; j < (best[i]?.upsert?.length ?? 0); j += 1) {
        for (const column of ["changed_files_json", "changed_file_changes_json"]) {
          let list;
          try {
            list = JSON.parse(best[i].upsert[j][column]);
          } catch {
            continue;
          }
          for (let k = Array.isArray(list) ? list.length - 1 : -1; k >= 0; k -= 1) {
            const smaller = list.toSpliced(k, 1);
            const session = { ...best[i].upsert[j], [column]: JSON.stringify(smaller) };
            if (attempt(best.with(i, { ...best[i], upsert: best[i].upsert.with(j, session) }))) {
              again = true;
              list = smaller;
            }
          }
        }
      }
    }
  }
  return best;
}

function randomOperations(seed) {
  let state = seed >>> 0;
  const next = (n) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const pick = (list) => list[next(list.length)];
  const paths = ["a", "A", "./a", "b", "c", "d/e", "d\\E", "/work/proj/a", "caf\u00e9", "cafe\u0301", "\u0130", "x:12"];
  const file = () => (next(30) === 0 ? pick([7, "", null]) : pick(paths));
  const session = () => {
    const id = `s${next(6)}`;
    const many = next(8) === 0 ? 18 + next(6) : next(5);
    const files = Array.from({ length: many }, (_, i) => (many > 5 && i > 2 ? `m${i}` : file()));
    const changes = Array.from({ length: next(3) }, () => ({
      path: pick(paths),
      status: pick(["added", "modified", "deleted", "renamed", "renamed"]),
      ...(next(3) ? { previousPath: pick(paths) } : {}),
    }));
    const raw = next(15) === 0 ? { [pick(["changed_files_json", "changed_file_changes_json"])]: pick(["[", "{}"]) } : {};
    return {
      id,
      project_id: Number(id.slice(1)) % 3 === 0 ? OTHER.id : PROJECT.id,
      walk_seq: Number(id.slice(1)) + 1,
      completed_at: `2026-03-0${1 + next(3)}T00:00:00.000Z`,
      changed_files_json: JSON.stringify(files),
      changed_file_changes_json: JSON.stringify(changes),
      changed_files_confirmed: next(5) ? 1 : 0,
      verification_json: pick([null, ...["passed", "failed", "not_run", "in_progress"].map((s) => `{"status":"${s}"}`)]),
      voided_at: next(6) ? null : "2026-03-09T00:00:00.000Z",
      ...raw,
    };
  };
  return Array.from({ length: 2 + next(8) }, () =>
    next(6) === 0 ? { remove: [`s${next(6)}`] } : { upsert: [session()] },
  );
}

const started = performance.now();
const caseFiles = readdirSync(new URL("./cases/", import.meta.url)).filter((f) => !f.startsWith("_"));
const cases = (await Promise.all(caseFiles.sort().map((f) => import(`./cases/${f}`)))).flatMap((m) => m.default);
let failed = 0;
const report = (name, operations, hash) => {
  const error = failure(operations, hash);
  if (!error) return true;
  failed += 1;
  const shortest = shrink(
    operations.map(({ upsert, remove }) => ({ upsert, remove })),
    hash,
  );
  const last = failure(shortest, hash) ?? error;
  console.log(`FAIL ${name}: ${last.message.split("\n")[0]}`);
  console.log(`  shortest data: ${inspect(shortest, { depth: 5, breakLength: 120 }).slice(0, 1200)}`);
  return false;
};

for (const [label, hash] of [["48-bit", h48], ["3-bit", h3]]) {
  const passed = cases.filter((c) => report(`[${label}] case "${c.name}"`, c.steps, hash)).length;
  console.log(`[${label}] cases: ${passed}/${cases.length}`);
  let round = 0;
  const rounds = Number(values.rounds);
  while (round < rounds && performance.now() - started < 45_000) {
    const seed = Number(values.seed) + round;
    if (!report(`[${label}] random seed=${seed}`, randomOperations(seed), hash)) break;
    round += 1;
  }
  console.log(`[${label}] random sequences: ${round}/${rounds} equal (seed ${values.seed})`);
}

// The 3-bit run is only evidence if keys really collide in it.
const keys = ["a", "b", "c", "d/e", "caf\u00e9", "i\u0307", "x:12", "k", "src/a.ts"];
console.log(`3-bit collisions among ${keys.length} sample keys: ${keys.length - new Set(keys.map((k) => h3("p1", k))).size}`);
console.log(`${failed === 0 ? "PASS" : "FAIL"} in ${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(failed === 0 ? 0 : 1);
