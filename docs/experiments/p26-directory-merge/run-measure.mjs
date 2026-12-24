// Questions B and C. `node run-measure.mjs <files>` measures the grid for one directory size; `large` the 10-million-row
// cells; `extra` the mixed cell, write cost and file size; `checks` the counterexamples and the seek budget.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase, createMeter, createWriter, encodeCursor, fingerprint, instant, random } from "./lib.mjs";
import { grid, load, sessionAt } from "./build.mjs";
import { directPaths, readDirRows, readDirStats, readMerge, readProductMerge, totalByPaths } from "./merge.mjs";

const K = 20;
const READERS = {
  merge: readMerge,
  甲: readDirStats,
  "乙-scan": readDirRows,
  "乙-skip": (meter, directory, options) => readDirRows(meter, directory, { ...options, skip: true }),
};

function measure(meter, run, repeats = 3) {
  run(); // prepare the statements
  const times = [];
  let result;
  for (let i = 0; i < repeats; i += 1) {
    meter.reset();
    const start = process.hrtime.bigint();
    result = run();
    times.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  times.sort((a, b) => a - b);
  return {
    result,
    steps: meter.vmSteps(),
    executions: meter.executions,
    rows: meter.rows,
    ms: Number(times[times.length >> 1].toFixed(2)),
  };
}

/** The three pages of a list whose Sessions are `count` consecutive arrivals: first, second, last. */
function pagesOf(count) {
  const lastStart = Math.floor((count - 1) / K) * K;
  return [["first", 0], ...(count > K ? [["second", K]] : []), ...(count > 2 * K ? [["last", lastStart]] : [])];
}

function cell(files, perSession, perFile, readers = Object.keys(READERS), db = grid(files, perSession, perFile)) {
  const count = (files * perFile) / perSession;
  const meter = createMeter(db);
  const rows = [];
  for (const [page, start] of pagesOf(count)) {
    const cursor = start ? encodeCursor(sessionAt(count - start), fingerprint("db", "src")) : undefined;
    const expected = [];
    for (let rank = start; rank < Math.min(start + K, count); rank += 1) expected.push(sessionAt(count - 1 - rank).id);
    for (const reader of readers) {
      const { result, ...work } = measure(meter, () => READERS[reader](meter, "src", { limit: K, cursor }));
      assert.deepEqual(
        result.items.map((item) => item.id),
        expected,
        `${reader} ${files}/${perSession}/${perFile} ${page}`,
      );
      rows.push({ files, perSession, perFile, sessions: count, page, reader, ...work });
    }
  }
  const { result, ...work } = measure(meter, () => totalByPaths(meter, "src"), 1);
  assert.equal(result, count);
  rows.push({ files, perSession, perFile, sessions: count, page: "total", reader: "merge", ...work });
  db.close();
  return rows;
}

function print(rows) {
  console.log("| files | per Session | per file | Sessions | page | reader | VM steps | statements | rows | ms |");
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of rows) {
    console.log(
      `| ${r.files} | ${r.perSession} | ${r.perFile} | ${r.sessions} | ${r.page} | ${r.reader} | ${r.steps} | ${r.executions} | ${r.rows} | ${r.ms} |`,
    );
  }
}

const SIZES = { 10: [1, 10], 100: [1, 50], 1000: [1, 50, 500], 10000: [1, 50, 500] };

function runGrid(files) {
  const rows = [];
  for (const perSession of SIZES[files]) {
    for (const perFile of [1, 10, 100, 1000]) {
      // At least one Session, and at most a million rows here (`large` covers the rest).
      if (files * perFile < perSession || files * perFile > 1_000_000) continue;
      rows.push(...cell(files, perSession, perFile));
    }
  }
  print(rows);
  // Gate: one listing statement, one seek per file, one per occurrence of an emitted Session (question B's formula).
  for (const row of rows.filter((r) => r.reader === "merge" && r.page !== "total")) {
    assert.ok(row.executions <= 2 + row.files + K * row.perSession, `seek gate: ${JSON.stringify(row)}`);
  }
  // Gate: a later page costs no more than the first, however long the history (the cursor is inside the index seek).
  for (const row of rows.filter((r) => r.reader === "merge" && (r.page === "second" || r.page === "last"))) {
    const first = rows.find(
      (r) => r.reader === "merge" && r.page === "first" && r.perSession === row.perSession && r.perFile === row.perFile,
    );
    assert.ok(row.steps <= first.steps * 1.5, `history gate: ${JSON.stringify({ first, row })}`);
  }
}

