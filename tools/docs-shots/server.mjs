// The fixture server of the screenshots: seeds one database through the REST API and the store calls the MCP
// tools make, then serves the built web app. Run by shots.mjs with `--import ./fixed-clock.mjs`.
/* global fetch */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import console from "node:console";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { WORK_REPORT_PROMPT_VERSION } from "../../packages/core/dist/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { PROJECTIONS } from "../../packages/storage/dist/projector/projections.js";
import { hasCaughtUp } from "../../packages/storage/dist/projector/read-gate.js";
import { storeOptions } from "../../apps/server/dist/config.js";
import { createApiHandler } from "../../apps/server/dist/server.js";
import { contentFor } from "./content.mjs";

const { DOCS_SHOTS_NOW: NOW, DOCS_SHOTS_LOCALE: locale, DOCS_SHOTS_DIR: dir, DOCS_SHOTS_PORT: port } = process.env;
const text = contentFor(locale);
const repo = resolve(import.meta.dirname, "../..");
const at = (hoursAgo) => new Date(Date.parse(NOW) - hoursAgo * 3_600_000).toISOString();

/** The moment `hour` o'clock was in Taipei, `daysAgo` days before the day of the screenshots. */
const on = (daysAgo, hour) =>
  new Date(Date.parse(`${NOW.slice(0, 10)}T00:00:00+08:00`) - (daysAgo * 24 - hour) * 3_600_000).toISOString();

const databasePath = process.env.WORK_INTELLIGENCE_DB;
const backupDirectory = process.env.WORK_INTELLIGENCE_BACKUP_DIR;
const store = new WorkIntelligenceStore(databasePath, storeOptions);
// An Agent the desktop App set up and has seen, so no page asks for a command.
const connected = { mcpRegistered: "registered", mcpSource: "app", hook: "installed", hookSource: "app" };
const handler = createApiHandler(store, {
  webDirectory: join(repo, "apps/web/dist"),
  desktop: {
    facts: { activePort: Number(port), loginItem: { supported: true, desired: true, system: "enabled" } },
    onOpenAgentSetup: () => {},
  },
  mcpRuntimeStatus: () => ({
    restartRequired: false,
    monitoringAvailable: true,
    activeProcesses: 2,
    outdatedProcesses: 0,
    updateAvailableProcesses: 0,
  }),
  userServiceStatus: () => ({
    supported: false,
    state: "unsupported",
    manager: null,
    enabled: false,
    running: false,
    configPath: null,
    databasePath,
    backupDirectory,
    logPath: null,
  }),
  agentConnections: () => ({
    codex: { ...connected, canonicalSkill: "current", legacySkill: "current", observation: "current" },
    claudeCode: { ...connected, skill: "current", observation: "current" },
  }),
});
const server = createServer(handler);
await new Promise((done) => server.listen(Number(port), "127.0.0.1", done));

async function call(method, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(result)}`);
  return result;
}

/** A project folder of the fictional home, with one commit of fixed author and time. */
async function addProject({ folder, name }) {
  globalThis.docsClock.set(at(24 * 30));
  const root = join(dir, "projects", folder);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/app.ts"), "export {};\n");
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: at(24 * 30),
    GIT_COMMITTER_DATE: at(24 * 30),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...argv) =>
    execFileSync("git", ["-C", root, "-c", "user.name=Demo", "-c", "user.email=demo@example.invalid", ...argv], {
      env,
    });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "demo");
  const { id } = await call("POST", "/api/projects", { name, rootPath: root });
  await call("PATCH", `/api/projects/${id}`, { status: "tracked" });
  return { id, root };
}

const roots = [];
for (const project of text.projects) roots.push(await addProject(project));
const [main] = roots;

const sessions = new Map();
for (const work of text.works) {
  const completedAt = on(work.daysAgo, work.hour);
  globalThis.docsClock.set(completedAt);
  const saved = await call("POST", "/api/work/finalize", {
    projectRoot: roots[work.project].root,
    idempotencyKey: `docs-shots-${work.key}`,
    title: work.title,
    summary: work.summary,
    completedAt,
    changedFiles: work.files,
    verification: { status: work.verification },
    ...(work.after ? { parentSessionId: sessions.get(work.after) } : {}),
    workSummary: {
      outcomes: [work.summary],
      scope: [],
      decisions: work.decision ? [{ text: work.decision, origin: "agent_autonomous" }] : [],
      verification: [],
      nextSteps: work.open,
    },
  });
  sessions.set(work.key, saved.session.id);
}

globalThis.docsClock.set(on(1, 21));
for (const [index, { project, key, kind, title, body }] of text.knowledge.entries()) {
  store.recordKnowledge(
    {
      projectRoot: roots[project].root,
      idempotencyKey: `docs-shots-k-${index}`,
      kind,
      title,
      body,
      sessionId: sessions.get(key),
    },
    "agent",
  );
}

// Every page is named here: the built-in names of the default pages are Chinese in both languages.
for (const { slug, key, title, question, heading, content } of text.pages) {
  const target = { projectRoot: main.root, slug };
  store.requestKnowledgePageUpdate({ ...target, title, question });
  const { reviewToken } = store.getKnowledgePageContext(target);
  store.saveKnowledgePage({
    ...target,
    sections: [{ heading, content, sourceSessionIds: [sessions.get(key)] }],
    idempotencyKey: `docs-shots-page-${slug}`,
    reviewToken,
  });
}

store.requestKnowledgeCandidates(main.root);
const context = store.getKnowledgeCandidateContext({ projectRoot: main.root });
store.submitKnowledgeCandidates({
  requestId: context.request.id,
  candidates: text.candidates.map(({ key, ...candidate }) => ({
    sourceSessionId: sessions.get(key),
    kind: "gotcha",
    ...candidate,
  })),
});

// Indexed only now, in one go: a sweep running between the writes lays the file out differently every run, and the
// backup sizes are on screen.
store.startProjectionSweep();
const reader = new DatabaseSync(databasePath, { readOnly: true });
while (!PROJECTIONS.every((projection) => hasCaughtUp(reader, projection))) await delay(50);
reader.close();

for (const daysAgo of [2, 1, 0]) {
  globalThis.docsClock.set(on(daysAgo, 4));
  store.backupIfDue(new Date());
}

globalThis.docsClock.set(at(2));
const date = NOW.slice(0, 10);
const { request } = await call("POST", "/api/reports/synthesis-requests", { period: "week", date });
await call("GET", `/api/reports/synthesis-requests/${request.id}/context`);
// One block for each piece of work, which is what makes the page read the summary work by work.
const highlights = text.report.works.map(({ title, detail, keys }) => ({
  title,
  detail,
  sourceSessionIds: keys.map((key) => sessions.get(key)),
}));
const login = text.works.find((work) => work.key === "login");
const saved = await call("POST", "/api/reports/summaries", {
  requestId: request.id,
  title: text.report.title,
  executiveSummary: text.report.summary,
  themes: [],
  highlights,
  verification: [],
  risks: [],
  decisions: [{ title: login.decision, detail: text.report.decision, sourceSessionIds: [sessions.get(login.key)] }],
  nextSteps: [],
  sourceSessionIds: highlights.flatMap((block) => block.sourceSessionIds),
  generatedByAgent: "claude",
  promptVersion: WORK_REPORT_PROMPT_VERSION,
});
if (!saved.summary) throw new Error(`The report was not saved: ${JSON.stringify(saved)}`);
globalThis.docsClock.set(NOW);
console.log("READY");
