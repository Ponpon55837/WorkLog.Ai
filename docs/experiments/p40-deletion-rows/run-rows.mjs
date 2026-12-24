// A. The product's import with the deletion rule in it, against the product as it is and against wrong versions.
//
//   node docs/experiments/p40-deletion-rows/run-rows.mjs
//
// For each scenario: `back` = rows the import added although the history says this computer refuses them;
// `lost` = rows of the file the history does not refuse, and that are not here after the import.
import { execFile } from "node:child_process";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { check, expect, finish } from "../p40-version-trigger/lib.mjs";
import { History, both, bundleKeys, exported, imported, minus, perTable, rowKeys } from "./history.mjs";
import { openStore } from "./product.mjs";
import { convertOldRecords, rules, takeBack } from "./rules.mjs";
import { fixtureId, seedProjectDataWorld } from "./world.mjs";

/** Imports `bundle` and compares what came in with the history. */
function judge(history, machine, bundle, options) {
  const before = rowKeys(machine);
  const file = bundleKeys(bundle);
  const result = imported(machine, bundle, options);
  const after = rowKeys(machine);
  const refused = new Set([...file].filter((key) => history.refuses(machine, key)));
  // A project of the file whose folder is a project here joins that one: its own row never comes in.
  const joined = new Set(
    bundle.tables.projects
      .filter(({ id }) => result.selectedProjects.some((p) => p.id === id && p.resolution === "existing"))
      .map(({ id }) => `projects ${id}`),
  );
  return {
    file: file.size,
    refused,
    back: both(minus(after, before), refused),
    lost: minus(minus(minus(file, refused), after), joined),
    result,
  };
}

/** A project with a row in every project-data table, and a second one its rows refer to. */
function world(history, { name = "one", keepOrphan = false } = {}) {
  const machine = history.computer(name);
  const { result: seeded, step } = history.made(machine, () => seedProjectDataWorld(machine.folder, machine.store), {
    home: Symbol("world"),
  });
  const preference =
    "INSERT INTO attention_preferences (id, project_id, kind, source_id, source_revision, state, revision, updated_at) VALUES (?, ?, ?, ?, ?, 'hidden', 1, '2026-09-27T12:10:00.000Z')";
  if (!keepOrphan) {
    // The seed's one preference names a source that exists nowhere, which the product refuses to write; scenario 11
    // keeps it. Here it names a decision, and a second one names the project, as the kind `metadata` does.
    const { db } = machine.store;
    const [first, second] = seeded.sessionIds[0].map(
      (id) => db.prepare("SELECT id FROM session_decisions WHERE session_id = ?").get(id).id,
    );
    db.prepare("UPDATE attention_preferences SET source_id = ?").run(first);
    history.made(
      machine,
      () => {
        db.prepare(preference).run(
          fixtureId("attention-decision"),
          seeded.projectIds[0],
          "decision",
          second,
          "c".repeat(64),
        );
        db.prepare(preference).run(
          fixtureId("attention-metadata"),
          seeded.projectIds[0],
          "metadata",
          seeded.projectIds[0],
          "c".repeat(64),
        );
      },
      { home: step.home },
    );
  }
  Object.assign(machine, {
    projectId: seeded.projectIds[0],
    root: join(machine.folder, "alpha"),
    home: step.home,
    sessions: seeded.sessionIds[0],
    otherSessions: seeded.sessionIds[1],
  });
  return machine;
}
const DIAGRAM = JSON.stringify({ version: 1, nodes: [{ id: "entry", label: "Entry" }] });
const mapTo = (from, to) => [{ from: from.root, to: to.root }];
/** What a database of before the rule has: the ids in the audits, no more. */
function asUpgraded({ store }) {
  if (rules.off) return;
  store.db.exec("DELETE FROM deletion_record");
  convertOldRecords(store.db);
}
const forgetDeletions = (machine, rows) => rules.off || takeBack(machine.store.db, rows);
const recorded = (steps) => steps.flatMap((step) => [...step.rows].map((key) => key.split(" ")));

