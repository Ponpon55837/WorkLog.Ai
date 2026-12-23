// The writes that reach a row an older release stored, each as the request a real client sends. One list per entry, in
// an order where every step finds what it needs; the same list runs against every build and every sample.
//   write    it is taken and changes the file
//   replay   it was taken before (by this list or by the older release): answered, and nothing is written
//   touch    a correction without a key that holds nothing new: taken, and only the record's own time moves
//   refuse   it cannot be taken: answered with a refusal, and nothing is written
//   read     it only looks
import { KIND_OF_VERDICT, verdictOf } from "./truth.mjs";
import { OLD_SUMMARY, oldWork, seededRequest, startRequest, withDatabase, writeHandoff } from "./world.mjs";

const TOOLS = {
  work_finalize_session: "work_write_idempotent",
  work_record_knowledge: "work_write_idempotent",
  work_save_knowledge_page: "work_write_idempotent",
  work_request_knowledge_page_update: "work_write_idempotent",
  work_mark_knowledge_page_checked: "work_write_idempotent",
  work_import_handoffs: "work_write_idempotent",
  work_attach_evidence: "work_write_idempotent",
  work_preview_handoff_import: "work_read",
  work_get_knowledge_page_context: "work_read",
  work_update_session_metadata: "work_write_overwrite",
  work_update_session_title: "work_write_overwrite",
  work_update_session_summary: "work_write_overwrite",
  work_update_session_work_summary: "work_write_overwrite",
  work_void_session: "work_write_overwrite",
  work_void_evidence: "work_write_overwrite",
  work_resolve_outstanding_items: "work_write_overwrite",
  work_update_knowledge: "work_write_overwrite",
};
const mcp = (operation, input) => (entry) => entry.call(TOOLS[operation], operation, input);
const rest = (method, path, body) => (entry) => entry.call(method, path, body);

/** The old rows the requests name, read from the file: a sample has its own ids. */
function rolesOf(world) {
  return withDatabase(
    world.file,
    (db) => {
      const id = (sql, ...values) => db.prepare(sql).get(...values)?.id;
      const session = (key) => id("SELECT id FROM sessions WHERE idempotency_key = ?", key);
      const item = (text) => id("SELECT id FROM outstanding_items WHERE text = ?", text);
      return {
        alpha: [0, 1, 2].map((index) => session(`alpha-session-${index}`)),
        startSame: session("start-same"),
        startOther: session("start-other"),
        startMeta: session("start-meta"),
        corrected: session("beta-session-2"),
        evidence: id("SELECT id FROM evidence"),
        rule: id("SELECT id FROM knowledge WHERE idempotency_key = 'alpha-lease-rule'"),
        frost: id("SELECT id FROM knowledge WHERE title = 'Drip line clogs in frost'"),
        candidate: id("SELECT id FROM knowledge_candidates WHERE status = 'proposed'"),
        page: id("SELECT id FROM knowledge_pages"),
        items: ["Check valve 1 after rain.", "Review zone 1 wiring.", "Check valve 2 after rain."].map(item),
      };
    },
    { readOnly: true },
  );
}

const longer = (request) => ({ ...request, summary: `${request.summary} It was replaced later.` });
const finished = (key) => ({
  ...startRequest(key),
  title: `Finish ${key}`,
  summary: `Finished ${key} on the valve.`,
  workSummary: {
    outcomes: ["The valve holds."],
    scope: ["src/valve.ts"],
    decisions: ["Keep the seal dry because it swells."],
    verification: ["pnpm test passed."],
    nextSteps: ["Measure the seal in frost."],
  },
  changedFiles: ["src/valve.ts"],
  verification: { status: "passed" },
});
const WORK = {
  outcomes: ["Lease 2 holds."],
  scope: ["src/valve.ts"],
  decisions: ["Keep the lease under 4 minutes because the coil overheats."],
  verification: ["pnpm test passed twice."],
  nextSteps: ["Check valve 2 after rain.", "Order a spare coil."],
};
const SUPERSEDING = {
  idempotencyKey: "lease-rule-2",
  kind: "gotcha",
  title: "Valve lease must stay under two minutes",
  body: "The valve lease must stay under two minutes, because the new coil overheats sooner.",
};
const section = (id, content) => [{ heading: "Modules", content, sourceSessionIds: [id] }];

