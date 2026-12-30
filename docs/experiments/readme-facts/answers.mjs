/*
 * Asks 1.7.36 and this checkout the same questions about one synthetic file, and prints both answers. The old build
 * writes the file; each build then answers on its own copy (this one upgrades it first) through what a person or an
 * Agent uses: the REST API behind the Dashboard and the MCP launcher over stdio. It only reports; it gates nothing.
 * `node answers.mjs --old=<built 1.7.36 checkout> --work=<directory>` writes `answers.json` beside this file.
 */
import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

const option = (name) => process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const newRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const oldRoot = resolve(option("old"));
const work = join(resolve(option("work")), "answers");
const BUILDS = [
  { name: "old", root: oldRoot, port: 4821 },
  { name: "new", root: newRoot, port: 4822 },
];
const load = async (path) => import(pathToFileURL(path).href);
const day = (month, date, minute = 0) => new Date(Date.UTC(2026, month - 1, date, 2, minute)).toISOString();
const expectOutcome = (result, outcome) => {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}: ${JSON.stringify(result).slice(0, 400)}`);
  return result;
};

/** The one file both builds are asked about, written by 1.7.36 only. */
async function writeFixture(database) {
  const { WorkIntelligenceStore } = await load(join(oldRoot, "packages", "storage", "dist", "index.js"));
  const store = new WorkIntelligenceStore(database);
  const project = (name) => {
    const root = join(work, name);
    mkdirSync(root, { recursive: true });
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return { id, root };
  };
  const session = (owner, key, input = {}) =>
    expectOutcome(
      store.finalizeSession({
        projectRoot: owner.root,
        idempotencyKey: key,
        title: input.title ?? key,
        summary: input.summary ?? `${key} summary.`,
        completedAt: input.completedAt,
        workSummary: { outcomes: ["Done"], scope: ["src"], decisions: [], verification: [], nextSteps: [], ...input.workSummary },
        changedFiles: input.changedFiles ?? [`src/${key}.ts`],
        verification: input.verification ?? { status: "passed" },
      }),
      "finalized",
    ).session.id;
  const knowledge = (owner, key, input) =>
    expectOutcome(
      store.recordKnowledge({ projectRoot: owner.root, idempotencyKey: key, kind: "pattern", ...input }),
      "knowledge_recorded",
    ).knowledge.id;

  const shop = project("shop");
  const report = session(shop, "report-dates", {
    title: "修正報表日期",
    summary: "報表改用使用者的時區換算日期。",
    completedAt: day(11, 2),
    verification: { status: "passed", summary: "UTC 案例通過", gaps: ["日光節約時間切換日沒有測"] },
  });
  session(shop, "many-files", {
    title: "整理結帳流程",
    completedAt: day(11, 4),
    changedFiles: ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/checkout/coupon.ts"],
  });
  knowledge(shop, "auth-rule", {
    title: "登入檔案只能由 session 模組呼叫",
    body: "auth.ts 只能由 session 模組呼叫。",
    appliesTo: ["**/auth.ts"],
  });

  // One rule rewritten twice; the person then archives the middle version and restores the first one.
  const rules = project("rules");
  const first = knowledge(rules, "rule-1", { title: "重試上限", body: "付款重試上限是 5 次。" });
  const second = knowledge(rules, "rule-2", { title: "重試上限（第二版）", body: "付款重試上限是 4 次。", supersedesId: first });
  const third = knowledge(rules, "rule-3", { title: "重試上限（第三版）", body: "付款重試上限是 3 次。", supersedesId: second });
  const restored = store.updateKnowledge({ projectRoot: rules.root, knowledgeId: first, status: "active" }, "user");

  const pages = project("pages");
  const source = session(pages, "page-source", { completedAt: day(1, 2) });
  let pageId;
  for (let version = 1; version <= 60; version += 1) {
    store.requestKnowledgePageUpdate({ projectRoot: pages.root, slug: "architecture" });
    const context = store.getKnowledgePageContext({ projectRoot: pages.root, slug: "architecture", mode: "full" });
    const saved = expectOutcome(
      store.saveKnowledgePage({
        projectRoot: pages.root,
        slug: "architecture",
        idempotencyKey: `page-${version}`,
        reviewToken: context.reviewToken,
        sections: [{ heading: "架構", content: `第 ${version} 版的說明。`, sourceSessionIds: [source] }],
      }),
      "knowledge_page_saved",
    );
    pageId = saved.page.id;
  }

  // The file that ties two others together was last changed in the project's oldest Session.
  const busy = project("busy");
  session(busy, "relay", { completedAt: day(1, 5), changedFiles: ["src/relay/x.ts", "src/relay/y.ts"] });
  const others = Array.from({ length: 18 }, (_, index) => `src/relay/file-${index}.ts`);
  for (let index = 0; index < 50; index += 1)
    session(busy, `busy-${index}`, { completedAt: day(2, 1, index), changedFiles: others });

  const backlog = project("backlog");
  for (let index = 0; index < 230; index += 1) {
    const from = session(backlog, `candidate-${index}`, { completedAt: day(3, 1, index) });
    const { request } = expectOutcome(store.requestKnowledgeCandidates(backlog.root), "knowledge_candidate_request");
    store.getKnowledgeCandidateContext({ projectRoot: backlog.root });
    const submitted = store.submitKnowledgeCandidates({
      requestId: request.id,
      candidates: [
        {
          sourceSessionId: from,
          kind: "gotcha",
          title: `第 ${index} 條做法`,
          body: `第 ${index} 條做法的內容。`,
          appliesTo: [`src/candidate-${index}.ts`],
          rationale: "synthetic",
        },
      ],
    });
    if (submitted.outcome === "invalid_candidates") throw new Error(JSON.stringify(submitted));
  }
  store.close();
  return { shop, rules, pages, busy, backlog, report, first, second, third, restored: restored.outcome, pageId };
}

async function connect(build) {
  const home = join(work, `home-${build.name}`);
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  const database = join(home, "data.sqlite");
  copyFileSync(join(work, "fixture.sqlite"), database);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    WORK_INTELLIGENCE_CONFIG_DIR: join(home, "config"),
    WORK_INTELLIGENCE_DB: database,
    WORK_INTELLIGENCE_BACKUP_DIR: join(home, "backups"),
    WORK_INTELLIGENCE_PORT: String(build.port),
    NODE_OPTIONS: "--disable-warning=ExperimentalWarning",
  };
  const origin = `http://127.0.0.1:${build.port}`;
  const server = spawn(process.execPath, [join(build.root, "scripts", "start.mjs")], { env, stdio: "ignore" });
  const exited = new Promise((done) => server.once("exit", done));
  while (!(await globalThis.fetch(`${origin}/api/health`).then((r) => r.ok, () => false))) await sleep(50);
  const requireMcp = createRequire(join(newRoot, "apps", "mcp", "package.json"));
  const sdk = (name) => load(requireMcp.resolve(`@modelcontextprotocol/sdk/client/${name}.js`));
  const client = new (await sdk("index")).Client({ name: "readme-facts", version: "1.0.0" });
  await client.connect(
    new (await sdk("stdio")).StdioClientTransport({
      command: process.execPath,
      args: [join(build.root, "apps", "mcp", "dist", "launcher.js")],
      env,
      stderr: "ignore",
    }),
  );
  await sleep(4_000); // past the upgrade's index build, which this small file ends in well under a second
  const rest = async (path, init) => {
    const response = await globalThis.fetch(`${origin}${path}`, {
      ...init,
      headers: { origin, ...(init?.body ? { "content-type": "application/json" } : {}) },
    });
    const text = await response.text();
    return text ? JSON.parse(text) : { status: response.status };
  };
  const tool = async (name, operation, parameters) => {
    const result = await client.callTool({ name, arguments: { operation, arguments: parameters } });
    return JSON.parse(result.content.map((part) => part.text ?? "").join(""));
  };
  return {
    rest,
    read: (operation, parameters) => tool("work_read", operation, parameters),
    write: (group, operation, parameters) => tool(`work_write_${group}`, operation, parameters),
    close: async () => {
      await client.close();
      server.kill("SIGTERM");
      await exited;
    },
  };
}