export const SCENARIOS = {
  "1 the file from before the deletion"(h) {
    const one = world(h);
    const file = exported(one);
    h.deleteProject(one);
    return judge(h, one, file);
  },
  "2a same folder, a project of its own there"(h) {
    const one = world(h);
    const twin = h.register(h.computer("twin", one.root));
    h.session(twin, "twin");
    h.knowledge(twin, "twin");
    h.deleteProject(one);
    return judge(h, one, exported(twin));
  },
  "2b as 2a, and it had imported this one's file"(h) {
    const one = world(h);
    const twin = h.register(h.computer("twin", one.root));
    h.session(twin, "twin");
    imported(twin, exported(one));
    h.deleteProject(one);
    return judge(h, one, exported(twin));
  },
  "3a another folder, same project id"(h) {
    const one = world(h);
    const other = h.computer("other");
    imported(other, exported(one), { remap: mapTo(one, other) });
    h.deleteProject(one);
    return judge(h, one, exported(other));
  },
  "3b another folder, another project id"(h) {
    const one = world(h);
    const other = h.register(h.computer("other"));
    h.session(other, "other");
    imported(other, exported(one), { remap: mapTo(one, other) });
    h.deleteProject(one);
    return judge(h, one, exported(other));
  },
  "3c as 3b, its folder mapped at the import"(h) {
    const one = world(h);
    const other = h.register(h.computer("other"));
    h.session(other, "other");
    imported(other, exported(one), { remap: mapTo(one, other) });
    h.deleteProject(one);
    return judge(h, one, exported(other), { remap: mapTo(other, one) });
  },
  "4a registered again, then the old file"(h) {
    const one = world(h);
    const file = exported(one);
    h.deleteProject(one);
    h.register(one);
    return judge(h, one, file);
  },
  "4b registered again, then its own new file"(h) {
    const one = world(h);
    h.deleteProject(one);
    h.register(one);
    h.session(one, "second life");
    const file = exported(one);
    return judge(h, one, file);
  },
  "5a new rows another computer made in the deleted project"(h) {
    const one = world(h);
    const other = h.computer("other", one.root);
    imported(other, exported(one));
    Object.assign(other, { projectId: one.projectId, home: one.home });
    other.store.updateProject(one.projectId, { status: "tracked" });
    const added = h.session(other, "unseen");
    h.knowledge(other, "unseen", { sessionId: added.id });
    h.deleteProject(one);
    return judge(h, one, exported(other));
  },
  "5a' as 5a, the folder registered again first"(h) {
    const one = world(h);
    const other = h.computer("other", one.root);
    imported(other, exported(one));
    Object.assign(other, { projectId: one.projectId, home: one.home });
    other.store.updateProject(one.projectId, { status: "tracked" });
    const added = h.session(other, "unseen");
    h.knowledge(other, "unseen", { sessionId: added.id });
    h.deleteProject(one);
    h.register(one);
    return judge(h, one, exported(other));
  },
  "5b rows made in the other computer's own project"(h) {
    const one = h.register(h.computer("one"));
    const session = h.session(one, "one");
    const twin = h.register(h.computer("twin", one.root));
    imported(twin, exported(one));
    h.session(twin, "twin");
    // Its own row, about a Session that is deleted here: the row comes in, without the Session.
    h.knowledge(twin, "about the other one's Session", { sessionId: session.id });
    // A row inside that Session goes the way of the Session.
    h.made(
      twin,
      () =>
        expect(
          twin.store.attachDiagram({
            sessionId: session.id,
            idempotencyKey: "d",
            title: "Fictional",
            kind: "architecture",
            formatVersion: 1,
            source: DIAGRAM,
          }),
          "diagram_attached",
        ),
      { partOf: session },
    );
    h.deleteProject(one);
    return judge(h, one, exported(twin));
  },
  "6 a part taken back"(h) {
    const { one, kept, dropped, home } = partly(h);
    const file = exported(one);
    h.deleteProject(one);
    h.tookBack(one, kept, home);
    forgetDeletions(one, recorded(kept));
    const first = judge(h, one, file);
    if (rules.off) return first;
    const taken = one.store.db.prepare("SELECT tbl, col, value FROM cleared_refs ORDER BY tbl, col").all();
    const right = taken.length === 2 && dropped.every(({ id }) => taken.some(({ value }) => value === id));
    return right ? first : { ...first, failed: `the record has ${JSON.stringify(taken)}` };
  },
  "6' then the rest"(h) {
    const { one, kept, dropped, home } = partly(h);
    const file = exported(one);
    h.deleteProject(one);
    h.tookBack(one, kept, home);
    forgetDeletions(one, recorded(kept));
    imported(one, file);
    h.tookBack(one, dropped);
    forgetDeletions(one, recorded(dropped));
    const second = judge(h, one, file);
    if (rules.off) return second;
    const again = exported(one);
    const facts = (bundle) =>
      JSON.stringify(
        bundle.tables.knowledge.map(({ id, session_id, supersedes_id }) => [id, session_id, supersedes_id]).sort(),
      );
    const right =
      facts(again) === facts(file) && one.store.db.prepare("SELECT count(*) AS n FROM cleared_refs").get().n === 0;
    return right ? second : { ...second, failed: "a reference did not go back to its column" };
  },
  "7 a record from before the rule, file 1"(h) {
    const one = world(h);
    const file = exported(one);
    h.deleteProject(one);
    asUpgraded(one);
    return judge(h, one, file);
  },
  "7b a record from before the rule, file 2b"(h) {
    const one = world(h);
    const twin = h.register(h.computer("twin", one.root));
    imported(twin, exported(one));
    h.deleteProject(one);
    asUpgraded(one);
    return judge(h, one, exported(twin));
  },
  "7c deleted, back by an import, then the upgrade"(h) {
    const one = world(h);
    const file = exported(one);
    h.deleteProject(one);
    one.store.close();
    // The program of before brought the project back, so its deletion no longer says anything.
    one.store = openStore(one.file, "now");
    imported(one, file);
    one.gone.clear();
    one.endedHomes.clear();
    one.endedSteps.clear();
    one.store.close();
    one.store = openStore(one.file, h.mode);
    h.open.push(one);
    asUpgraded(one);
    Object.assign(one, { home: one.home });
    one.store.updateProject(one.projectId, { status: "tracked" });
    const other = h.computer("other", one.root);
    imported(other, exported(one));
    Object.assign(other, { projectId: one.projectId, home: one.home });
    other.store.updateProject(one.projectId, { status: "tracked" });
    h.session(other, "later");
    return judge(h, one, exported(other));
  },
  "8 deleted, taken back, deleted again"(h) {
    const one = h.register(h.computer("one"));
    const step = h.session(one, "one");
    const file = exported(one);
    const gone = h.deleteProject(one);
    h.tookBack(one, [step], one.home);
    one.gone.clear();
    forgetDeletions(
      one,
      [...gone].map((key) => key.split(" ")),
    );
    imported(one, file);
    one.store.updateProject(one.projectId, { status: "tracked" });
    h.deleteProject(one);
    return judge(h, one, file);
  },
  "8' deleted while its id is still in the record"(h) {
    const one = world(h);
    const file = exported(one);
    h.deleteProject(one);
    one.store.close();
    one.store = openStore(one.file, "now");
    imported(one, file);
    one.store.close();
    one.store = openStore(one.file, h.mode);
    h.open.push(one);
    h.deleteProject(one);
    return judge(h, one, file);
  },
  "9 one Session deleted, the project stays"(h) {
    const one = world(h);
    const [first] = one.sessions;
    const file = exported(one);
    h.deleteSession(one, first);
    return judge(h, one, file);
  },
  "10 one Knowledge page deleted"(h) {
    const one = world(h);
    const file = exported(one);
    h.deleted(one, () => expect(one.store.deleteKnowledgePage(fixtureId("page-alpha")), "knowledge_page_deleted"));
    return judge(h, one, file);
  },
  "11 a preference whose source is nowhere, file 2b"(h) {
    const one = world(h, { keepOrphan: true });
    const twin = h.register(h.computer("twin", one.root));
    imported(twin, exported(one));
    h.deleteProject(one);
    return judge(h, one, exported(twin));
  },
  "12 one report deleted (a fourth deletion, by hand)"(h) {
    const one = world(h);
    const file = exported(one);
    h.deleted(one, () =>
      expect(one.store.deleteReportSummary(fixtureId("report-summary-alpha")), "report_summary_deleted"),
    );
    return judge(h, one, file);
  },
  "13 a report over all projects, made elsewhere, about a deleted Session"(h) {
    const other = world(h);
    const file = exported(other);
    const all = new Set(["report-request-all", "report-summary-all", "report-presentation-all"].map(fixtureId));
    const without = Object.fromEntries(
      Object.entries(file.tables).map(([table, rows]) => [table, rows.filter(({ id }) => !all.has(id))]),
    );
    const one = h.computer("one");
    imported(one, { ...file, tables: without });
    Object.assign(one, { projectId: other.projectId, home: other.home });
    h.deleteProject(one);
    one.endedHomes.clear();
    // The deletion of a project also deletes the reports over all projects that cite it; this one was not here yet.
    for (const table of ["report_synthesis_requests", "report_summaries", "report_presentations"])
      for (const { id } of file.tables[table]) if (all.has(id)) one.gone.add(`${table} ${id}`);
    return judge(h, one, file);
  },
};
function partly(h) {
  const one = h.register(h.computer("one"));
  const a = h.session(one, "a");
  const b = h.session(one, "b");
  const old = h.knowledge(one, "old rule", { sessionId: a.id });
  const next = h.knowledge(one, "new rule", { sessionId: b.id, supersedesId: old.id });
  // The step also archived the old rule: that audit row is a row of the old rule.
  for (const { id } of one.store.db.prepare("SELECT id FROM knowledge_audit WHERE knowledge_id = ?").all(old.id)) {
    const key = `knowledge_audit ${id}`;
    if (next.rows.delete(key)) old.rows.add(key);
  }
  return { one, kept: [h.stepOf.get(`projects ${one.projectId}`), a, next], dropped: [b, old], home: one.home };
}

