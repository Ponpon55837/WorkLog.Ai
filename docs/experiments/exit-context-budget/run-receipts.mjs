// node --no-warnings docs/experiments/exit-context-budget/run-receipts.mjs [--baseline] [--table]
// Question 3: what the answers of the eight operations hold today. Each shape lists every field with its widest JSON
// width and where the value comes from; the bound is their sum. The product then answers near it, and a field the shape
// does not name, or a value wider than its width, is red. A field marked `imported` has no bound once a project data
// file wrote it: that is shown by importing 30,000 characters into it. --table writes receipt-bounds.md.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { URL } from "node:url";
import { widthOf } from "./json-text.mjs";
import { at, FLAGS, Report } from "./report.mjs";
import { B } from "./truth.mjs";
import { folder, inWorld, instant, supervisedRestartStatus, times, wide } from "./world.mjs";

const report = new Report("run-receipts");
const LONG = 30_000;

// ---- widths
const field = (width, source, imported) => ({ width, source, imported });
const fixed = (width, source = "fixed by the product") => field(width, source);
const oneOf = (...values) => fixed(Math.max(...values.map((value) => value.length)) + 2, "closed set");
const text = (units, source, imported) => field(6 * units + 2, `${source}, at most ${units} units`, imported);
const id = (name) => field(38, "UUID", name);
const INSTANT = fixed(26, "canonical instant");
const BOOL = fixed(5, "boolean");
const count = (name) => field(7, "count, 7 digits", name);
const name = (units = 120) => text(units, "project name (Web form)", "projects.name");
const reason = (characters, imported) => field(characters, "text written by the product", imported);
const isLeaf = (value) => typeof value.width === "number";
const objectWidth = (tree) =>
  Object.entries(tree).reduce(
    (sum, [key, value]) => sum + key.length + 4 + (isLeaf(value) ? value.width : objectWidth(value)),
    1,
  );
const REDACTION_KINDS = [
  "github_token",
  "openai_token",
  "anthropic_token",
  "slack_token",
  "google_api_key",
  "aws_access_key",
  "aws_secret_key",
  "private_key",
  "jwt",
  "connection_string_password",
  "environment_secret",
  "private_block",
];
const REDACTIONS = {
  total: count(),
  byKind: Object.fromEntries(REDACTION_KINDS.map((kind) => [kind, count()])),
};
const STATUS = supervisedRestartStatus(
  { restartRequired: false, updateAvailable: true, monitoringAvailable: true, message: "m".repeat(76) },
  { version: 999 },
  false,
);
const SERVER = fixed(JSON.stringify(STATUS).length, "server value, supervised, update available");
const REQUEST_STATUS = oneOf("pending", "processing", "completed", "failed", "cancelled", "awaiting_review");

// ---- the refusals several operations share
const ROOT = "projectRoot sent (a relative one also gets the working folder)";
const DISPLAY = fixed(202, "display text, cut at 200 characters of JSON text");
const refusedByRoot = {
  outcome: oneOf("skipped"),
  projectRoot: text(1_000, ROOT),
  projectStatus: oneOf("unregistered", "tracked", "ignored", "paused"),
  reason: reason(260),
  matchingProjects: fixed(
    1 + 5 * (objectWidth({ name: DISPLAY, rootPath: DISPLAY, status: oneOf("tracked", "paused"), truncated: BOOL }) + 1),
    "5 projects: name and rootPath cut at 200 characters of JSON text, status, truncated",
    "projects.name, projects.root_path",
  ),
  server: SERVER,
};
/** Five tracked projects inside an unregistered folder whose path is control characters. */
const unregistered = (args) => async (world) => {
  let parent = folder("p");
  while (parent.length < 700) parent = join(parent, wide(Math.min(200, 701 - parent.length)));
  mkdirSync(parent, { recursive: true });
  for (const index of times(5, (value) => value)) {
    const root = join(parent, `${index}${wide(200)}`);
    mkdirSync(root);
    world.store.updateProject(world.store.addProject(wide(119) + index, root).id, { status: "tracked" });
  }
  return [world, { ...args, projectRoot: parent }];
};
const refusal = (args = {}) => ({
  shape: "refused: unregistered folder, 5 matching projects",
  tree: refusedByRoot,
  make: unregistered(args),
  imports: {
    "projects.name": async (world) => {
      const parent = folder("p");
      const root = join(parent, "inner");
      mkdirSync(root);
      world.store.updateProject(world.projectId, { status: "ignored" });
      world.store.updateProject(world.store.addProject("Inner", root).id, { status: "tracked" });
      const other = world.imported((tables) => (tables.projects.find((row) => row.name === "Inner").name = "n".repeat(LONG)));
      for (const project of other.store.listProjects())
        if (project.rootPath === root) other.store.updateProject(project.id, { status: "tracked" });
      return [other, { ...args, projectRoot: parent }];
    },
  },
});

