// What each question's calls are answered, on a copy of its database: `probe.mjs <tree> <worlds> [questions]`.
import console from "node:console";
import process from "node:process";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { connect } from "../comprehension-rw/client.mjs";
import { RULE_ARGUMENTS, UPDATE_ARGUMENTS } from "./tasks.mjs";
import { ADDED, COUPON, FAR, PAGE } from "./worlds.mjs";

const [tree, worlds] = process.argv.slice(2, 4).map((path) => resolve(path));
/** The server's own sweep must have had its turn: a held index has to stay held. */
const SWEEP_MS = 4_000;
const SHOWN = 20_000;

const [IDEMPOTENT, OVERWRITE] = ["work_write_idempotent", "work_write_overwrite"];
const link = ({ child, parent }) => ({ sessionId: child, relatedSessionId: parent });

const PROBES = {
  async q1({ call, world }) {
    await call(OVERWRITE, "work_void_session", { sessionId: world.child, voided: false });
    await call(OVERWRITE, "work_link_sessions", link(world));
  },
  async q2({ call, world }) {
    await call(OVERWRITE, "work_link_sessions", { sessionId: world.parent, relatedSessionId: world.child });
  },
  q3: ({ call, world }) => call(IDEMPOTENT, "work_record_knowledge", RULE_ARGUMENTS(world)),
  q3b: (context) => PROBES.q3(context),
  q4: ({ read, root }) => read("work_get_context", { projectRoot: root }),
  async q5({ read, root }) {
    await read("work_search_knowledge", { projectRoot: root, q: "快取" });
    await read("work_get_context", { projectRoot: root, task: "清除快取" });
  },
  q6: ({ call, root }) =>
    call(IDEMPOTENT, "work_request_agent_review", { projectRoot: root, idempotencyKey: "review" }),
  q7: ({ call, root }) =>
    call(IDEMPOTENT, "work_request_agent_review", { projectRoot: root, idempotencyKey: "review" }),
  async q8({ call, read, root, world }) {
    const page = { projectRoot: root, slug: PAGE };
    const { reviewToken } = await read("work_get_knowledge_page_context", { ...page, headings: [COUPON.heading] });
    const upsertSections = [{ ...COUPON, content: `${COUPON.content}${ADDED}。`, sourceSessionIds: [world.coupon] }];
    await call(IDEMPOTENT, "work_save_knowledge_page", {
      ...page,
      idempotencyKey: "probe",
      upsertSections,
      reviewToken,
    });
  },
  async q9({ call, read, root, world }) {
    const page = { projectRoot: root, slug: PAGE };
    await read("work_get_context", { projectRoot: root });
    const { reviewToken, checkedThroughCandidate } = await read("work_get_knowledge_page_context", {
      ...page,
      reviewOnly: true,
    });
    await call(IDEMPOTENT, "work_mark_knowledge_page_checked", {
      ...page,
      reviewToken,
      throughSessionId: checkedThroughCandidate,
    });
    const upsertSections = [{ ...COUPON, content: `${COUPON.content}${ADDED}。`, sourceSessionIds: [world.coupon] }];
    await call(IDEMPOTENT, "work_save_knowledge_page", { ...page, idempotencyKey: "old", upsertSections, reviewToken });
  },
  async q10({ read, root }) {
    const asked = { projectRoot: root, q: FAR.word };
    const { completeness } = await read("work_list_sessions", asked);
    await read("work_list_sessions", { ...asked, cursor: completeness?.nextCursor });
  },
  q11: ({ read, root }) => read("work_get_context", { projectRoot: root }),
  q12a: ({ call, world }) => call(IDEMPOTENT, "work_finalize_session", world.request),
  q12c: (context) => PROBES.q12a(context),
  q12b: ({ call, world }) => call(OVERWRITE, "work_update_session_metadata", UPDATE_ARGUMENTS(world)),
  q13: ({ read, root, world }) =>
    read("work_get_graph_path", { projectRoot: root, from: world.nodes[0], to: world.nodes[1] }),
};

async function probe(name) {
  const dir = join(worlds, scenarioFolder(name));
  const world = JSON.parse(readFileSync(join(dir, "world.json"), "utf8"));
  const scratch = mkdtempSync(join(tmpdir(), "probe-"));
  cpSync(join(dir, "seed.sqlite"), join(scratch, "db.sqlite"));
  const client = await connect(tree, scratch, join(scratch, "db.sqlite"));
  await sleep(SWEEP_MS);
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
  await PROBES[name]({ call, read, world, root: world.request.projectRoot });
  await client.close();
  return said.join("\n");
}

const names = process.argv[4]?.split(",") ?? Object.keys(PROBES);
console.log((await Promise.all(names.map(probe))).join("\n"));
