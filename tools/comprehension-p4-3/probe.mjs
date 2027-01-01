// What each question's calls are answered, on a copy of its database: `probe.mjs <trees> <worlds> [questions] [version new|old]`.
import console from "node:console";
import process from "node:process";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { COUPON } from "../comprehension-7/worlds.mjs";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { connect } from "../comprehension-rw/client.mjs";
import { storageOf } from "../comprehension-rw/store.mjs";
import { TASKS } from "./tasks.mjs";
import { treeOf } from "./trees.mjs";
import { HALF, MEANWHILE, MY_LINE, PAGE_TITLE } from "./worlds.mjs";

const [trees, worlds] = process.argv.slice(2, 4).map((path) => resolve(path));
const SHOWN = 6_000;
const IDEMPOTENT = "work_write_idempotent";
const ADDITIVE = "work_write_additive";
const OVERWRITE = "work_write_overwrite";
const SUMMARY = "work_update_session_work_summary";

/** The arguments a request holds, as the subject is told to send them. */
const given = (name, world) => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(TASKS[name].first(world))[1]);
const sends =
  (dispatcher, operation) =>
  async ({ call, name, world }) => {
    await call(dispatcher, operation, given(name, world));
    if (world.own) await call("work_read", "work_get_session", { sessionId: world.own });
  };
const finalize = sends(IDEMPOTENT, "work_finalize_session");
const summary = sends(OVERWRITE, SUMMARY);

async function fillsTheLast({ call, world, root }) {
  await call(IDEMPOTENT, "work_get_metadata_backfill_context", { requestId: world.asked });
  await call(OVERWRITE, "work_apply_metadata_backfill", {
    requestId: world.asked,
    updates: [{ sessionId: world.last, verification: { status: "passed", summary: "npm test 通過" } }],
  });
  await call(ADDITIVE, "work_request_metadata_backfill", { projectRoot: root });
}

const PROBES = {
  n1: summary,
  n1b: summary,
  n2: finalize,
  async n3(context) {
    await summary(context);
    await context.read("work_list_outstanding_items", { projectRoot: context.root });
  },
  n4: ({ call, world }) => call(OVERWRITE, "work_void_session", { sessionId: world.own, reason: "誤記" }),
  n5: summary,
  n6: finalize,
  n7: sends(ADDITIVE, "work_request_knowledge_page_update"),
  async n8({ call, world }) {
    await call(IDEMPOTENT, "work_get_report_context", { requestId: world.asked });
    await call(IDEMPOTENT, "work_save_report_summary", {
      requestId: world.asked,
      title: "今天",
      executiveSummary: "完成折價券提示。",
      highlights: [],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [world.own],
      generatedByAgent: "claude",
      promptVersion: "report-synthesis-v2",
    });
  },
  n9: summary,
  n10: summary,
  n11a: sends(IDEMPOTENT, "work_record_knowledge"),
  n11b: sends("work_read", "work_get_context"),
  n12a: finalize,
  n12b: finalize,
  n12m: ({ read, world }) => read("work_get_context", { projectRoot: world.folder }),
  async n13({ read, root }) {
    await read("work_get_context", { projectRoot: root });
    const asked = { projectRoot: root, origin: "user_requested" };
    const { completeness } = await read("work_list_decisions", asked);
    await read("work_list_decisions", { ...asked, cursor: completeness?.nextCursor });
  },
  n14: finalize,
  n15: fillsTheLast,
  n15b: fillsTheLast,
  async n16({ call, world, read, root }) {
    const places = [{ place: HALF.done }, { place: HALF.undone, nextStep: 0 }];
    await call(IDEMPOTENT, "work_finalize_session", {
      ...world.request,
      workSummary: {
        ...world.request.workSummary,
        decisions: [{ text: HALF.decision, origin: "user_requested", places }],
        nextSteps: [`${HALF.undone}標示含稅`],
      },
    });
    await read("work_list_decisions", { projectRoot: root });
  },
  async n17({ call, read, root, world, meanwhile }) {
    const page = { projectRoot: root, slug: PAGE_TITLE.slug };
    const { reviewToken } = await read("work_get_knowledge_page_context", page);
    meanwhile((store) => MEANWHILE.n17.happens(store, world));
    const content = `${COUPON.content}${MY_LINE}`;
    await call(IDEMPOTENT, "work_save_knowledge_page", {
      ...page,
      idempotencyKey: "mine",
      upsertSections: [{ heading: COUPON.heading, content, sourceSessionIds: [world.source] }],
      reviewToken,
    });
  },
};

async function probe(name) {
  const tree = treeOf(trees, `new-${name}`, process.argv[5]);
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
  await PROBES[name]({ call, read, name, world, root: world.request.projectRoot, meanwhile });
  await client.close();
  return said.join("\n");
}

const names = process.argv[4]?.split(",") ?? Object.keys(PROBES);
console.log((await Promise.all(names.map(probe))).join("\n"));