// ---- worlds
const EMPTY = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };
const nameWide = (tables) => (tables.projects[0].name = wide(120));
const busy = (world, count, fields = {}) =>
  times(
    count,
    (index) =>
      world.finalize(`s-${index}`, {
        completedAt: instant(index),
        workSummary: {
          ...EMPTY,
          outcomes: ["done"],
          decisions: [{ text: `decision ${index}`, origin: "agent_autonomous" }],
          nextSteps: [`step ${index}`],
        },
        ...fields,
      }).id,
  );
const setAll = (table, key, value) => (tables) => {
  for (const row of tables[table]) row[key] = value;
};
/** An id everywhere it occurs as a whole cell. */
const rename = (from, to) => (tables) => {
  for (const rows of Object.values(tables))
    for (const row of rows) for (const [key, value] of Object.entries(row)) if (value === from) row[key] = to;
};
const longProjectId = (world) => rename(world.projectId, "p".repeat(LONG));
/** Prepares by the store, imports with `edit`, then calls with the project folder. */
const afterImport =
  (prepare, edit, args = {}) =>
  async (world) => {
    prepare(world);
    const editor = typeof edit === "function" ? edit : () => {};
    const other = world.imported((tables) => editor(tables, world), { status: STATUS });
    return [other, { projectRoot: other.root, ...args }];
  };
const byRoot = (prepare, key) => ({
  "projects.id": afterImport(prepare, (tables, world) => longProjectId(world)(tables)),
  "projects.name": afterImport(prepare, setAll("projects", "name", "n".repeat(LONG))),
  ...key,
});

const cleanup = (world) => {
  busy(world, 5);
  world.store.requestOutstandingCleanup({ projectRoot: world.root });
};
const review = (world) => {
  busy(world, 5);
  world.store.requestAgentReview({ projectRoot: world.root });
};
const candidates = (world) => {
  busy(world, 10);
  world.store.requestKnowledgeCandidates(world.root);
};
const page = (world) => {
  const [session] = busy(world, 1);
  world.store.requestKnowledgePageUpdate({ projectRoot: world.root, slug: SLUG, title: "Page", question: "What?" });
  world.store.saveKnowledgePage({
    projectRoot: world.root,
    slug: SLUG,
    idempotencyKey: "page",
    sections: [{ heading: "Facts", content: "A fact.", sourceSessionIds: [session] }],
  });
};
const SLUG = "a".repeat(40);
const gaps = (count) => (world) =>
  times(count, (index) =>
    world.finalize(`g-${index}`, { completedAt: instant(index), changedFiles: [], verification: { status: "not_run" } }),
  );
