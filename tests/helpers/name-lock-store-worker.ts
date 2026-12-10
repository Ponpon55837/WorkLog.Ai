import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

// #659 M-r2 test helper: one store opened in a process of its own (so: created when nothing is at the name), optionally one
// project added, closed. Its answer on the last line of stdout, as JSON.
const [databasePath, project] = process.argv.slice(2) as [string, string | undefined];
const started = performance.now();
try {
  const store = new WorkIntelligenceStore(databasePath);
  try {
    if (project) store.addProject(project, `/synthetic/${project}`);
  } finally {
    store.close();
  }
  process.stdout.write(`${JSON.stringify({ ok: true, ms: Math.round(performance.now() - started) })}\n`);
} catch (error) {
  process.stdout.write(
    `${JSON.stringify({ code: (error as { code?: unknown }).code ?? String(error), ms: Math.round(performance.now() - started) })}\n`,
  );
}
