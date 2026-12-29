// What each question's calls are answered, on a copy of its database: `probe.mjs <trees> <worlds> [questions]`.
import console from "node:console";
import process from "node:process";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { COUPON, PAGE } from "../comprehension-7/worlds.mjs";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { connect } from "../comprehension-rw/client.mjs";
import { storageOf } from "../comprehension-rw/store.mjs";
import { treeOf } from "./trees.mjs";
import { CANDIDATE, NEVER_FOUND, WIDE_RULE, askForUpdate, editAndPutBack } from "./worlds.mjs";

const [trees, worlds] = process.argv.slice(2, 4).map((path) => resolve(path));
const SHOWN = 6_000;
const IDEMPOTENT = "work_write_idempotent";

const finalize = ({ call, world }) => call(IDEMPOTENT, "work_finalize_session", world.request);
const start = ({ read, root }) => read("work_get_context", { projectRoot: root });
const startInWorktree = ({ read, world }) => read("work_get_context", { projectRoot: world.picker });

const PROBES = {
  async q1a(context) {
    const { call, world } = context;
    await start(context);
    await finalize(context);
    await call(IDEMPOTENT, "work_finalize_session", { ...world.request, idempotencyKey: `record:${world.other}` });
  },
  q1b: finalize,
  q2: finalize,
  q3: finalize,
  q4: finalize,
  async q5({ call, read, root }) {
    await call(IDEMPOTENT, "work_get_agent_review_context", { projectRoot: root });
    await read("work_search_knowledge", { projectRoot: root, q: "折價券" });
    await read("work_search_knowledge", { projectRoot: root, q: CANDIDATE.title });
  },
  async q6({ call, read, root }) {
    const page = { projectRoot: root, slug: PAGE };
    for (let left = true; left;) {
      const { reviewToken, sessions, notListed } = await read("work_get_knowledge_page_context", page);
      const throughSessionId = sessions.at(-1).id;
      await call(IDEMPOTENT, "work_mark_knowledge_page_checked", { ...page, reviewToken, throughSessionId });
      left = notListed?.waiting > 0;
    }
  },
  q7: ({ call, root }) =>
    call(IDEMPOTENT, "work_record_knowledge", {
      projectRoot: root,
      idempotencyKey: "indent",
      kind: "pattern",
      body: WIDE_RULE.title,
      ...WIDE_RULE,
    }),
  async q9({ call, root, world, meanwhile }) {
    const { request, items } = await call(IDEMPOTENT, "work_get_agent_review_context", { projectRoot: root });
    meanwhile((store) => editAndPutBack(store, root, world.rule));
    const verdicts = items.map(({ kind, itemKind = kind, id, itemId = id, seen }) => ({
      itemKind,
      itemId,
      seen,
      verdict: "archive",
      reason: "門檻已改為 800 元。",
    }));
    await call("work_write_overwrite", "work_submit_agent_review_verdicts", {
      requestId: request.id,
      idempotencyKey: "v",
      verdicts,
    });
    await call(IDEMPOTENT, "work_get_agent_review_context", { projectRoot: root });
  },
  async q11({ call, read, root }) {
    const page = { projectRoot: root, slug: PAGE };
    for (let left = true; left;) {
      const { reviewToken } = await read("work_get_knowledge_page_context", page);
      const marked = await call(IDEMPOTENT, "work_mark_knowledge_page_checked", { ...page, reviewToken });
      left = marked.page?.updateRequestsWaiting > 0;
    }
  },
  async q8(context) {
    await start(context);
    await context.call(IDEMPOTENT, "work_get_agent_review_context", { projectRoot: context.root });
  },
  async q10({ call, read, root, world, meanwhile }) {
    const page = { projectRoot: root, slug: PAGE };
    const save = (reviewToken, idempotencyKey) =>
      call(IDEMPOTENT, "work_save_knowledge_page", {
        ...page,
        idempotencyKey,
        sections: [{ ...COUPON, content: "每筆訂單可用兩張折價券。", sourceSessionIds: [world.changed] }],
        reviewToken,
      });
    const { reviewToken } = await read("work_get_knowledge_page_context", page);
    meanwhile((store) => askForUpdate(store, root));
    await save(reviewToken, "first");
    const again = await read("work_get_knowledge_page_context", page);
    await call(IDEMPOTENT, "work_mark_knowledge_page_checked", { ...page, reviewToken: again.reviewToken });
  },
  async q12(context) {
    await start(context);
    const knowledgeId = context.world.convention;
    await context.read("work_get_knowledge_history", { knowledgeId, view: "current" });
    await context.read("work_get_knowledge_history", { knowledgeId });
  },
  q13: startInWorktree,
  q14: start,
  q15: startInWorktree,
  q16: startInWorktree,
  async q17(context) {
    const { read, root, world } = context;
    await read("work_list_sessions", { projectRoot: root, q: NEVER_FOUND });
    await read("work_list_sessions", { projectRoot: root, q: "生日" });
    await read("work_recall", { projectRoot: root, q: NEVER_FOUND });
    await read("work_search_knowledge", { projectRoot: root, q: NEVER_FOUND });
    await start(context);
    await read("work_get_session", { sessionId: world.long, view: "handoff" });
  },
};

async function probe(name) {
  const tree = treeOf(trees, name);
  const dir = join(worlds, scenarioFolder(name));
  const world = JSON.parse(readFileSync(join(dir, "world.json"), "utf8"));
  const scratch = mkdtempSync(join(tmpdir(), "probe-"));
  const database = join(scratch, "db.sqlite");
  cpSync(join(dir, "seed.sqlite"), database);
  const { withStore } = await storageOf(tree);
  const client = await connect(tree, scratch, database);
  const said = [`== ${name}`];
  const call = async (dispatcher, operation, args) => {
    const text = await client.call(dispatcher, operation, args);
    said.push(`  ${operation} (${text.length} characters): ${text.slice(0, SHOWN)}`);
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  };
  const read = (operation, args) => call("work_read", operation, args);
  const meanwhile = (action) => withStore(database, action);
  await PROBES[name]({ call, read, world, root: world.request.projectRoot, meanwhile });
  await client.close();
  return said.join("\n");
}

const names = process.argv[4]?.split(",") ?? Object.keys(PROBES);
console.log((await Promise.all(names.map(probe))).join("\n"));
