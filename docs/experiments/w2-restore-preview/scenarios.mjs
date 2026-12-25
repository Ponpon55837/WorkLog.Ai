// The fixed cases: the ones the issue names, and one for each boundary a mutant crosses. Each answers with its problems.
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { PRODUCT_ROOT, inspectDatabaseBackup } from "./product.mjs";
import { attempt, content, filesOf, folder, raw, traces, World } from "./world.mjs";
import { preview } from "./model.mjs";
import { truthOf } from "./truth.mjs";

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const bytes = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const counts = (onlyCurrent, onlyBackup, stateChanged) => ({ status: "compared", onlyCurrent, onlyBackup, stateChanged });

/** A, B in the backup; then A's verification corrected, B deleted, C recorded with an older completion. */
export function issueWorld() {
  const world = new World().seed();
  const a = world.add("passed", 600);
  const b = world.add("passed", 700);
  const source = world.backup("chosen");
  world.verify(a, "failed");
  world.remove(b);
  const c = world.add("passed", 100);
  return { world, source, a, b, c };
}

function shows(world, source, wanted, rules) {
  const seen = preview(source, world.path, rules);
  delete seen.expected;
  const problems = same(seen, wanted) ? [] : [`shown ${JSON.stringify(seen)}, wanted ${JSON.stringify(wanted)}`];
  if (wanted.status === "compared") {
    if (!same(wanted, { status: "compared", ...truthOf(world.path, source) })) problems.push("the case's own numbers are not the truth's");
  }
  return problems;
}

/** The restore must refuse and leave everything as it was when it looked. */
function refuses(world, source, rules, between, options = {}) {
  let before;
  let held;
  const look = () => {
    before = filesOf(world);
    held = existsSync(world.path) ? content(world.path) : null;
  };
  const run = attempt(world, source, { rules, between: { ...between, "under-lock": look }, ...options });
  if (run.result) return ["the restore went on"];
  if (!run.refused) return [`failed another way: ${run.error}`];
  if (before === undefined) return [];
  return [...traces(world, before), ...(content(world.path) === held ? [] : ["the database"])].map((x) => `moved: ${x}`);
}

/** `made` runs after this has read the source: a read may leave an empty WAL beside it, which a case may be about. */
function restores(world, source, rules, between, made = () => undefined) {
  const wanted = content(source);
  made();
  const run = attempt(world, source, { rules, between });
  if (!run.result) return [`did not restore: ${run.error?.message || run.error}`];
  return content(world.path) === wanted ? [] : ["restored something else"];
}