const titles = (list) => (list ?? []).map((item) => item.title);

/** Each question: what is asked, and the part of the answer that a person or an Agent acts on. */
const QUESTIONS = {
  "接手的 Agent 搜尋「日光節約」": async ({ read }, f) => {
    const answer = await read("work_search", { q: "日光節約", projectRoot: f.shop.root });
    return { outcome: answer.outcome, found: titles(answer.hits ?? answer.results), matchedIn: answer.hits?.[0]?.matchedIn };
  },
  "改 src/oauth.ts 之前查適用的 Knowledge": async ({ read }, f) => {
    const answer = await read("work_get_file_history", { projectRoot: f.shop.root, paths: ["src/oauth.ts"] });
    return { knowledge: titles(answer.files?.[0]?.knowledge ?? answer.knowledge) };
  },
  "報告的來源證據用檔名「coupon」篩選": async ({ rest }, f) => {
    const query = `period=month&date=2026-11-15&timeZone=UTC&projectId=${f.shop.id}&evidenceQuery=coupon`;
    const answer = await rest(`/api/reports?${query}&evidencePageSize=20`);
    // 1.8.0 serves the evidence as a list of its own, as its Dashboard asks for it.
    const listed = async () => (await rest(`/api/reports/lists/evidence?${query}`)).items.flatMap((source) => source.evidence);
    const evidence = answer.evidence?.items ?? answer.evidence ?? (await listed());
    return { count: evidence?.length, found: evidence?.map((item) => item.reference ?? item.label) };
  },
  "使用者把第一版規則還原之後，Agent 查「重試上限」": async ({ read }, f) => {
    const answer = await read("work_search_knowledge", { projectRoot: f.rules.root, q: "重試上限" });
    return { active: (answer.items ?? answer.knowledge ?? []).map((item) => `${item.title}：${item.body ?? item.excerpt}`) };
  },
  "知識頁改了 60 版，一路讀到清單結束": async ({ rest }, f) => {
    const numbers = [];
    for (let cursor = ""; cursor !== undefined;) {
      const answer = await rest(`/api/knowledge-pages/${f.pageId}/versions${cursor && `?view=summary&cursor=${encodeURIComponent(cursor)}`}`);
      numbers.push(...(answer.versions?.items ?? answer.versions).map((item) => item.version));
      cursor = (answer.versions?.completeness ?? answer.completeness)?.nextCursor;
    }
    return { listed: numbers.length, oldest: numbers.at(-1) };
  },
  "x.ts 和 y.ts 有沒有關聯": async ({ read }, f) => {
    const file = (path) => `file:${f.busy.id}:${path}`;
    const answer = await read("work_get_graph_path", { projectId: f.busy.id, from: file("src/relay/x.ts"), to: file("src/relay/y.ts") });
    return { found: answer.found, hops: answer.edges?.length, completeness: answer.completeness, error: answer.error };
  },
  "有 230 筆待確認候選，一路讀到清單結束": async ({ rest }) => {
    let listed = 0;
    let total;
    for (let cursor = ""; cursor !== undefined;) {
      const answer = await rest(`/api/knowledge/candidates${cursor && `?cursor=${encodeURIComponent(cursor)}`}`);
      listed += answer.items.length;
      total ??= answer.total;
      cursor = answer.completeness?.nextCursor;
    }
    return { listed, total };
  },
  "作廢的證據再附加一次": async ({ write }, f) => {
    const evidence = { sessionId: f.report, kind: "test", reference: "reports.test.ts", summary: "12 項通過" };
    const first = await write("idempotent", "work_attach_evidence", evidence);
    const id = first.evidence?.id ?? first.evidenceId;
    const voided = await write("overwrite", "work_void_evidence", { evidenceId: id, reason: "結果貼錯" });
    const again = await write("idempotent", "work_attach_evidence", evidence);
    return { first: first.outcome ?? first, voided: voided.outcome ?? voided, again: again.outcome, duplicate: again.duplicate, voidedAt: Boolean(again.evidence?.voidedAt ?? again.evidence?.voided) };
  },
};

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const fixture = await writeFixture(join(work, "fixture.sqlite"));
writeFileSync(join(work, "fixture.json"), JSON.stringify(fixture, null, 2));
const answers = Object.fromEntries(Object.keys(QUESTIONS).map((question) => [question, {}]));
for (const build of BUILDS) {
  const asked = await connect(build);
  try {
    for (const [question, ask] of Object.entries(QUESTIONS))
      answers[question][build.name] = await ask(asked, fixture).catch((error) => ({ threw: String(error) }));
  } finally {
    await asked.close();
  }
}
// The commit of the product: the ones that only change this folder are left out.
const git = (root) => spawnSync("git", ["log", "-1", "--format=%H", "--", ".", ":!docs/experiments/readme-facts"], {
    cwd: root,
    encoding: "utf8",
  }).stdout.trim();
const report = { builds: { old: git(oldRoot), new: git(newRoot) }, node: process.version, answers };
writeFileSync(fileURLToPath(new URL("answers.json", import.meta.url)), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