/** What finalize does with a record of an older release (its print is NULL); `send` is the entry's way to say it. */
/** The Knowledge request the older release answered when the sample was made (tests/fixtures/upgrade/seed.mjs). */
const oldRule = (sessionId) => ({
  idempotencyKey: "alpha-lease-rule",
  kind: "gotcha",
  title: "Valve lease must stay short (alpha)",
  body: "The zebrafixturetoken valve lease must stay under three minutes or the coil overheats.",
  sessionId,
});

/** Finalizes under keys that are already stored. What each may do is computed from the stored record, never written here. */
function finalizes(world, send) {
  const old = (index) => seededRequest("alpha", index, world.version);
  const same = { samePrint: true, sameSummary: true };
  const otherWork = { samePrint: false, sameSummary: true };
  const otherSummary = { samePrint: false, sameSummary: false };
  const oldFinished = { print: false, inProgress: false };
  const oldStart = { print: false, inProgress: true };
  const newStart = { print: true, inProgress: true };
  const newFinished = { print: true, inProgress: false };
  return [
    ["a finished record, the same request", oldFinished, same, old(1)],
    ["a finished record with a masked block, the same request", oldFinished, same, old(0)],
    [
      "a finished record, the same summary, other work",
      oldFinished,
      otherWork,
      { ...old(1), workSummary: { ...old(1).workSummary, outcomes: ["Something else."] } },
    ],
    ["a finished record, another summary", oldFinished, otherSummary, longer(old(1))],
    ["a key another project holds", oldFinished, otherSummary, seededRequest("beta", 1, world.version)],
    ["a start record, the same request", oldStart, same, startRequest("start-same")],
    ["a start record, the same request again", newStart, same, startRequest("start-same")],
    ["a start record is completed", oldStart, otherSummary, finished("start-other")],
    ["the completion again", newFinished, same, finished("start-other")],
    ["the completion with another summary", newFinished, otherSummary, longer(finished("start-other"))],
    [
      "the completion, the same summary, other files",
      newFinished,
      otherWork,
      { ...finished("start-other"), changedFiles: ["src/seal.ts"] },
    ],
  ].map(([name, stored, sent, request]) => [
    `finalize: ${name}`,
    KIND_OF_VERDICT[verdictOf({ ...stored, ...sent })],
    send(request),
  ]);
}

