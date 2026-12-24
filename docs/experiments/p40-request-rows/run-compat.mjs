// node --no-warnings docs/experiments/p40-request-rows/run-compat.mjs
/* global structuredClone */
// E. Today's product given what the copy with rows makes, the copy given what today's product made, and the fields
// that differ between their answers.
// Truth: the two products are run; what each stored before is compared with what it holds after.
import { patchedProduct, TODAY } from "./setup.mjs";
import { at, Report } from "../exit-open-requests/report.mjs";
import { serve } from "./entries.mjs";
import { exchange, Machine, onDisk, product, tick } from "./world.mjs";

const report = new Report("run-compat");
const today = await product(TODAY);
const next = await product(await patchedProduct());

const attempt = (work) => {
  try {
    return { value: work() };
  } catch (error) {
    return { code: error.code, message: error.message };
  }
};
const tables = (machine) => JSON.stringify(machine.file().tables);
const written = (made) => {
  const machine = new Machine(made, onDisk()).start();
  machine.request();
  tick();
  machine.save(machine.read().reviewToken);
  tick();
  machine.request();
  tick();
  return machine;
};

at("a new file in today's product");
{
  const file = written(next).file();
  for (const entry of ["bundle", "stream"])
    for (const strategy of ["merge", "newer-wins"]) {
      const old = written(today);
      const before = tables(old);
      const { message } = attempt(() => old.import(file, { entry, strategy }));
      report.check(
        `today's product refuses a new file and keeps its own data (${entry}, ${strategy})`,
        message !== undefined && before === tables(old),
        message,
      );
      // The format is checked before the schema number, so the words name a field instead of asking for an update.
      report.check(`  LIMIT: and does not say that it needs an update (${entry}, ${strategy})`, !message.includes("請先更新"));
    }
  // Control: were the schema number no guard, the unknown table still is, so no row can be dropped in silence.
  file.schemaVersion = today.storage.LATEST_SCHEMA_VERSION;
  const { message } = attempt(() => new Machine(today).import(file));
  report.check("CONTROL: with an old schema number the same file is still refused", message !== undefined, message);
  console.log(`          ${message}`);
}

at("a new database in today's program");
{
  const machine = written(next);
  const { code, message } = attempt(() => machine.reopenedBy(today));
  report.check("today's program does not open a database with rows", message !== undefined, { code, message });
  console.log(`          ${message}`);
}

at("a token of today's product after the upgrade");
{
  const old = written(today);
  const { reviewToken } = old.read();
  const upgraded = old.reopenedBy(next);
  const waits = upgraded.pending();
  const saved = upgraded.save(reviewToken);
  report.check(
    "a token from before the upgrade still saves, and settles nothing",
    saved.outcome === "knowledge_page_saved" && upgraded.pending().join() === waits.join() && waits.length === 1,
    saved,
  );
  const again = upgraded.read();
  upgraded.save(again.reviewToken);
  report.check("  and the next read's token settles it", upgraded.pending().length === 0);
}

at("rows of a file that do not fit");
{
  const from = written(next);
  const file = from.file();
  const rows = file.tables.knowledge_page_update_requests;
  const taken = new Machine(next);
  delete rows.find((row) => row.answered_by === null).answered_by;
  taken.import(file);
  report.check("a row without answered_by waits", taken.pending().length === 1, taken.stored());
  const homeless = structuredClone(file);
  homeless.tables.knowledge_page_update_requests[0].page_id = "no-such-page";
  const other = new Machine(next);
  const result = attempt(() => other.import(homeless));
  report.check("a row of a page that is not there is left out", other.stored().length === 1, result.message);
}

at("both ways to import, both strategies");
for (const strategy of ["merge", "newer-wins"])
  for (const entry of ["bundle", "stream"]) {
    const a = written(next);
    const b = new Machine(next, onDisk()).adopt(a);
    a.save(a.read().reviewToken);
    tick();
    const late = b.request();
    const rounds = exchange(a, b, { strategy, entry });
    const pending = [a.pending(), b.pending()];
    report.check(
      `${strategy}, ${entry}: the answer and the later request both arrive`,
      rounds <= 2 && pending.every((ids) => ids.join() === late),
      { rounds, pending, rows: [a.stored(), b.stored()] },
    );
  }

at("the answers' fields");
{
  const fields = {};
  for (const [name, made] of Object.entries({ today, next })) {
    const served = await serve(made.root);
    const page = served.page();
    await page.request("mcp");
    const keys = (value) => Object.keys(value ?? {}).sort();
    const receipt = await served.agent("work_request_knowledge_page_update", {
      projectRoot: page.projectRoot,
      slug: "architecture",
    });
    const context = await page.read();
    const listed = await page.shown();
    fields[name] = {
      "MCP request receipt": [...keys(receipt), ...keys(receipt.page).map((key) => `page.${key}`)],
      "MCP read": [...keys(context), ...keys(context.page).map((key) => `page.${key}`)],
      "REST page": keys(listed),
      "MCP request dispatcher": [served.dispatchers.work_request_knowledge_page_update],
    };
    await served.close();
  }
  const changes = {};
  for (const [answer, before] of Object.entries(fields.today)) {
    const after = fields.next[answer];
    changes[answer] = {
      added: after.filter((key) => !before.includes(key)).join(", "),
      removed: before.filter((key) => !after.includes(key)).join(", "),
    };
  }
  console.table(changes);
  report.check(
    "no field of an answer is removed",
    ["MCP request receipt", "MCP read", "REST page"].every((answer) => changes[answer].removed === ""),
    changes,
  );
}
report.finish();
process.exit();
