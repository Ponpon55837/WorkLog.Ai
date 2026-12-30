// The fixture server of the screenshots: seeds one database through the REST API and the store calls the MCP
// tools make, then serves the built web app. Run by shots.mjs with `--import ./fixed-clock.mjs`.
/* global fetch */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import console from "node:console";
import process from "node:process";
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
const missing = { mcpRegistered: "missing", hook: "missing" };
const handler = createApiHandler(store, {
  webDirectory: join(repo, "apps/web/dist"),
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
    codex: { ...missing, canonicalSkill: "missing", legacySkill: "missing" },
    claudeCode: { ...missing, skill: "missing" },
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
  const root = join(dir, `project-${index + 1}`);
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
  const completedAt = at((text.sessions.length - index) * 26);
  globalThis.docsClock.set(completedAt);
  const saved = await call("POST", "/api/work/finalize", {
    projectRoot: index === 3 ? second.root : main.root,
    idempotencyKey: `docs-shots-${index}`,
    title,
    summary,
    completedAt,
    changedFiles: index < 3 ? ["src/app.ts", "src/report.ts"] : ["src/app.ts"],
    verification: { status: index === 1 ? "not_run" : "passed" },
    ...(index === 2 ? { parentSessionId: sessions[1] } : {}),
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
store.requestKnowledgePageUpdate({ projectRoot: main.root, slug: "architecture" });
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

globalThis.docsClock.set(at(2));
const date = NOW.slice(0, 10);
const { request } = await call("POST", "/api/reports/synthesis-requests", { period: "week", date, projectId: main.id });
await call("GET", `/api/reports/synthesis-requests/${request.id}/context`);
await call("POST", "/api/reports/summaries", {
  requestId: request.id,
  title: text.report[0],
  executiveSummary: text.report[1],
  themes: [],
  highlights: [{ title: text.report[2], detail: text.sessions[2][1], sourceSessionIds: [sessions[2]] }],
  verification: [],
  risks: [],
  decisions: [],
  nextSteps: [],
  sourceSessionIds: [sessions[1], sessions[2]],
  generatedByAgent: "claude",
  promptVersion: "docs-shots",
});
globalThis.docsClock.set(NOW);
console.log("READY");
