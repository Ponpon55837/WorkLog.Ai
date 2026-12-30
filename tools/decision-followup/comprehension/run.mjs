// `node run.mjs <product tree> <work folder> <results.jsonl> <size=model,...> [forms] [scenarios] [repeats]`: fresh `claude -p` agents close a
// piece of work; what they stored is graded. Finished trials are not run again.
import console from "node:console";
import process from "node:process";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FORMS } from "./forms.mjs";
import { gradeOf, saidOf } from "./grade.mjs";
import { promptOf, SCENARIOS } from "./scenarios.mjs";
import { answerOf, toolUses } from "./subject.mjs";

const [paths, picked] = [process.argv.slice(2, 5), process.argv.slice(6)];
const [tree, work, results] = paths.map((path) => resolve(path));
const pick = (place, all) => picked[place]?.split(",") ?? all;
const forms = pick(0, Object.keys(FORMS));
const scenarios = pick(1, Object.keys(SCENARIOS));
/** The models by size (`small`, `middle`, `large`): the results name only the size. */
const models = new Map(process.argv[5].split(",").map((given) => given.split("=")));
const repeats = Number(picked[2] ?? 5);
const AT_ONCE = 8;
const { WorkIntelligenceStore } = await import(pathToFileURL(join(tree, "packages/storage/dist/index.js")));
const folderOf = (name) => createHash("sha256").update(name).digest("hex").slice(0, 10);
const linesOf = (path) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []);

/** The project folder and a database that tracks it. */
function seed(name, { files }) {
  const root = join(work, folderOf(name), "cedar-shop");
  const database = join(work, folderOf(name), "seed.sqlite");
  rmSync(dirname(root), { recursive: true, force: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=seed", "-c", "user.email=seed@example.invalid", ...args], { cwd: root });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "seed");
  const store = new WorkIntelligenceStore(database);
  store.updateProject(store.addProject("Cedar Shop", root).id, { status: "tracked" });
  store.close();
  return { root, database };
}

function runSubject({ id, form, model }, prompt, { root, database }) {
  const scratch = join(work, folderOf(id));
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  const [db, log] = ["db.sqlite", "writes.jsonl"].map((file) => join(scratch, file));
  copyFileSync(database, db);
  const server = [join(import.meta.dirname, "ask-proxy.mjs"), form, log, join(tree, "apps/mcp/dist/index.js")];
  return answerOf({ scratch, root, database: db, model: models.get(model), prompt, server }).then((events) => ({
    log,
    events,
  }));
}

const seeds = new Map(scenarios.map((name) => [name, seed(name, SCENARIOS[name])]));
const finished = new Set(linesOf(results).map((line) => JSON.parse(line).id));
const queue = forms
  .flatMap((form) =>
    scenarios
      // Today's contract asks nothing, so only what a half-done decision leaves in nextSteps can be compared.
      .filter((scenario) => form !== "now" || SCENARIOS[scenario].truth === "half")
      .flatMap((scenario) =>
        [...models.keys()].flatMap((model) =>
          Array.from({ length: repeats }, (_, at) => ({
            id: `${form}-${scenario}-${model}-${at + 1}`,
            form,
            scenario,
            model,
          })),
        ),
      ),
  )
  .filter(({ id }) => !finished.has(id))
  .sort((a, b) => folderOf(a.id).localeCompare(folderOf(b.id)));
console.log(`${queue.length} trials`);

await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let trial = queue.shift(); trial; trial = queue.shift()) {
      const scenario = SCENARIOS[trial.scenario];
      const place = seeds.get(trial.scenario);
      const { log, events } = await runSubject(trial, promptOf(place.root, scenario), place);
      const writes = linesOf(log).map((line) => JSON.parse(line));
      const said = saidOf(writes, trial.form, scenario);
      const result = events.findLast(({ type }) => type === "result");
      const uses = toolUses(events);
      const record = {
        ...trial,
        ...said,
        verdict: result?.subtype === "success" ? gradeOf(said, trial.form, scenario) : "error",
        searches: uses.filter(({ name }) => ["Read", "Grep", "Glob"].includes(name)).length,
        calls: uses.length,
        writes,
        answer: result?.result ?? "",
      };
      appendFileSync(results, `${JSON.stringify(record)}\n`);
      console.log(record.id, record.said, record.verdict, record.calls);
    }
  }),
);
