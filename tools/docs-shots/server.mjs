// The fixture server of the screenshots: seeds one database through the REST API and the store calls the MCP
// tools make, then serves the built web app. Run by shots.mjs with `--import ./fixed-clock.mjs`.
/* global fetch */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import console from "node:console";
import process from "node:process";
import { WORK_REPORT_PROMPT_VERSION } from "../../packages/core/dist/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { storeOptions } from "../../apps/server/dist/config.js";
import { createApiHandler } from "../../apps/server/dist/server.js";
import { CONTENT } from "./content.mjs";

const { DOCS_SHOTS_NOW: NOW, DOCS_SHOTS_LOCALE: locale, DOCS_SHOTS_DIR: dir, DOCS_SHOTS_PORT: port } = process.env;
const text = CONTENT[locale];
const repo = resolve(import.meta.dirname, "../..");
const at = (hoursAgo) => new Date(Date.parse(NOW) - hoursAgo * 3_600_000).toISOString();

const databasePath = join(dir, "demo.sqlite");
const store = new WorkIntelligenceStore(databasePath, storeOptions);
store.startProjectionSweep();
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
    backupDirectory: join(dir, "backups"),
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

const roots = [];
for (const [index, name] of text.projects.entries()) {
  globalThis.docsClock.set(at(24 * 30));
  const root = join(dir, ["bay-books", "bike-rental"][index]);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/app.ts"), "export {};\n");
  // A commit of fixed author and time, so the recorded Git state is the same every run.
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
  roots.push({ id, root });
}
const [main, second] = roots;

const sessions = [];
for (const [index, [title, summary, decision]] of text.sessions.entries()) {
  const completedAt = at((text.sessions.length - index) * 20);
  globalThis.docsClock.set(completedAt);
  const saved = await call("POST", "/api/work/finalize", {
    projectRoot: index === 3 ? second.root : main.root,
    idempotencyKey: `docs-shots-${index}`,
    title,
    summary,
    completedAt,
    changedFiles: [0, 1, 2, 5].includes(index) ? ["src/app.ts", "src/report.ts"] : ["src/app.ts"],
    verification: { status: index === 1 ? "not_run" : "passed" },
    ...(index === 5 ? { parentSessionId: sessions[1] } : {}),
    workSummary: {
      outcomes: [summary],
      scope: [],
      decisions: [{ text: decision, origin: "agent_autonomous" }],
      verification: [],
      nextSteps: index === 2 ? [text.nextSteps[0]] : index === 1 ? [text.nextSteps[1]] : [],
    },
  });
  sessions.push(saved.session.id);
}

globalThis.docsClock.set(at(20));
for (const [index, [title, body]] of text.knowledge.entries()) {
  store.recordKnowledge({
    projectRoot: main.root,
    idempotencyKey: `docs-shots-k-${index}`,
    kind: index ? "decision" : "gotcha",
    title,
    body,
    sessionId: sessions[1],
  });
}
// Named here: the built-in name of a default page is Chinese in both languages.
const [pageTitle, question] = text.pageName;
store.requestKnowledgePageUpdate({ projectRoot: main.root, slug: "architecture", title: pageTitle, question });
globalThis.docsClock.set(at(19));
const page = store.getKnowledgePageContext({ projectRoot: main.root, slug: "architecture" });
store.saveKnowledgePage({
  projectRoot: main.root,
  slug: "architecture",
  sections: [{ heading: text.page[0], content: text.page[1], sourceSessionIds: [sessions[2]] }],
  idempotencyKey: "docs-shots-page",
  reviewToken: page.reviewToken,
});
store.requestKnowledgeCandidates(main.root);
const context = store.getKnowledgeCandidateContext({ projectRoot: main.root });
store.submitKnowledgeCandidates({
  requestId: context.request.id,
  candidates: [
    {
      sourceSessionId: sessions[2],
      kind: "gotcha",
      title: text.candidate[0],
      body: text.candidate[1],
      rationale: text.candidate[2],
    },
  ],
});

globalThis.docsClock.set(at(6));
store.backupIfDue(new Date());

globalThis.docsClock.set(at(2));
const date = NOW.slice(0, 10);
const { request } = await call("POST", "/api/reports/synthesis-requests", { period: "week", date });
await call("GET", `/api/reports/synthesis-requests/${request.id}/context`);
// One block for each piece of work, which is what makes the page read the summary work by work.
const highlights = text.report.works.map(([title, detail, indexes]) => ({
  title,
  detail,
  sourceSessionIds: indexes.map((index) => sessions[index]),
}));
const saved = await call("POST", "/api/reports/summaries", {
  requestId: request.id,
  title: text.report.title,
  executiveSummary: text.report.summary,
  themes: [],
  highlights,
  verification: [],
  risks: [],
  decisions: [{ title: text.sessions[2][2], detail: text.report.decision, sourceSessionIds: [sessions[2]] }],
  nextSteps: [],
  sourceSessionIds: highlights.flatMap((block) => block.sourceSessionIds),
  generatedByAgent: "claude",
  promptVersion: WORK_REPORT_PROMPT_VERSION,
});
if (!saved.summary) throw new Error(`The report was not saved: ${JSON.stringify(saved)}`);
globalThis.docsClock.set(NOW);
console.log("READY");