/** One directory whose files have 1 to 1,000 Sessions each, one file per Session. */
function mixed() {
  const next = random(7);
  const bag = [];
  for (let file = 0; file < 1000; file += 1) for (let n = 1 + next(1000); n > 0; n -= 1) bag.push(file);
  for (let i = bag.length - 1; i > 0; i -= 1) {
    const j = next(i + 1);
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  const db = createDatabase("all");
  load(
    db,
    bag.map((file, i) => ({ ...sessionAt(i), paths: [`src/f${file}.ts`] })),
  );
  console.log(`\nmixed: 1000 files with 1..1000 Sessions each, ${bag.length} rows, seed 7`);
  print(cell(1000, 1, bag.length / 1000, Object.keys(READERS), db));
}

/** Write cost of 100 new Sessions and of voiding them, and the database's size, per shape. */
function writes() {
  const folder = mkdtempSync(join(tmpdir(), "p26-"));
  console.log("\nwrites into 1,000 files with 100 Sessions each (per Session: VM steps)");
  console.log("| per Session | shape | add | void | file bytes | bytes per path row |");
  console.log("| --- | --- | --- | --- | --- | --- |");
  for (const perSession of [1, 50, 500]) {
    for (const shape of ["brief", "partial", "dirStats", "dirRows"]) {
      const file = join(folder, `${shape}-${perSession}.sqlite`);
      const db = grid(1000, perSession, 100, shape, file);
      db.exec("VACUUM");
      const bytes = statSync(file).size;
      const meter = createMeter(db);
      const writer = createWriter(db, meter);
      const added = [];
      for (let i = 0; i < 100; i += 1) {
        const paths = [];
        for (let j = 0; j < perSession; j += 1) paths.push(`src/f${(i * perSession + j) % 1000}.ts`);
        added.push({ id: `n${i}`, seq: 1_000_000 + i, at: instant(1_000_000 + i), paths });
      }
      db.exec("BEGIN");
      for (const session of added) writer.add(session);
      const add = meter.vmSteps() / 100;
      meter.reset();
      for (const session of added) writer.remove(session.id);
      const remove = meter.vmSteps() / 100;
      db.exec("COMMIT");
      db.close();
      console.log(`| ${perSession} | ${shape} | ${add} | ${remove} | ${bytes} | ${(bytes / 100_000).toFixed(1)} |`);
    }
  }
  rmSync(folder, { recursive: true, force: true });
}

function counterexamples() {
  console.log("\ncounterexample 1: 10 direct files, 100,000 files below subdirectories (listing the direct files)");
  for (const subdirectories of [1, 10_000]) {
    const db = createDatabase("brief");
    const files = [];
    for (let i = 0; i < 100_000; i += 1) files.push(`src/d${i % subdirectories}/f${i}.ts`);
    for (let i = 0; i < 10; i += 1) files.push(`src/z${i}.ts`);
    load(
      db,
      files.map((path, i) => ({ ...sessionAt(i), paths: [path] })),
    );
    const meter = createMeter(db);
    for (const bug of [undefined, "noSkip"]) {
      const { result, ...work } = measure(meter, () => directPaths(meter, "src", { bug }));
      assert.equal(result.length, 10);
      console.log(`  subdirectories=${subdirectories} ${bug ?? "skip"}: ${JSON.stringify(work)}`);
    }
    db.close();
  }

  console.log("\ncounterexample 2: rows of another role are filtered after the seek unless the index leaves them out");
  for (const shape of ["brief", "partial"]) {
    for (const noise of [0, 100_000]) {
      const db = createDatabase(shape);
      const sessions = [{ ...sessionAt(0), paths: ["src/a.ts"] }];
      for (let i = 1; i <= noise; i += 1) sessions.push({ ...sessionAt(i), paths: ["src/a.ts"], role: "mentioned" });
      load(db, sessions);
      const meter = createMeter(db);
      const { result, ...work } = measure(meter, () => readMerge(meter, "src", { limit: K }));
      assert.equal(result.items.length, 1);
      console.log(`  ${shape} index, ${noise} other-role rows: ${JSON.stringify(work)}`);
    }
  }

  console.log("\nred: a cursor written as OR cannot bound the seek (100 files, 1,000 Sessions each, last page)");
  const db = grid(100, 1, 1000);
  const meter = createMeter(db);
  const cursor = encodeCursor(sessionAt(K), fingerprint("db", "src"));
  const first = measure(meter, () => readMerge(meter, "src", { limit: K }));
  const good = measure(meter, () => readMerge(meter, "src", { limit: K, cursor }));
  const bad = measure(meter, () => readMerge(meter, "src", { limit: K, cursor, bug: "orCursor" }));
  console.log(`  first page ${first.steps}, last page ${good.steps}, last page with OR cursor ${bad.steps} VM steps`);
  assert.ok(good.steps <= first.steps * 1.5);
  assert.ok(!(bad.steps <= first.steps * 1.5), "the history gate must reject the OR cursor");
  db.close();
}

/** The merge built on the product's helper, one prepared statement per file (needs `pnpm build`). */
async function productHelper() {
  const { mergedInKeyOrder } = await import("../../../packages/storage/dist/query/keyset.js");
  console.log("\nfirst page through mergedInKeyOrder, one prepared statement per file (median of 3)");
  for (const [files, perSession] of [
    [100, 1],
    [1000, 1],
    [10000, 1],
    [1000, 500],
    [10000, 500],
  ]) {
    const db = grid(files, perSession, 100, "brief");
    const meter = createMeter(db);
    const paths = directPaths(meter, "src");
    const want = readMerge(meter, "src", { limit: K }).items.map((item) => item.id);
    const times = [];
    for (let i = 0; i < 3; i += 1) {
      const start = process.hrtime.bigint();
      const got = readProductMerge(db, mergedInKeyOrder, paths, K);
      times.push(Number(process.hrtime.bigint() - start) / 1e6);
      assert.deepEqual(got, want);
    }
    const reused = measure(meter, () => readMerge(meter, "src", { limit: K })).ms;
    const prepared = times.sort((a, b) => a - b)[1].toFixed(1);
    console.log(`  files=${files} perSession=${perSession}: ${prepared} ms (one reused seek statement: ${reused} ms)`);
    db.close();
  }
}

/** Question E: a budget of seeks answers `incomplete`; cutting the file list instead answers a wrong page. */
function budget() {
  console.log("\nseek budget 20,000 (files + occurrences of the emitted Sessions)");
  const cases = [
    [1000, 1, K],
    [10000, 1, K],
    [10000, 50, K],
    [1000, 500, K],
    [10000, 500, K],
    [1000, 500, 100],
  ];
  for (const [files, perSession, limit] of cases) {
    const db = grid(files, perSession, 100);
    const meter = createMeter(db);
    const page = readMerge(meter, "src", { limit, maxSeeks: 20_000 });
    const answer = page.incomplete ? "incomplete" : "complete";
    console.log(`  files=${files} perSession=${perSession} page=${limit}: ${answer}`);
    assert.equal(Boolean(page.incomplete), files + perSession * (limit - 1) > 20_000);
    db.close();
  }
  // The newest Session changed only the file that sorts last.
  const db = createDatabase("brief");
  const sessions = [];
  for (let i = 0; i < 1001; i += 1)
    sessions.push({ ...sessionAt(i), paths: [`src/f${String(i).padStart(4, "0")}.ts`] });
  load(db, sessions);
  const meter = createMeter(db);
  const whole = readMerge(meter, "src", { limit: 1 }).items[0].id;
  const cut = directPaths(meter, "src").slice(0, 1000);
  const wrong = meter.get(
    `SELECT sp.session_id AS id FROM json_each(?) p CROSS JOIN session_paths sp ON sp.project_id = 'p1'
       AND sp.path_key = p.value ORDER BY sp.completed_at DESC, sp.walk_seq DESC LIMIT 1`,
    JSON.stringify(cut),
  ).id;
  console.log(`  red: keeping the first 1,000 of 1,001 files answers ${wrong} as the newest; the truth is ${whole}`);
  assert.equal(whole, "s1001");
  assert.notEqual(wrong, whole);
}

const what = process.argv[2];
console.log(`node ${process.version}, sqlite ${process.versions.sqlite}, ${cpus().length} x ${cpus()[0].model}`);
if (what === "extra") {
  mixed();
  writes();
} else if (what === "checks") {
  counterexamples();
  budget();
  await productHelper();
} else if (what === "large") {
  const rows = [];
  for (const perSession of [1, 500])
    rows.push(...cell(10_000, perSession, 1000, ["merge", "甲", "乙-scan", "乙-skip"]));
  print(rows);
} else {
  runGrid(Number(what));
}