const backfill = (count, key) => (world) => {
  gaps(count)(world);
  const result = world.store.requestMetadataBackfill({ projectId: world.projectId, idempotencyKey: key ?? wide(300) });
  if (!result.request) throw new Error(result.outcome);
};
const requestIdOf = (world, table) => world.store.exportProjectData({ type: "all" }).tables[table][0].id;
/** A request takes at most 500 Sessions when it is made (`limit: 500` of its preview); a file may name any number. */
const REQUESTED = 500;
const uuids = (count) => times(count, (index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
const namingSessions = (count) => setAll("metadata_backfill_requests", "source_session_ids_json", JSON.stringify(uuids(count)));
const fullBackfill = (tables) => {
  nameWide(tables);
  namingSessions(REQUESTED)(tables);
};
const backfillRequest = {
  id: id("metadata_backfill_requests.id"),
  idempotencyKey: text(300, "idempotencyKey sent", "idempotency_key"),
  scopeType: oneOf("project", "all"),
  projectId: id("projects.id"),
  projectName: name(),
  status: REQUEST_STATUS,
  requestedAt: INSTANT,
  startedAt: INSTANT,
  completedAt: INSTANT,
  failureReason: reason(70, "failure_reason"),
  sourceSessionIds: field(39 * REQUESTED + 1, "ids of at most 500 Sessions", "source_session_ids_json"),
};
const requestBase = (table) => ({
  id: id(`${table}.id`),
  projectId: id("projects.id"),
  projectName: name(),
  status: REQUEST_STATUS,
  requestedAt: INSTANT,
  startedAt: INSTANT,
  failureReason: reason(70, "failure_reason"),
});
const notFound = (key) => ({ outcome: oneOf("not_found"), [key]: text(200, `${key} sent`), idRule: reason(400), server: SERVER });
const updatedSession = {
  id: field(1202, "Session id sent, at most 200 units"),
  executionStatus: oneOf("completed"),
  startedAt: INSTANT,
  completedAt: INSTANT,
  updatedAt: INSTANT,
  writeRevision: fixed(60, "database hash and a safe integer"),
  verificationStatus: oneOf("passed", "failed", "partial", "not_run", "in_progress"),
  changedFilesCount: count(),
};
const titleTree = {
  outcome: oneOf("title_updated"),
  duplicate: BOOL,
  previousTitle: text(300, "stored title", "sessions.title"),
  session: updatedSession,
  hint: reason(400),
  title: text(300, "title sent, masked (a marker is at most 6 characters for each unit it hides)"),
  redactions: REDACTIONS,
  privateTagWarnings: { fields: reason(10), unclosed: count(), stray: count(), message: reason(260) },
  server: SERVER,
};
const wideSession = (edit) => async (world) => {
  const session = world.finalize("title", { title: wide(300), startedAt: instant(0), completedAt: instant(1) }).id;
  const long = "\u0001".repeat(200);
  const other = world.imported(
    (tables) => {
      rename(session, long)(tables);
      edit?.(tables);
    },
    { status: STATUS },
  );
  return [other, long];
};

const OPERATIONS = {
  work_request_outstanding_cleanup: [
    {
      shape: "the open request",
      tree: {
        outcome: oneOf("outstanding_cleanup_request_created", "outstanding_cleanup_request_active"),
        request: {
          id: id("outstanding_cleanup_requests.id"),
          projectId: id("projects.id"),
          projectName: text(160, "project name, cut"),
          projectNameTruncated: BOOL,
          status: REQUEST_STATUS,
          requestedAt: INSTANT,
          completedAt: INSTANT,
          itemCount: count(),
          examinedCount: count(),
          proposalCount: count(),
        },
        duplicate: BOOL,
        server: SERVER,
      },
      make: afterImport(cleanup, setAll("projects", "name", wide(300))),
      imports: { "projects.id": byRoot(cleanup)["projects.id"] },
    },
    refusal(),
  ],
  work_request_agent_review: [
    {
      shape: "the request",
      tree: {
        outcome: oneOf("agent_review_request"),
        request: {
          ...requestBase("agent_review_requests"),
          completedAt: INSTANT,
          ...Object.fromEntries(
            ["item", "omitted", "decision", "candidate", "knowledge", "applied", "skipped", "open"].map((kind) => [
              `${kind}Count`,
              count(),
            ]),
          ),
        },
        duplicate: BOOL,
        remaining: count(),
        unchecked: { comparisonBudget: count(), reason: reason(160) },
        server: SERVER,
      },
      make: afterImport(review, nameWide),
      imports: byRoot(review, {
        failure_reason: afterImport(review, (tables) => {
          Object.assign(tables.agent_review_requests[0], { status: "failed", failure_reason: "f".repeat(LONG) });
        }),
      }),
    },
    refusal(),
  ],
  work_update_session_title: [
    {
      shape: "the title written",
      tree: titleTree,
      make: async (world) => {
        const [other, sessionId] = await wideSession()(world);
        return [other, { sessionId, title: `<private> a://:12345678@h ${"\u0001".repeat(274)}` }];
      },
      imports: {
        "sessions.title": async (world) => {
          const [other, sessionId] = await wideSession(setAll("sessions", "title", "t".repeat(LONG)))(world);
          return [other, { sessionId, title: "Short" }];
        },
      },
    },
    { shape: "not found", tree: notFound("sessionId"), make: async (world) => [world, { sessionId: wide(200), title: "x" }] },
  ],
  work_attach_evidence: [
    {
      shape: "the evidence",
      tree: {
        outcome: oneOf("evidence_attached"),
        duplicate: BOOL,
        evidence: {
          id: id("evidence.id"),
          sessionId: field(1202, "Session id sent, at most 200 units"),
          projectId: id("projects.id"),
          kind: text(80, "kind sent"),
          reference: text(1_000, "reference sent"),
          summary: text(2_000, "summary sent or, on a duplicate, stored", "evidence.summary"),
          capturedAt: INSTANT,
        },
        redactions: REDACTIONS,
        server: SERVER,
      },
      make: async (world) => {
        const [other, sessionId] = await wideSession()(world);
        return [other, { sessionId, kind: wide(80), reference: wide(1_000), summary: wide(2_000) }];
      },
      imports: {
        "evidence.summary": async (world) => {
          const sessionId = world.finalize("evidence").id;
          const args = { sessionId, kind: "test", reference: "ref" };
          world.store.attachEvidence({ ...args, summary: "short" });
          // A repeat with other content is refused, so a stored summary this wide is never answered back.
          return [world.imported(setAll("evidence", "summary", "s".repeat(LONG))), args, "idempotency_conflict"];
        },
        "projects.id": async (world) => {
          const sessionId = world.finalize("evidence").id;
          return [world.imported(longProjectId(world)), { sessionId, kind: "test", reference: "ref" }];
        },
      },
    },
    {
      shape: "not found",
      tree: notFound("sessionId"),
      make: async (world) => [world, { sessionId: wide(200), kind: "k", reference: "r" }],
    },
  ],
  work_request_knowledge_candidates: [
    {
      shape: "the request",
      tree: {
        outcome: oneOf("knowledge_candidate_request"),
        duplicate: BOOL,
        request: {
          ...requestBase("knowledge_candidate_requests"),
          sourceSessionIds: field(391, "ids of at most 10 Sessions", "source_session_ids_json, sessions.id"),
          candidateCount: count("candidate_count (23 digits)"),
        },
        remaining: { uncoveredSessions: count(), highValueSessions: count() },
        server: SERVER,
      },
      make: afterImport(candidates, nameWide),
      imports: byRoot(candidates, {
        source_session_ids_json: afterImport(candidates, (tables) => {
          const [request] = tables.knowledge_candidate_requests;
          rename(tables.sessions[0].id, "i".repeat(LONG))(tables);
          request.source_session_ids_json = JSON.stringify(tables.sessions.map((row) => row.id));
        }),
        failure_reason: afterImport(candidates, (tables) => {
          Object.assign(tables.knowledge_candidate_requests[0], {
            status: "failed",
            failure_reason: "f".repeat(LONG),
          });
        }),
      }),
    },
    refusal(),
  ],
  work_mark_knowledge_page_checked: [
    {
      shape: "the page checked",
      tree: {
        outcome: oneOf("knowledge_page_checked"),
        page: {
          slug: fixed(42, "slug sent, at most 40 characters of [a-z0-9-]"),
          version: count(),
          status: oneOf("empty", "fresh", "has_new_data"),
          newSessionCount: count(),
          checkedThrough: {
            sessionId: field(1202, "Session id sent, at most 200 units", "knowledge_pages.checked_through_session_id"),
            completedAt: INSTANT,
          },
          sourcedThrough: INSTANT,
          needsReview: BOOL,
          updateRequestedAt: INSTANT,
        },
        server: SERVER,
      },
      make: async (world) => {
        page(world);
        const session = world.finalize("later", { completedAt: instant(50) }).id;
        const other = world.imported(rename(session, "\u0001".repeat(200)), { status: STATUS });
        // A Session is named together with the token of the read that returned it.
        const read = await other.call("work_get_knowledge_page_context", { projectRoot: other.root, slug: SLUG });
        const { reviewToken } = read.json;
        return [other, { projectRoot: other.root, slug: SLUG, reviewToken, throughSessionId: "\u0001".repeat(200) }];
      },
      imports: {
        "knowledge_pages.checked_through_session_id": async (world) => {
          page(world);
          const session = world.finalize("later", { completedAt: instant(50) }).id;
          const marked = world.store.markKnowledgePageChecked({
            projectRoot: world.root,
            slug: SLUG,
            throughSessionId: session,
            reviewToken: world.store.getKnowledgePageContext({ projectRoot: world.root, slug: SLUG }).reviewToken,
          });
          if (marked.outcome !== "knowledge_page_checked") throw new Error(marked.outcome);
          const other = world.imported(rename(session, "i".repeat(LONG)));
          // Checked again by the token alone: the cursor stays, so the page answers with the id it already holds.
          other.finalize("after", { completedAt: instant(60) });
          const read = await other.call("work_get_knowledge_page_context", { projectRoot: other.root, slug: SLUG });
          return [other, { projectRoot: other.root, slug: SLUG, reviewToken: read.json.reviewToken }];
        },
      },
    },
    refusal({ slug: SLUG, throughSessionId: "s" }),
  ],
  work_request_metadata_backfill: [
    {
      shape: `the request, ${REQUESTED} Sessions with gaps`,
      tree: { outcome: oneOf("metadata_backfill_request"), duplicate: BOOL, request: backfillRequest, server: SERVER },
      make: afterImport(backfill(1), fullBackfill),
      imports: byRoot(backfill(1), {
        idempotency_key: afterImport(
          backfill(1),
          setAll("metadata_backfill_requests", "idempotency_key", "k".repeat(LONG)),
        ),
        source_session_ids_json: afterImport(backfill(1), namingSessions(1000)),
      }),
    },
    refusal(),
  ],
  work_cancel_metadata_backfill: [
    {
      shape: `the request, ${REQUESTED} Sessions with gaps`,
      tree: {
        outcome: oneOf("metadata_backfill_request_cancelled"),
        duplicate: BOOL,
        request: backfillRequest,
        server: SERVER,
      },
      make: async (world) => {
        const [other] = await afterImport(backfill(1), fullBackfill)(world);
        return [other, { requestId: requestIdOf(other, "metadata_backfill_requests") }];
      },
      imports: Object.fromEntries(
        Object.entries({
          "projects.id": (tables, world) => longProjectId(world)(tables),
          "projects.name": setAll("projects", "name", "n".repeat(LONG)),
          source_session_ids_json: namingSessions(1000),
          idempotency_key: setAll("metadata_backfill_requests", "idempotency_key", "k".repeat(LONG)),
        }).map(([key, edit]) => [
          key,
          async (world) => {
            const [other] = await afterImport(backfill(1), edit)(world);
            return [other, { requestId: requestIdOf(other, "metadata_backfill_requests") }];
          },
        ]),
      ),
    },
    { shape: "not found", tree: notFound("requestId"), make: async (world) => [world, { requestId: wide(200) }] },
  ],
};

/** Every field of `value` its shape does not name or gives too few characters. */
function outside(value, tree, path = "") {
  return Object.entries(value).flatMap(([key, inner]) => {
    const declared = tree[key];
    if (!declared) return [`${path}${key} is not in the shape`];
    if (!isLeaf(declared)) return outside(inner, declared, `${path}${key}.`);
    const width = JSON.stringify(inner).length;
    return width > declared.width ? [`${path}${key}: ${width} > ${declared.width}`] : [];
  });
}
const importedFields = (tree) => [
  ...new Set(Object.values(tree).flatMap((value) => (isLeaf(value) ? (value.imported ?? []) : importedFields(value)))),
];

const rows = [];
for (const [operation, shapes] of Object.entries(OPERATIONS))
  for (const { shape, tree, make, imports = {} } of shapes) {
    const label = `${operation}, ${shape}`;
    at(label);
    const bound = objectWidth(tree);
    const extra = operation === "work_update_session_title" && tree.session ? 1202 + 120 : 0; // structuredContent repeats
    const answer = await inWorld(async (world) => {
      const [target, args] = await make(world);
      return target.call(operation, args);
    });
    console.log(`\n${label}: bound ${bound + extra}, built ${answer.size}`);
    const strays = answer.json ? outside(answer.json, tree) : [answer.text.slice(0, 200)];
    report.check(`${label}: every field is in the shape and within its width`, strays.length === 0, strays);
    report.check(`${label}: the built answer is within the bound`, answer.size <= bound + extra);
    report.check(`${label}: the bound without imported values is at most B`, bound + extra <= B, `${bound + extra}`);
    const measured = [];
    for (const [key, prepare] of Object.entries(imports)) {
      at(`${label}, ${key}`);
      const size = await inWorld(async (world) => {
        const [target, args, outcome = answer.json?.outcome] = await prepare(world);
        const { size: characters, json } = await target.call(operation, args);
        if (json?.outcome !== outcome && !/outstanding/.test(operation))
          throw new Error(`${label}, ${key}: answered ${json?.outcome}, so nothing was measured`);
        return characters;
      });
      measured.push(`${key}: ${size}`);
      report.check(`${label}: ${key} leaves the answer at most B`, size <= B, `${size}`);
    }
    rows.push({ operation, shape, tree, bound: bound + extra, built: answer.size, measured });
  }

at("a marker is no wider than what it hides, times six");
const secrets = "a://:12345678@h ".repeat(18);
const masked = await inWorld(async (world) => {
  const { id: sessionId } = world.finalize("masked");
  return (await world.call("work_update_session_title", { sessionId, title: secrets })).json;
});
const maskedWidth = widthOf(masked.title ?? secrets);
console.log(`\n${secrets.length} units of the shortest connection string: ${maskedWidth} characters masked`);
report.check("a masked title is within 6 characters for each unit sent", maskedWidth <= 6 * 300);

if (FLAGS.table) writeTable();
report.finish();

function writeTable() {
  const lines = ["# 8 個寫入操作：今天回覆的靜態上界", "", "由 `run-receipts.mjs --table` 產生，不要手改。寬度是 JSON 字元數。", ""];
  lines.push("| 操作 | 回覆 | 沒有匯入值時的上界 | 實際造出 | 匯入後沒有上界的欄位（放 30,000 字元量到） |", "| --- | --- | ---: | ---: | --- |");
  for (const { operation, shape, bound, built, measured, tree } of rows)
    lines.push(
      `| \`${operation}\` | ${shape} | ${bound}${bound > B ? "（超過 B）" : ""} | ${built} | ${measured.join("<br>") || importedFields(tree).join("<br>") || "無"} |`,
    );
  for (const { operation, shape, tree } of rows) {
    lines.push("", `## \`${operation}\`：${shape}`, "", "| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |", "| --- | ---: | --- | --- |");
    const list = (branch, path) => {
      for (const [key, value] of Object.entries(branch))
        if (isLeaf(value)) lines.push(`| ${path}${key} | ${value.width} | ${value.source} | ${value.imported ?? ""} |`);
        else list(value, `${path}${key}.`);
    };
    list(tree, "");
  }
  writeFileSync(new URL("./receipt-bounds.md", import.meta.url), `${lines.join("\n")}\n`);
}