function mcpOperations(world, roles) {
  const projectRoot = world.roots.alpha;
  const [first, second, third] = roles.alpha;
  const page = (input) => mcp("work_save_knowledge_page", { projectRoot, slug: "architecture", ...input });
  const handoff = ".openspec/handoffs/imported.md";
  return [
    ...finalizes(world, (request) => mcp("work_finalize_session", { projectRoot, ...request })),
    [
      "metadata: change statuses and a start time",
      "write",
      mcp("work_update_session_metadata", {
        sessionId: second,
        changedFiles: ["src/valve.ts", "src/zone-1.ts"],
        changedFileChanges: [
          { path: "src/valve.ts", status: "modified" },
          { path: "src/zone-1.ts", status: "added" },
        ],
        startedAt: "2026-12-01T00:00:00.000Z",
      }),
    ],
    [
      "metadata: another commit and branch",
      "write",
      mcp("work_update_session_metadata", {
        sessionId: third,
        git: { commitSha: "d".repeat(40), branch: "release" },
      }),
    ],
    [
      "metadata: the same commit and branch again",
      "touch",
      mcp("work_update_session_metadata", {
        sessionId: third,
        git: { commitSha: "d".repeat(40), branch: "release" },
      }),
    ],
    [
      "metadata: a commit prefix no repository confirms",
      "refuse",
      mcp("work_update_session_metadata", { sessionId: third, git: { commitSha: "abcdef1" } }),
    ],
    [
      "metadata: a start after the completion",
      "touch",
      mcp("work_update_session_metadata", { sessionId: first, startedAt: "2026-12-20T00:00:00.000Z" }),
    ],
    [
      "metadata: a start record is completed",
      "write",
      mcp("work_update_session_metadata", {
        sessionId: roles.startMeta,
        completedAtNow: true,
        verification: { status: "passed" },
      }),
    ],
    [
      "verification: a finished record",
      "write",
      mcp("work_update_session_metadata", {
        sessionId: first,
        verification: { status: "failed", summary: "It leaks." },
      }),
    ],
    [
      "verification: the same again",
      "touch",
      mcp("work_update_session_metadata", {
        sessionId: first,
        verification: { status: "failed", summary: "It leaks." },
      }),
    ],
    ["title", "write", mcp("work_update_session_title", { sessionId: first, title: "Corrected title" })],
    [
      "title: the same again",
      "replay",
      mcp("work_update_session_title", { sessionId: first, title: "Corrected title" }),
    ],
    ...summaries((kind, input) =>
      mcp(kind === "summary" ? "work_update_session_summary" : "work_update_session_work_summary", {
        sessionId: third,
        ...input,
      }),
    ),
    ...oldCorrections(world, (kind, input) =>
      mcp(kind === "summary" ? "work_update_session_summary" : "work_update_session_work_summary", {
        sessionId: roles.corrected,
        ...input,
      }),
    ),
    [
      "void: a Session",
      "write",
      mcp("work_void_session", { sessionId: second, voided: true, reason: "Wrong project." }),
    ],
    [
      "void: the same again",
      "replay",
      mcp("work_void_session", { sessionId: second, voided: true, reason: "Wrong project." }),
    ],
    [
      "void: finalize of the voided record",
      "replay",
      mcp("work_finalize_session", { projectRoot, ...seededRequest("alpha", 1, world.version) }),
    ],
    ["void: the Session is restored", "write", mcp("work_void_session", { sessionId: second, voided: false })],
    [
      "void: evidence",
      "write",
      mcp("work_void_evidence", { evidenceId: roles.evidence, voided: true, reason: "Wrong run." }),
    ],
    [
      "void: the evidence is restored",
      "write",
      mcp("work_void_evidence", { evidenceId: roles.evidence, voided: false }),
    ],
    [
      "open items: resolved by a Session",
      "write",
      mcp("work_resolve_outstanding_items", { sessionId: third, resolvedOutstandingItemIds: [roles.items[0]] }),
    ],
    [
      "open items: the same again",
      "replay",
      mcp("work_resolve_outstanding_items", { sessionId: third, resolvedOutstandingItemIds: [roles.items[0]] }),
    ],
    [
      "open items: replaced by the next steps",
      "write",
      mcp("work_resolve_outstanding_items", { sessionId: third, supersededOutstandingItemIds: [roles.items[1]] }),
    ],
    [
      "open items: an id that is not there",
      "refuse",
      mcp("work_resolve_outstanding_items", { sessionId: third, resolvedOutstandingItemIds: ["nothing"] }),
    ],
    [
      "evidence: the run the older release attached",
      "replay",
      mcp("work_attach_evidence", { sessionId: first, kind: "test", reference: "ci://run/1", summary: "Passed" }),
    ],
    [
      "knowledge: an old key, the same request",
      "replay",
      mcp("work_record_knowledge", { projectRoot, ...oldRule(first) }),
    ],
    [
      "knowledge: an old key, another body (the stored text stays)",
      "replay",
      mcp("work_record_knowledge", { projectRoot, ...oldRule(first), body: "The lease may last an hour." }),
    ],
    [
      "knowledge: a new item supersedes an old one",
      "write",
      mcp("work_record_knowledge", { projectRoot, ...SUPERSEDING, supersedesId: roles.rule }),
    ],
    [
      "knowledge: the same again",
      "replay",
      mcp("work_record_knowledge", { projectRoot, ...SUPERSEDING, supersedesId: roles.rule }),
    ],
    [
      "knowledge: the superseded item is made active",
      "refuse",
      mcp("work_update_knowledge", { projectRoot, knowledgeId: roles.rule, status: "active" }),
    ],
    [
      "knowledge: an old item is corrected",
      "write",
      mcp("work_update_knowledge", { projectRoot, knowledgeId: roles.frost, title: "The drip line clogs in frost" }),
    ],
    [
      "page: saved over an old version",
      "write",
      page({ idempotencyKey: "page-3", sections: section(first, "Valve driver, revision 3.") }),
    ],
    [
      "page: the same again",
      "replay",
      page({ idempotencyKey: "page-3", sections: section(first, "Valve driver, revision 3.") }),
    ],
    [
      "page: a key of the older release",
      "replay",
      page({ idempotencyKey: "page-2", sections: section(first, "Valve driver zebrafixturetoken, revision 2.") }),
    ],
    ["handoff: preview of a file imported before", "read", mcp("work_preview_handoff_import", { projectRoot })],
    [
      "handoff: import of a file imported before",
      "replay",
      mcp("work_import_handoffs", { projectRoot, sourcePaths: [handoff] }),
    ],
    [
      "handoff: a new file",
      "write",
      (entry) =>
        mcp("work_import_handoffs", {
          projectRoot,
          sourcePaths: [writeHandoff(projectRoot, "fresh", "The seal was replaced.")],
        })(entry),
    ],
    [
      "handoff: the new file again",
      "replay",
      mcp("work_import_handoffs", { projectRoot, sourcePaths: [".openspec/handoffs/fresh.md"] }),
    ],
    [
      "handoff: both files after they changed",
      "replay",
      (entry) =>
        mcp("work_import_handoffs", {
          projectRoot,
          sourcePaths: ["imported", "fresh"].map((name) => writeHandoff(projectRoot, name, "It was changed later.")),
        })(entry),
    ],
  ];
}