/** Runs every scenario on one version of the product; a deletion or an import that throws is a failure of it. */
function run(version) {
  rules.off = version === "now";
  rules.wrong = new Set(["now", "rules"].includes(version) ? [] : [version]);
  return Object.entries(SCENARIOS).map(([name, scenario]) => {
    const history = new History(rules.off ? "now" : "rules");
    try {
      const { file, refused, back, lost, failed } = scenario(history);
      return {
        name,
        file,
        refused: refused.size,
        back: back.size,
        backRows: perTable(back),
        lost: lost.size,
        lostRows: perTable(lost),
        failed,
      };
    } catch (error) {
      if (rules.wrong.size === 0) throw error;
      return { name, back: 0, lost: 0, failed: error.message.slice(0, 120) };
    }
  });
}

const WRONG = {
  "own id alone": "blocked(x) without its parents",
  "mapped ids": "the parent looked up by the id it has here",
  "foreign keys alone": "without the parents no foreign key states",
  "formula list as written": "the emptied columns without supersedes_id",
  "plain insert": "INSERT instead of INSERT OR IGNORE",
  "convert live rows": "the upgrade records ids that are here again",
};
// What these leave open is a limit of the rule or of its data, written down as such.
const LIMITS = {
  7: "the old record has no ids of reports over all projects",
  "7b": "the old record names the project alone",
  12: "no deletion of a report is recorded, and it has a parent, its request",
  13: "the report names the Session in a JSON list alone, which is no parent",
  11: "a row whose parent exists nowhere has nothing that could refuse it",
};

