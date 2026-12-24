// node --no-warnings docs/experiments/p40-request-rows/run-migration.mjs
// A. Every state the one cell can be in, made by today's product with its own operations, then read two ways by the copy
// with rows: the database upgraded, and the file today's product exported imported into an empty database.
// Truth: `asked` and `settled` are written down by the case as it calls, never read from the cell.
import { copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { patchedProduct, TODAY } from "./setup.mjs";
import { at, Report } from "../exit-open-requests/report.mjs";
import { exchange, folder, Machine, onDisk, product, resetClock, seedIds, tick } from "./world.mjs";

const today = await product(TODAY);
const next = await product(await patchedProduct());
const report = new Report("run-migration");

const written = (m) => {
  m.request();
  tick();
  m.save(m.read().reviewToken);
  tick();
};
const request = (m) => {
  const at = m.request();
  tick();
  return at;
};

/** Each case answers the times that still wait when the old product stops, by what was asked and seen. */
const CASES = [
  ["never written, asked once", (m) => [request(m)]],
  ["never written, asked twice", (m) => [request(m), request(m)], "the cell kept only the later one"],
  ["written by an Agent, nothing waits", (m) => (written(m), [])],
  [
    "written in the Web, nothing waits",
    (m) => {
      request(m);
      m.webSave(m.page());
      return [];
    },
  ],
  ["written, asked after", (m) => (written(m), [request(m)])],
  ["written, asked twice after", (m) => (written(m), [request(m), request(m)]), "the cell kept only the later one"],
  [
    "asked, then a section update",
    (m) => {
      written(m);
      const time = request(m);
      m.updateSection(m.read().reviewToken);
      return [time];
    },
  ],
  [
    "asked, then marked checked",
    (m) => {
      written(m);
      const time = request(m);
      m.check(m.read().reviewToken);
      return [time];
    },
  ],
  [
    "asked between the read and the save",
    (m) => {
      written(m);
      const { reviewToken } = m.read();
      tick();
      const time = request(m);
      m.save(reviewToken);
      return [time];
    },
    "the save had emptied the cell",
  ],
  [
    "asked while the Web editor was open",
    (m) => {
      written(m);
      const page = m.page();
      const time = request(m);
      m.webSave(page);
      return [time];
    },
    "the save had emptied the cell",
  ],
];

const table = [];
for (const [index, [name, make, lost]] of CASES.entries()) {
  at(name);
  seedIds(index + 1);
  resetClock();
  const old = new Machine(today, onDisk()).start();
  const waits = make(old);
  const cell = old.pending();
  const file = old.file();
  const revision = old.db.prepare("SELECT data_revision AS n FROM change_revisions").get().n;
  const upgraded = old.reopenedBy(next);
  const rows = upgraded.stored();
  const imported = { bundle: new Machine(next), stream: new Machine(next) };
  for (const [entry, machine] of Object.entries(imported)) machine.import(file, { entry });

  report.check(`${name}: the upgrade keeps what the cell held, one pending row each`, sameTimes(rows, cell), rows);
  if (lost) {
    // What the old product had already lost is not in its database, so no conversion can bring it back.
    report.check(`${name}: the old product had lost a request (${lost})`, cell.length < waits.length, { waits, cell });
  } else report.check(`${name}: the rows are the requests that wait`, sameTimes(rows, waits), { rows, waits });
  report.check(`${name}: upgrade, file and stream give the same rows`, same(rows, imported.bundle, imported.stream));
  report.check(
    `${name}: the upgrade is no data change`,
    revision === upgraded.db.prepare("SELECT data_revision AS n FROM change_revisions").get().n,
  );
  table.push({ case: name, waits: waits.length, cell: cell.length, rows: rows.length, lostBefore: lost ?? "" });
  for (const machine of [old, upgraded, ...Object.values(imported)]) machine.close();
}

function sameTimes(rows, times) {
  return (
    JSON.stringify(rows.map((row) => row.requested_at).sort()) === JSON.stringify([...times].sort()) &&
    rows.every((row) => row.answered_by === null)
  );
}

function same(rows, ...machines) {
  return machines.every((machine) => JSON.stringify(machine.stored()) === JSON.stringify(rows));
}

/** Two machines of today's product that hold the same written page and the same waiting request. */
function pair(seed) {
  seedIds(seed);
  resetClock();
  const a = new Machine(today, onDisk()).start();
  written(a);
  request(a);
  const b = new Machine(today, onDisk()).adopt(a);
  return { a, b };
}

at("two machines upgrade apart");
{
  const { a, b } = pair(50);
  const upgradedA = a.reopenedBy(next);
  tick();
  tick();
  const upgradedB = b.reopenedBy(next);
  report.check("two machines, upgraded at different times, give the request one id", same(a2(upgradedA), upgradedB));
  const oldFile = b.file();
  tick();
  const context = upgradedA.read();
  upgradedA.save(context.reviewToken);
  const answered = upgradedA.stored();
  report.check("the upgraded request is answered by a save that saw it", upgradedA.pending().length === 0, answered);
  for (const entry of ["bundle", "stream"]) {
    upgradedA.import(oldFile, { entry });
    report.check(`an old file does not bring the answered request back (${entry})`, same(answered, upgradedA));
  }
  const rounds = exchange(upgradedA, upgradedB);
  report.check("the other machine takes the answer", upgradedB.pending().length === 0 && rounds <= 2, { rounds });
  for (const machine of [a, b, upgradedA, upgradedB]) machine.close();
}

function a2(machine) {
  return machine.stored();
}

at("answered before the upgrade on one machine only");
{
  const { a, b } = pair(51);
  tick();
  a.save(a.read().reviewToken);
  const [upgradedA, upgradedB] = [a.reopenedBy(next), b.reopenedBy(next)];
  const rounds = exchange(upgradedA, upgradedB);
  const pending = [upgradedA.pending().length, upgradedB.pending().length];
  // The limit: the answer left no trace, so the request waits once more on both. It is not lost and ends with one answer.
  report.check("LIMIT: a request answered before the upgrade waits again when the other copy arrives", rounds <= 3, {
    rounds,
    pending,
  });
  tick();
  upgradedA.save(upgradedA.read().reviewToken);
  exchange(upgradedA, upgradedB);
  const after = [upgradedA.pending().length, upgradedB.pending().length];
  report.check(
    "  and one more answer ends it on both",
    after.every((count) => count === 0),
    after,
  );
  table.push({ case: "answered on A before the upgrade, B's copy waits", waits: 0, cell: 1, rows: pending[0] });
  for (const machine of [a, b, upgradedA, upgradedB]) machine.close();
}

at("an old file with another spelling of the time");
{
  const { a, b } = pair(52);
  const upgraded = a.reopenedBy(next);
  const file = b.file();
  const page = file.tables.knowledge_pages[0];
  const canonical = page.update_requested_at;
  page.update_requested_at = canonical.replace(".000Z", "+00:00");
  const imported = new Machine(next);
  imported.import(file);
  report.check("a time spelled another way gives the same id", same(upgraded.stored(), imported), imported.stored());
  page.update_requested_at = "yesterday";
  let refused = "";
  try {
    new Machine(next).import(file);
  } catch (error) {
    refused = error.message;
  }
  report.check("a cell that holds no time is refused, as today", refused.includes("update_requested_at"), refused);
  for (const machine of [a, b, upgraded, imported]) machine.close();
}

/** A copy of one of the databases released versions made (synthetic, kept for the upgrade tests), changed by `edit`. */
function released(file, edit = () => {}) {
  const path = join(folder("db"), "work.db");
  copyFileSync(join(SAMPLES, file), path);
  const db = new DatabaseSync(path);
  edit(db);
  db.close();
  return path;
}
const SAMPLES = join(TODAY, "tests/fixtures/upgrade");

at("databases of released versions");
{
  const files = readdirSync(SAMPLES).filter((name) => name.endsWith(".sqlite"));
  const unlike = files.filter((file) => {
    const [old, upgraded] = [new Machine(today, released(file)), new Machine(next, released(file))];
    const alike = sameTimes(upgraded.stored(), old.pending()) && old.pending().length === 1;
    for (const machine of [old, upgraded]) machine.close();
    return !alike;
  });
  report.check(
    `${files.length} databases of released versions: one waiting request each, one row`,
    unlike.length === 0,
    unlike,
  );
}

/**
 * A hidden reminder names its page's state by a hash that holds the request's time, and migration 57 carries that hash
 * over the times it respells: it reads the pages before their requests are rows. Truth: what today's product shows.
 */
for (const spelling of ["Z", "+00:00"]) {
  at(`a hidden reminder, times ending in ${spelling}`);
  const respell = (db) =>
    db.exec(`UPDATE knowledge_pages SET update_requested_at = replace(update_requested_at, 'Z', '${spelling}')`);
  const reminders = (machine, view) =>
    machine.store.getAttention({ view, page: 1, pageSize: 50 }).items.filter((item) => item.kind === "knowledge_page");
  const shown = new Machine(today, released("schema-46.sqlite"));
  for (const { name } of shown.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_instant_knowledge_pages_%'")
    .all())
    shown.db.exec(`DROP TRIGGER ${name}`);
  respell(shown.db);
  const [item] = reminders(shown, "active");
  const hidden = released("schema-46.sqlite", (db) => {
    respell(db);
    db.prepare(
      `INSERT INTO attention_preferences (id, project_id, kind, source_id, source_revision, state, revision, updated_at)
       VALUES ('hidden', ?, ?, ?, ?, 'hidden', 1, '2026-12-05T00:00:00.000Z')`,
    ).run(item.projectId, item.kind, item.sourceId, item.sourceRevision);
  });
  const copy = () => {
    const path = join(folder("db"), "work.db");
    copyFileSync(hidden, path);
    return path;
  };
  const old = new Machine(today, copy());
  const file = old.file();
  const [page] = file.tables.knowledge_pages;
  page.update_requested_at = page.update_requested_at.replace("Z", spelling);
  file.tables.attention_preferences[0].source_revision = item.sourceRevision;
  let upgraded = "";
  try {
    const machine = new Machine(next, copy());
    upgraded = reminders(machine, "suppressed").length;
    machine.close();
  } catch (error) {
    upgraded = String(error.cause ?? error);
  }
  report.check(
    `a hidden reminder of a request stays hidden after the upgrade (${spelling})`,
    upgraded === 1 && reminders(old, "suppressed").length === 1,
    upgraded,
  );
  for (const entry of ["bundle", "stream"]) {
    const imported = new Machine(next);
    let rows = "";
    try {
      imported.import(file, { entry });
      rows = imported.stored();
    } catch (error) {
      rows = String(error);
    }
    report.check(
      `its file is imported, the request in its stored spelling (${spelling}, ${entry})`,
      Array.isArray(rows) && sameTimes(rows, old.pending()),
      rows,
    );
    imported.close();
  }
  for (const machine of [shown, old]) machine.close();
}

console.table(table);
report.finish();