export const SCENARIOS = {
  "issue table: 1 / 1 / 1": (rules) => {
    const { world, source } = issueWorld();
    return shows(world, source, counts(1, 1, 1), rules);
  },
  "verification and void of one Session both change: counted once": (rules) => {
    const world = new World().seed();
    const a = world.add("failed");
    const source = world.backup("chosen");
    world.verify(a, "passed");
    world.voided(a, true);
    return shows(world, source, counts(0, 0, 1), rules);
  },
  "only the void changes": (rules) => {
    const world = new World().seed();
    const a = world.add();
    const source = world.backup("chosen");
    world.voided(a, true);
    return shows(world, source, counts(0, 0, 1), rules);
  },
  "no verification then one given": (rules) => {
    const world = new World().seed();
    const a = world.add(null);
    world.add(null);
    const source = world.backup("chosen");
    world.verify(a, "passed");
    return shows(world, source, counts(0, 0, 1), rules);
  },
  "both sides equal": (rules) => {
    const world = new World().seed();
    world.add();
    world.voided(world.add("failed"), true);
    return shows(world, world.backup("chosen"), counts(0, 0, 0), rules);
  },
  "voided again at another time, verified again with other words: no state changed": (rules) => {
    const world = new World().seed();
    const a = world.add("failed");
    world.voided(a, true);
    const b = world.add("passed");
    const source = world.backup("chosen");
    world.voided(a, false);
    world.voided(a, true);
    world.verify(b, "passed", "other words");
    return shows(world, source, counts(0, 0, 0), rules);
  },
  "only the text changes: 0 / 0 / 0, and the old preview no longer holds": (rules) => {
    const world = new World().seed();
    const a = world.add();
    const source = world.backup("chosen");
    world.retitle(a, "Another title");
    return [
      ...shows(world, source, counts(0, 0, 0), rules),
      ...refuses(world, source, rules, { confirming: () => world.retitle(a, "A third title") }),
    ];
  },
  "an empty database, either side": (rules) => {
    const world = new World().seed();
    const empty = world.backup("empty");
    world.add();
    const full = world.backup("full");
    const problems = shows(world, empty, counts(1, 0, 0), rules);
    world.remove(world.ids()[0]);
    return [...problems, ...shows(world, full, counts(0, 1, 0), rules)];
  },
  "ids in every script, and a verification that is not JSON": (rules) => {
    const world = new World().seed();
    world.add();
    world.stop();
    const put = (id, verification) =>
      raw(world.path, (db) => {
        const columns = db
          .prepare("SELECT name FROM pragma_table_info('sessions')")
          .all()
          .map(({ name }) => name)
          .filter((name) => !["walk_seq", "change_seq", "content_seq"].includes(name));
        const given = { id: "?1", idempotency_key: "?1", verification_json: "?2" };
        db.prepare(
          `INSERT INTO sessions (${columns}) SELECT ${columns.map((name) => given[name] ?? name)} FROM sessions LIMIT 1`,
        ).run(id, verification);
      });
    // U+FF5E sorts before U+1F600 in UTF-8 and after it in UTF-16.
    put("\u{1F600}", "not json");
    put("a", null);
    const source = world.backup("chosen");
    put("\uFF5E", null);
    put("é", '{"status":"passed"}');
    return shows(world, source, counts(2, 0, 0), rules);
  },
  "committed work still in the WAL counts": (rules) => {
    const world = new World().seed();
    world.add();
    const source = world.backup("chosen");
    raw(world.path, (db) => db.exec("PRAGMA wal_checkpoint(TRUNCATE)"));
    world.add();
    const waiting = readFileSync(`${world.path}-wal`).length > 0;
    return [...(waiting ? [] : ["nothing was in the WAL"]), ...shows(world, source, counts(1, 0, 0), rules)];
  },
  "a preview changes neither file": (rules) => {
    const { world, source } = issueWorld();
    world.stop();
    const before = [bytes(world.path), bytes(source)];
    preview(source, world.path, rules);
    return same(before, [bytes(world.path), bytes(source)]) ? [] : ["bytes changed"];
  },
  "nobody wrote; the service stops and folds its WAL in: restored": (rules) => {
    const { world, source } = issueWorld();
    return restores(world, source, rules);
  },
  "an Agent only read: restored": (rules) => {
    const { world, source } = issueWorld();
    return restores(world, source, rules, { confirming: () => world.audit() });
  },
  "a Session recorded while the dialog is open": (rules) => {
    const { world, source } = issueWorld();
    return refuses(world, source, rules, { confirming: () => world.add() });
  },
  "a Session recorded while the copy is built": (rules) => {
    const { world, source } = issueWorld();
    return refuses(world, source, rules, { "after-copy": () => world.add() });
  },
  "the backup replaced by another with as many Sessions": (rules) => {
    const { world, source, a } = issueWorld();
    world.retitle(a, "Another title");
    const other = world.backup("other");
    if (inspectDatabaseBackup(source).sessions !== inspectDatabaseBackup(other).sessions) return ["not as many"];
    return refuses(world, source, rules, { confirming: () => cpSync(other, source) });
  },
  "the backup replaced between the hash and the comparison": (rules) => {
    const { world, source, c } = issueWorld();
    world.voided(c, true);
    const other = world.backup("other");
    return refuses(world, source, rules, { previewing: () => cpSync(other, source) });
  },
  "the backup replaced after the restore began, before its copy": (rules) => {
    const { world, source } = issueWorld();
    const other = world.backup("other");
    return refuses(world, source, rules, { "before-copy": () => cpSync(other, source) });
  },
  "the backup replaced while it is copied, after the restore looked at it once": (rules) => {
    const { world, source } = issueWorld();
    const other = world.backup("other");
    return refuses(world, source, rules, { "before-copy, checked": () => cpSync(other, source) });
  },
  "two files that went their own ways from one copy, at the same revision": (rules) => {
    const { world, source } = issueWorld();
    const fork = join(world.root, "fork.bak");
    cpSync(source, fork);
    for (const [path, title] of [
      [source, "left"],
      [fork, "rght"],
    ]) {
      raw(path, (db) => db.prepare("UPDATE sessions SET title = ?").run(title));
    }
    return refuses(world, source, rules, { confirming: () => cpSync(fork, source) });
  },
  "a chosen file whose newest work is in its WAL": (rules) => {
    const { world, source } = issueWorld();
    const db = new DatabaseSync(source);
    try {
      db.exec("PRAGMA journal_mode = WAL; UPDATE sessions SET title = 'in the WAL'");
      return refuses(world, source, rules, { confirming: () => db.exec("UPDATE sessions SET title = 'later'") });
    } finally {
      db.close();
    }
  },
  "a chosen file in WAL mode with nothing beside it: restored": (rules) => {
    const { world, source } = issueWorld();
    return restores(world, source, rules, {}, () => raw(source, (db) => db.exec("PRAGMA journal_mode = WAL")));
  },
  "another program opens the chosen WAL-mode file, which puts an empty WAL beside it: restored": (rules) => {
    const { world, source } = issueWorld();
    let reading;
    const read = () => {
      reading = new DatabaseSync(source, { readOnly: true });
      reading.prepare("SELECT count(*) FROM sessions").get();
    };
    try {
      return restores(world, source, rules, { confirming: read }, () =>
        raw(source, (db) => db.exec("PRAGMA journal_mode = WAL")),
      );
    } finally {
      reading?.close();
    }
  },
  "the current database replaced by another at the same revision": (rules) => {
    const { world, source } = issueWorld();
    const revision = raw(world.path, (db) => db.prepare("SELECT data_revision AS r FROM change_revisions").get().r);
    return refuses(world, source, rules, {
      confirming: () => {
        world.stop();
        for (const suffix of ["", "-wal", "-shm"]) rmSync(`${world.path}${suffix}`, { force: true });
        const fresh = new World(folder()).seed();
        fresh.add();
        fresh.stop();
        raw(fresh.path, (db) => db.prepare("UPDATE change_revisions SET data_revision = ?").run(revision));
        cpSync(fresh.path, world.path);
      },
    });
  },
  "no current database: said, and restored": (rules) => {
    const { world, source } = issueWorld();
    world.stop();
    rmSync(world.path);
    return [
      ...shows(world, source, { status: "not-comparable", reason: "no-current" }, rules),
      ...restores(world, source, rules),
    ];
  },
  "a damaged current database: said, restored, and kept": (rules) => {
    const { world, source } = issueWorld();
    world.stop();
    writeFileSync(world.path, "not a database at all, only text".repeat(200));
    const problems = [
      ...shows(world, source, { status: "not-comparable", reason: "current-unreadable" }, rules),
      ...restores(world, source, rules),
    ];
    const kept = readdirSync(world.root).some((name) => name.includes(".replaced-"));
    return kept ? problems : [...problems, "the damaged file was not kept"];
  },
  "no current database when shown, one there when restored": (rules) => {
    const { world, source } = issueWorld();
    world.stop();
    const aside = join(world.root, "aside");
    cpSync(world.path, aside);
    rmSync(world.path);
    return refuses(world, source, rules, { confirming: () => cpSync(aside, world.path) });
  },
  "a backup of an older schema: said, and restored": (rules) => {
    const { world } = issueWorld();
    const source = join(world.root, "old.bak");
    cpSync(join(PRODUCT_ROOT, "tests/fixtures/upgrade/schema-46.sqlite"), source);
    const problems = shows(world, source, { status: "not-comparable", reason: "older-schema" }, rules);
    const run = attempt(world, source, { rules });
    return run.result ? problems : [...problems, `did not restore: ${run.error}`];
  },
  "a backup of another database: said, and restored": (rules) => {
    const { world } = issueWorld();
    const { source } = issueWorld();
    raw(source, (db) => db.exec("UPDATE schema_migrations SET applied_at = '2020-01-01T00:00:00.000Z'"));
    return [
      ...shows(world, source, { status: "not-comparable", reason: "different-lineage" }, rules),
      ...restores(world, source, rules),
    ];
  },
};