if (process.argv[2] === "--version") {
  process.stdout.write(`\n${JSON.stringify(run(process.argv[3]))}`);
} else {
  // One process a version, as many at a time as there are processors.
  const versions = ["now", "rules", ...Object.keys(WRONG)];
  const done = {};
  const waiting = [...versions];
  const worker = async () => {
    for (let version = waiting.shift(); version; version = waiting.shift()) {
      const { stdout } = await promisify(execFile)(process.execPath, [import.meta.filename, "--version", version], {
        maxBuffer: 1e8,
      });
      done[version] = JSON.parse(stdout.slice(stdout.lastIndexOf("\n") + 1));
    }
  };
  await Promise.all(Array.from({ length: Math.min(availableParallelism(), 4) }, worker));

  const clean = ({ failed, back, lost }) => !failed && back === 0 && lost === 0;
  console.log("scenario | rows in the file | the history refuses | now: back / lost | rule: back / lost");
  done.rules.forEach((r, index) => {
    const now = done.now[index];
    console.log(`${r.name} | ${r.file} | ${r.refused} | ${now.back} / ${now.lost} | ${r.back} / ${r.lost}`);
  });
  console.log(`\nthe rows; the product as it is, scenario 1, back: ${done.now[0].backRows}`);
  done.rules.forEach((r, index) => {
    for (const [version, each] of [
      ["now", done.now[index]],
      ["rule", r],
    ])
      for (const kind of ["back", "lost"])
        if (each[kind] > 0 && (version === "rule" || each[kind] <= 10))
          console.log(`  ${r.name.split(" ")[0]}, ${version}, ${kind}: ${each[`${kind}Rows`]}`);
  });
  console.log("");
  for (const r of done.rules) {
    const limit = LIMITS[r.name.split(" ")[0]];
    if (limit)
      check(`LIMIT, not a pass: ${r.name}: rows that come back: ${r.back}: ${limit}`, r.back > 0 && r.lost === 0);
    else check(`${r.name}: nothing back, nothing lost`, clean(r), r.failed);
  }
  console.log("");
  for (const [version, what] of Object.entries(WRONG)) {
    const shown = done.rules.flatMap((r, index) => {
      const w = done[version][index];
      return clean(r) && !clean(w)
        ? [
            `${r.name.split(" ")[0]} (${[w.failed, w.back + w.lost > 0 && `${w.back} back, ${w.lost} lost`].filter(Boolean).join("; ")})`,
          ]
        : [];
    });
    check(`wrong: ${what}: ${shown.join(", ") || "not shown"}`, shown.length > 0);
  }
  finish();
}