/** The same corrections under the keys the older release stored, with its row to judge them by. */
function oldCorrections(world, send) {
  const work = oldWork(world.version);
  return [
    ["summary: a key of the older release", "replay", send("summary", OLD_SUMMARY)],
    [
      "summary: a key of the older release, other text",
      "refuse",
      send("summary", { ...OLD_SUMMARY, summary: "The old lease was doubled." }),
    ],
    ["work summary: a key of the older release", "replay", send("work", work)],
    [
      "work summary: a key of the older release, other text",
      "refuse",
      send("work", { ...work, workSummary: { ...work.workSummary, outcomes: ["Nothing holds."] } }),
    ],
  ];
}

/** Summary and work summary, each written once, sent again, and sent with other text under the same key. */
function summaries(send) {
  return [
    ["summary: replaced", "write", send("summary", { idempotencyKey: "summary-1", summary: "The lease was cut." })],
    [
      "summary: the same again",
      "replay",
      send("summary", { idempotencyKey: "summary-1", summary: "The lease was cut." }),
    ],
    [
      "summary: other text under the same key",
      "refuse",
      send("summary", { idempotencyKey: "summary-1", summary: "The lease was doubled." }),
    ],
    ["work summary: replaced", "write", send("work", { idempotencyKey: "work-1", workSummary: WORK })],
    ["work summary: the same again", "replay", send("work", { idempotencyKey: "work-1", workSummary: WORK })],
    [
      "work summary: other text under the same key",
      "refuse",
      send("work", { idempotencyKey: "work-1", workSummary: { ...WORK, outcomes: ["Nothing holds."] } }),
    ],
  ];
}

