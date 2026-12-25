// node docs/experiments/w2-saved-views/run-cost.mjs [sessions ...]   (needs pnpm build; Node 26 for VM steps)
// The work of the list read a view opens with, next to the reads the page makes today, on synthetic databases.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { generateScaleDatabase, TIERS } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import * as model from "./model.mjs";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const { withProcessReadProbe } = await import(
  pathToFileURL(join(repositoryRoot, "packages/storage/dist/query/read-probe.js")).href
);
const sizes = process.argv.slice(2).map(Number);
for (const size of sizes.length ? sizes : [1_000, 20_000]) {
  const tier = `saved-views-${size}`;
  const share = size / TIERS.S.sessions;
  const scaled = Object.fromEntries(
    ["sessions", "largestSessions", "knowledge", "largestKnowledge", "pages", "outstanding", "cleanupRequests", "agentRequests", "links", "agentReads"].map((key) => [key, Math.round(TIERS.S[key] * share)]),
  );
  TIERS[tier] = { ...TIERS.S, ...scaled };
  const directory = mkdtempSync(join(tmpdir(), "saved-views-cost-"));
  const { store, databasePath, refs } = await generateScaleDatabase({ tier, directory, repositoryRoot });
  try {
    const database = new DatabaseSync(databasePath, { readOnly: true });
    const { newest } = database.prepare("SELECT max(completed_at) AS newest FROM sessions").get();
    const count = database.prepare("SELECT count(*) AS n FROM sessions").get().n;
    database.close();
    const today = newest.slice(0, 10);
    const project = refs.projects[0].id;
    const read = (query) => {
      const { q, from, to, project: projectId, agent } = model.requestOf(query, today);
      return store.listSessionsPage({
        query: q, projectId, agentClient: agent, voided: "exclude", from, to,
        timeZone: "Asia/Taipei", page: 1, pageSize: 20, trackedOnly: true,
      });
    };
    const rolling = { from: "today-6", to: "today" };
    const fixed = { from: model.resolveDay("today-6", today), to: today };
    const cases = {
      "today: any date": {},
      "today: one project": { project },
      "today: 7 fixed days": fixed,
      "view: last 7 days": rolling,
      "today: project + 7 fixed days": { project, ...fixed },
      "view: project + last 7 days": { project, ...rolling },
      "today: project + text + 7 fixed days": { project, q: "graph", ...fixed },
      "view: project + text + last 7 days": { project, q: "graph", ...rolling },
      "view: project + text, any date": { project, q: "graph" },
    };
    console.log(`${count} Sessions, today = ${today}`);
    const measured = {};
    for (const [name, query] of Object.entries(cases)) {
      read(query);
      const { value, totals } = await withProcessReadProbe(() => read(query));
      assert.equal(value.outcome, "sessions");
      const { executions, rows, bytes, vmSteps } = totals;
      measured[name] = { found: value.pageInfo.total, executions, rows, bytes, vmSteps };
    }
    console.table(measured);
    for (const name of ["7 fixed days", "project + 7 fixed days", "project + text + 7 fixed days"])
      assert.deepEqual(measured[`view: ${name.replace("7 fixed days", "last 7 days")}`], measured[`today: ${name}`], name);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
console.log("ok   a view costs exactly what the same dates cost today");
