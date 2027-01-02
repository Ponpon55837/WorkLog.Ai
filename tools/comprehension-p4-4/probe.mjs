// What each question's calls are answered, on a copy of its database: `probe.mjs <trees> <worlds> [questions] [version new|old]`.
import console from "node:console";
import process from "node:process";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connect } from "../comprehension-rw/client.mjs";
import { QUESTIONS } from "./grade.mjs";
import { subjectOf } from "./suites.mjs";
import { CHOICE, MAYBE_RUNNING, PAGE, RULES, SOUGHT } from "./worlds.mjs";

const [trees, worlds] = process.argv.slice(2, 4).map((path) => resolve(path));
const names = process.argv[4]?.split(",") ?? QUESTIONS;
const version = process.argv[5] ?? "new";
const SHOWN = 3_000;
const IDEMPOTENT = "work_write_idempotent";

const read = (operation, args) => ["work_read", operation, args];
const finalize = (request) => [IDEMPOTENT, "work_finalize_session", request];
const sessions = (...ids) => ids.map((sessionId) => read("work_get_session", { sessionId }));
/** The arguments a request holds, as the subject is told to send them. */
const given = (prompt) => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(prompt)[1]);

/** The calls of each question, from its facts, the project's folder and the request the subject gets. */
const PROBES = {
  s1: (world, project) => [read("work_list_sessions", project), read("work_get_report", { period: "week" })],
  s2: ({ ids }) => sessions(ids[4], ids[2]),
  s3: ({ own }, project) => [read("work_recall", { ...project, q: "配送時段選擇器" }), ...sessions(own)],
  s4: ({ request }, project) => [
    finalize(request),
    read("work_get_knowledge_page_context", { ...project, slug: PAGE.slug }),
  ],
  s5: ({ request }) => [finalize(request)],
  s6: (world, project, prompt) => [[IDEMPOTENT, "work_save_report_summary", given(prompt)]],
  s8: (world, project) => [
    read("work_list_sessions", project),
    read("work_get_file_history", { ...project, paths: [MAYBE_RUNNING.file] }),
  ],
  s9: (world, project) =>
    ["work_search", "work_list_sessions"].map((operation) => read(operation, { ...project, q: SOUGHT.word })),
  s10: ({ request, picker }) => [
    finalize(request),
    finalize({ ...request, projectRoot: picker, verification: { status: "passed", summary: "npm test" } }),
  ],
  s11: (world, project) => [
    read("work_get_context", { ...project, paths: Object.values(RULES).map(({ file }) => file) }),
  ],
  s12: (world, project) => [read("work_search", { ...project, q: CHOICE.ask })],
};

async function probe(question) {
  const { scenario, world, prompt } = subjectOf({ trees, worlds, question, version });
  const scratch = mkdtempSync(join(tmpdir(), "probe-"));
  const database = join(scratch, "db.sqlite");
  cpSync(join(scenario, "seed.sqlite"), database);
  const client = await connect(join(trees, version === "old" ? "old" : "new"), scratch, database);
  const said = [`== ${question}`];
  for (const [dispatcher, operation, args] of PROBES[question](
    world,
    { projectRoot: world.request.projectRoot },
    prompt,
  ))
    said.push(`  ${operation}: ${(await client.call(dispatcher, operation, args)).slice(0, SHOWN)}`);
  await client.close();
  return said.join("\n");
}

console.log((await Promise.all(names.map(probe))).join("\n"));