function restOperations(world, roles) {
  const projectRoot = world.roots.alpha;
  const [first, second, third] = roles.alpha;
  const at = (id, part) => `/api/sessions/${id}/${part}`;
  const preview = `/api/imports/handoffs/preview?projectRoot=${encodeURIComponent(projectRoot)}`;
  return [
    ...finalizes(world, (request) => rest("POST", "/api/work/finalize", { projectRoot, ...request })),
    [
      "metadata: another commit and branch",
      "write",
      rest("PATCH", at(third, "metadata"), { git: { commitSha: "d".repeat(40), branch: "release" } }),
    ],
    [
      "metadata: the same commit and branch again",
      "touch",
      rest("PATCH", at(third, "metadata"), { git: { commitSha: "d".repeat(40), branch: "release" } }),
    ],
    [
      "metadata: a start after the completion",
      "touch",
      rest("PATCH", at(first, "metadata"), { startedAt: "2026-12-20T00:00:00.000Z" }),
    ],
    [
      "verification: a start record is completed",
      "write",
      rest("PATCH", at(roles.startMeta, "verification"), { status: "passed" }),
    ],
    [
      "verification: a finished record",
      "write",
      rest("PATCH", at(first, "verification"), { status: "failed", summary: "It leaks." }),
    ],
    [
      "verification: the same again",
      "replay",
      rest("PATCH", at(first, "verification"), { status: "failed", summary: "It leaks." }),
    ],
    ["title", "write", rest("PATCH", at(first, "title"), { title: "Corrected title" })],
    ...summaries((kind, input) => rest("PATCH", at(third, kind === "summary" ? "summary" : "work-summary"), input)),
    ...oldCorrections(world, (kind, input) =>
      rest("PATCH", at(roles.corrected, kind === "summary" ? "summary" : "work-summary"), input),
    ),
    ["void: a Session", "write", rest("PATCH", at(second, "void"), { voided: true, reason: "Wrong project." })],
    ["void: the Session is restored", "write", rest("PATCH", at(second, "void"), { voided: false })],
    [
      "void: evidence",
      "write",
      rest("PATCH", `/api/evidence/${roles.evidence}/void`, { voided: true, reason: "Wrong run." }),
    ],
    [
      "void: the evidence is restored",
      "write",
      rest("PATCH", `/api/evidence/${roles.evidence}/void`, { voided: false }),
    ],
    [
      "open items: one is done",
      "write",
      rest("PATCH", `/api/outstanding-items/${roles.items[0]}`, { status: "completed" }),
    ],
    [
      "open items: the same again",
      "replay",
      rest("PATCH", `/api/outstanding-items/${roles.items[0]}`, { status: "completed" }),
    ],
    [
      "open items: it is open again",
      "write",
      rest("PATCH", `/api/outstanding-items/${roles.items[0]}`, { status: "pending" }),
    ],
    [
      "open items: two at once",
      "write",
      rest("PATCH", "/api/outstanding-items/batch", { itemIds: roles.items.slice(1), status: "not_needed" }),
    ],
    [
      "knowledge: a candidate is accepted",
      "write",
      rest("POST", `/api/knowledge/candidates/${roles.candidate}/decision`, { decision: "accept" }),
    ],
    [
      "knowledge: the candidate is accepted again",
      "replay",
      rest("POST", `/api/knowledge/candidates/${roles.candidate}/decision`, { decision: "accept" }),
    ],
    [
      "knowledge: the accepted candidate is rejected, and the stored decision answers",
      "replay",
      rest("POST", `/api/knowledge/candidates/${roles.candidate}/decision`, { decision: "reject" }),
    ],
    [
      "knowledge: an old key, the same request",
      "replay",
      rest("POST", "/api/knowledge", { projectRoot, ...oldRule(first) }),
    ],
    [
      "knowledge: an old key, another body (the stored text stays)",
      "replay",
      rest("POST", "/api/knowledge", { projectRoot, ...oldRule(first), body: "The lease may last an hour." }),
    ],
    [
      "knowledge: a new item supersedes an old one",
      "write",
      rest("POST", "/api/knowledge", { projectRoot, ...SUPERSEDING, supersedesId: roles.rule }),
    ],
    [
      "knowledge: the superseded item is made active",
      "refuse",
      rest("PATCH", `/api/knowledge/${roles.rule}`, { projectRoot, status: "active" }),
    ],
    [
      "knowledge: an old item is archived",
      "write",
      rest("PATCH", `/api/knowledge/${roles.frost}`, { projectRoot, status: "archived" }),
    ],
    [
      "page: edited from the version that is stored",
      "write",
      rest("PATCH", `/api/knowledge-pages/${roles.page}`, {
        baseVersion: 2,
        sections: section(first, "Valve driver, edited."),
      }),
    ],
    [
      "page: edited from a version that is not the last",
      "refuse",
      rest("PATCH", `/api/knowledge-pages/${roles.page}`, {
        baseVersion: 2,
        sections: section(first, "Valve driver, edited late."),
      }),
    ],
    ["handoff: preview of a file imported before", "read", rest("GET", preview)],
    [
      "handoff: a new file",
      "write",
      (entry) =>
        rest("POST", "/api/imports/handoffs", {
          projectRoot,
          sourcePaths: [writeHandoff(projectRoot, "fresh", "The seal was replaced.")],
        })(entry),
    ],
    [
      "handoff: both files again",
      "replay",
      rest("POST", "/api/imports/handoffs", {
        projectRoot,
        sourcePaths: [".openspec/handoffs/imported.md", ".openspec/handoffs/fresh.md"],
      }),
    ],
  ];
}

export const operationsOf = (kind, world) =>
  (kind === "mcp" ? mcpOperations : restOperations)(world, rolesOf(world)).map(([name, expected, send, note]) => ({
    name,
    expected,
    send,
    note,
  }));
