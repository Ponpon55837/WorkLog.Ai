import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { batchedWrites } from "./batched-writes.mjs";
import { projectionSettler } from "./settle-projections.mjs";

/*
 * `files` and `events` are per Session and stay the same at every tier; `wideFiles` and `wideEvents` apply to one wide
 * Session (the oldest of the largest project, `refs.wideSessionId`, which session.detail reads) and widen with the tier,
 * so a read that grows with one Session's events or files shows as growth from S to M or L (red team F5). The oldest,
 * so the graph's first pages (newest first) stay the same at every width.
 */
export const TIERS = {
  S: {
    projects: 10,
    sessions: 5_000,
    largestSessions: 1_000,
    files: 20,
    events: 10,
    wideFiles: 20,
    wideEvents: 10,
    knowledge: 1_000,
    largestKnowledge: 250,
    pages: 100,
    versions: 10,
    outstanding: 2_500,
    cleanupRequests: 100,
    agentRequests: 100,
    links: 500,
    agentReads: 500,
  },
  M: {
    projects: 20,
    sessions: 20_000,
    largestSessions: 4_000,
    files: 20,
    events: 10,
    wideFiles: 100,
    wideEvents: 100,
    knowledge: 4_000,
    largestKnowledge: 1_000,
    pages: 400,
    versions: 50,
    outstanding: 10_000,
    cleanupRequests: 400,
    agentRequests: 400,
    links: 2_000,
    agentReads: 2_000,
  },
  L: {
    projects: 50,
    sessions: 100_000,
    largestSessions: 20_000,
    files: 20,
    events: 10,
    wideFiles: 500,
    wideEvents: 1000,
    knowledge: 20_000,
    largestKnowledge: 5_000,
    pages: 2_000,
    versions: 200,
    outstanding: 50_000,
    cleanupRequests: 2_000,
    agentRequests: 2_000,
    links: 10_000,
    agentReads: 5_000,
  },
};

/** The sizes past the registered tiers, by name. */
const LARGE_SIZES = { XL: 500_000, XXL: 1_000_000 };
const SMALLEST_SIZE = 500;

/**
 * The numbers of a file of `sessions` Sessions; S, M and L are its values at 5,000, 20,000 and 100,000. A table grows
 * with the Sessions or keeps the value of the largest tier not above the size (docs/testing.md, "大量資料試跑", has each
 * table's reason):
 *
 *   count(table) = floor(sessions / rowsPer(table));  agentReads = min(sessions / 10, 5,000), the rows the product keeps
 * @param {number} sessions
 * @returns {(typeof TIERS)["L"]}
 */
export function specOfSize(sessions) {
  if (!Number.isSafeInteger(sessions) || sessions < SMALLEST_SIZE)
    throw new Error(`A size is a whole number of Sessions, at least ${SMALLEST_SIZE}.`);
  const kept = [TIERS.L, TIERS.M, TIERS.S].find((tier) => tier.sessions <= sessions) ?? TIERS.S;
  const oneIn = (share) => Math.floor(sessions / share);
  return {
    ...kept,
    sessions,
    largestSessions: oneIn(5),
    knowledge: oneIn(5),
    largestKnowledge: oneIn(20),
    pages: oneIn(50),
    outstanding: oneIn(2),
    cleanupRequests: oneIn(50),
    agentRequests: oneIn(50),
    links: oneIn(10),
    agentReads: Math.min(oneIn(10), 5_000),
  };
}

/** A registered tier, a large size by its name, or a number of Sessions. */
export function specOfTier(tier) {
  return TIERS[tier] ?? specOfSize(LARGE_SIZES[tier] ?? Number(tier));
}

export const START_MS = Date.parse("2022-12-01T00:00:00.000Z");
/** The template Session's completion, before START_MS: the oldest Session of every synthetic project. */
export const TEMPLATE_COMPLETED_AT = "2022-11-30T00:00:00.000Z";
/**
 * When a bench's Knowledge in doubt was created: before the oldest Session of both fixtures (TEMPLATE_COMPLETED_AT
 * here, 2025-10-01 in read-paths), as Knowledge in a real file was written long before the change that puts it in
 * doubt. Work that follows the Sessions since its confirmation then covers every Session of the project, not only the
 * ones the bench wrote just before the call (docs/testing.md, "寫入成本").
 */
export const KNOWLEDGE_IN_DOUBT_CREATED_AT = "2022-11-01T00:00:00.000Z";
export const SPAN_MS = 4 * 365 * 24 * 3600 * 1000;
const TOPICS = ["graph renderer", "report pipeline", "billing sync", "search ranking", "export format", "queue worker"];
const AREAS = 20;
const MODULES = 20;
const FILES_PER_MODULE = 50;
const PATH_COUNT = AREAS * MODULES * FILES_PER_MODULE;
const COLD_PATH = "src/cold/only-one.ts";
export const SCALE_SEED = 20261202;

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A page seeded without a read keeps each section's baseline unknown (#697) and its update request waiting. The benches
 * measure pages an Agent had read when it saved them, so the seeded sections drop that baseline and take the page's
 * `sourced_through`, and the request that opened the page is answered by its save. A build from before migration 94, which
 * the upgrade bench and the equivalence check seed with, keeps no row for a request.
 */
export function pageReadAtSave(databasePath, pageId) {
  const database = new DatabaseSync(databasePath);
  try {
    database
      .prepare(
        `UPDATE knowledge_pages SET sections_json = replace(sections_json, ',"sourcedThrough":null', '') WHERE id = ?`,
      )
      .run(pageId);
    if (!database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'knowledge_page_update_requests'").get()) return;
    database
      .prepare(
        `UPDATE knowledge_page_update_requests
         SET answered_by = (SELECT id FROM knowledge_page_versions WHERE page_id = ? ORDER BY version DESC LIMIT 1)
         WHERE page_id = ? AND answered_by IS NULL`,
      )
      .run(pageId, pageId);
  } finally {
    database.close();
  }
}

/**
 * Sets Knowledge `id`'s created_at to KNOWLEDGE_IN_DOUBT_CREATED_AT on `database` (a store's connection or another).
 * updated_at keeps its write time: it ranks the Knowledge among the newest the review reads (findKnowledgeToReview's
 * window, by updated_at), where Knowledge edited lately but not confirmed since it was written is in a real file too.
 */
export function backdateKnowledgeCreation(database, id) {
  database.prepare("UPDATE knowledge SET created_at = ? WHERE id = ?").run(KNOWLEDGE_IN_DOUBT_CREATED_AT, id);
}

export function pathAt(index) {
  const area = Math.floor(index / (MODULES * FILES_PER_MODULE));
  const module = Math.floor(index / FILES_PER_MODULE) % MODULES;
  return `src/area-${area}/mod-${module}/file-${index % FILES_PER_MODULE}.ts`;
}

/** The largest project holds a fixed share; the others split the rest geometrically. */
export function skewedCounts(total, largest, projects) {
  const rest = total - largest;
  const ratio = 0.8;
  const weights = Array.from({ length: projects - 1 }, (_, index) => ratio ** index);
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  const counts = [largest, ...weights.map((weight) => Math.max(1, Math.floor((rest * weight) / weightSum)))];
  counts[projects - 1] += total - counts.reduce((sum, count) => sum + count, 0);
  return counts;
}

function drawIndexes(random, count, already = []) {
  const chosen = new Set(already);
  while (chosen.size < already.length + count) {
    chosen.add(Math.min(PATH_COUNT - 1, Math.floor(PATH_COUNT * random() ** 2.5)));
  }
  return [...chosen].slice(already.length);
}

function drawPaths(random, count) {
  return drawIndexes(random, count).map(pathAt);
}

export function copier(database, table, template, overrides = {}) {
  const columns = Object.keys(template);
  const insert = database.prepare(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  return (change) => {
    const row = { ...template, ...overrides, ...change };
    insert.run(...columns.map((column) => row[column]));
  };
}

/** A row without its stamps: the database assigns them to each copy and refuses them given. */
function withoutStamps(row) {
  const stamps = ["walk_seq", "change_seq", "content_seq", "vv"];
  return Object.fromEntries(Object.entries(row).filter(([column]) => !stamps.includes(column)));
}

/** A row to copy, without its stamps. */
export function templateRow(database, sql, ...parameters) {
  const row = database.prepare(sql).get(...parameters);
  if (!row) throw new Error(`Missing template row for: ${sql}`);
  return withoutStamps(row);
}

/**
 * The rows that hold a hash over stored time text (B32 round 6, S-g), written through `store` on a file the base build
 * opens: per tracked project, an open cleanup request with its snapshot and an open Agent review request. Written after
 * a variant's respelling, each hash is over the spelling the file holds, as 1.7 took it, so migration 57 has every one of
 * them to read. Returns the rows per holder, in the order of the storage's `STORED_TIME_HASHES` (cleanup snapshot rows,
 * review items): `held`, and of those `carried`, the ones still current after the upgrade.
 *
 *   carried(snapshot row) always;  carried(review item) <=> not (kind = knowledge and later > 0)
 *
 * `later` is how many Sessions changed what the Knowledge covers. 1.7 hashed that number, this build each of those
 * Sessions, and the two agree on none only. A request takes a Knowledge that is contradicted or has `later > 0`, so one
 * that is not contradicted has it.
 */
export function addHashHolders(store, database) {
  const projects = database.prepare("SELECT id, root_path FROM projects WHERE status = 'tracked' ORDER BY id").all();
  for (const project of projects) {
    store.createOutstandingCleanupRequest({ projectId: project.id, idempotencyKey: `holder-cleanup-${project.id}` });
    store.requestAgentReview({ projectRoot: project.root_path, idempotencyKey: `holder-review-${project.id}` });
  }
  const count = (sql) => database.prepare(sql).get().n;
  const snapshotRows = count(`SELECT count(*) AS n FROM outstanding_cleanup_request_items ci
    JOIN outstanding_cleanup_requests r ON r.id = ci.request_id AND r.status IN ('pending', 'awaiting_review')`);
  const reviewItems = `SELECT count(*) AS n FROM agent_review_request_items i JOIN agent_review_requests r
    ON r.id = i.request_id AND r.status IN ('pending', 'processing', 'failed') WHERE i.outcome IS NULL`;
  const forLaterWork = `i.item_kind = 'knowledge'
    AND (SELECT review_json FROM knowledge WHERE id = i.item_id) IS NULL`;
  return {
    held: [snapshotRows, count(reviewItems)],
    carried: [snapshotRows, count(`${reviewItems} AND NOT (${forLaterWork})`)],
  };
}

/**
 * The history of the voided Sessions, each voided and restored in turns and voided last: `total` events between them.
 * @param {DatabaseSync} database
 * @param {number} total
 */
function addVoidHistory(database, total) {
  const voided = database.prepare("SELECT id, project_id FROM sessions WHERE voided_at IS NOT NULL ORDER BY id").all();
  const addEvent = copier(database, "void_audit", {
    id: "",
    target_type: "session",
    target_id: "",
    session_id: "",
    project_id: "",
    action: "voided",
    reason: "synthetic",
    occurred_at: "",
  });
  const rounds = Math.ceil(total / voided.length);
  for (let index = 0; index < total; index += 1) {
    const { id, project_id } = voided[index % voided.length];
    const round = Math.floor(index / voided.length);
    addEvent({
      id: `va-${index}`,
      target_id: id,
      session_id: id,
      project_id,
      action: (rounds - round) % 2 === 1 ? "voided" : "restored",
      occurred_at: new Date(START_MS + SPAN_MS - (rounds - round) * 60_000).toISOString(),
    });
  }
}

/**
 * Gives every copied Session the list its outstanding rows are of. The generator copies the template's list and writes
 * the rows on their own, so its Sessions list an item no row stands for, which no write leaves, and an upgrade answers
 * with the missing rows (migration 73). Called on a file that will be upgraded; the scale bench reads its file at the
 * schema it was written in and measures it as generated. The data revision is put back, as no reader saw another list.
 */
export async function listTheirOwnRows({ store, databasePath, repositoryRoot }) {
  const database = new DatabaseSync(databasePath);
  try {
    database.exec(
      `BEGIN IMMEDIATE;
       CREATE TEMP TABLE revision AS SELECT data_revision AS value FROM change_revisions WHERE singleton = 1;
       CREATE TEMP TABLE place AS
         SELECT id, source_session_id AS session_id, text,
                ROW_NUMBER() OVER (PARTITION BY source_session_id ORDER BY position, created_at, id) - 1 AS idx
         FROM outstanding_items;
       CREATE INDEX temp.place_session ON place(session_id, idx);
       UPDATE outstanding_items SET position = place.idx
         FROM temp.place WHERE place.id = outstanding_items.id AND place.idx <> outstanding_items.position;
       UPDATE sessions SET work_summary_json = json_set(work_summary_json, '$.nextSteps', json((
         SELECT json_group_array(text) FROM (SELECT text FROM temp.place WHERE session_id = sessions.id ORDER BY idx))))
         WHERE json_array_length(work_summary_json, '$.nextSteps') > 0;
       UPDATE change_revisions SET data_revision = (SELECT value FROM temp.revision) WHERE singleton = 1;
       COMMIT`,
    );
  } finally {
    database.close();
  }
  store.syncSearchIndex?.();
  (await projectionSettler(repositoryRoot))(store);
}

/**
 * What the generated database holds that a bench reads: the projects, two file paths, and per project the ids the
 * generator names (`knowledge<n>`, `page<n>`, `pageSlug<n>`).
 * @typedef {{ projects: Array<{ id: string, root: string, name: string }>, hotPath: string, coldPath: string, coldProjectIndex: number, sessionIds?: string[], newestSessionIds?: string[], wideSessionId?: string, [named: string]: unknown }} ScaleRefs
 */

/**
 * One date of a project, asked for in two calendars: every request of the first failed, and then as many of the second
 * were completed. Only the last failed one waits, and to find that no later one answers it must not read the second
 * calendar's requests once for each of the first's: one statement does it, so the attention case's `vmSteps` are what
 * shows it, not its executions or rows. A build whose requests carry no calendar (the equivalence base) cannot be asked
 * for two, so its file gets none of them.
 */
function addRequestsOfTwoCalendars(database, projectId, count) {
  const calendars = database.prepare(
    "SELECT 1 FROM pragma_table_info('report_synthesis_requests') WHERE name = 'calendar_key'",
  );
  if (!calendars.get()) return;
  const add = database.prepare(
    `INSERT INTO report_synthesis_requests (id, idempotency_key, scope_type, project_id, period, range_from, range_to,
       status, requested_at, completed_at, source_session_ids_json, calendar_json, calendar_key)
     VALUES (?1, ?1, 'project', ?2, 'day', ?3, ?3, ?4, ?5, ?5, '[]', '{}', ?6)`,
  );
  for (const [calendar, status] of ["failed", "completed"].entries())
    for (let request = 0; request < count; request += 1) {
      const at = new Date(START_MS + (calendar * count + request) * 1_000).toISOString();
      add.run(`rsr-2-${calendar}-${request}`, projectId, at.slice(0, 10), status, at, `synthetic-${calendar}`);
    }
}

/**
 * What the copying functions below share: the open database, the tier's numbers, the two random generators (in the order
 * the rows are written, which fixes the data), the projects, the ids of each project's copied Sessions, the batches
 * (`writes.written` ends each unit) and the separator the copied Sessions' paths are stored with.
 * @typedef {{ database: DatabaseSync, spec: (typeof TIERS)[string], random: () => number, wideRandom: () => number, projects: ScaleRefs["projects"], refs: ScaleRefs, sessionIdsByProject: string[][], writes: ReturnType<typeof batchedWrites>, storedSeparator: "/" | "\\" }} Copy
 */

/**
 * The projects, each with one Session, Knowledge and page written by the store itself: the rows the others are copied of.
 * @returns {ScaleRefs["projects"]}
 */
function seedProjects({ store, databasePath, directory, spec, random }) {
  const projects = [];
  // Every project root has the same length (project-9 and project-10 differ by a digit), padded with "-", which sorts
  // below every digit, so the roots keep their order (red team gates round 4, L5).
  const digits = String(spec.projects - 1).length;
  for (let index = 0; index < spec.projects; index += 1) {
    const root = join(directory, `project-${index}`.padEnd("project-".length + digits, "-"));
    mkdirSync(root, { recursive: true });
    const project = store.addProject(`Synthetic project ${index}`, root);
    store.updateProject(project.id, { status: "tracked" });
    const templateFiles = drawPaths(random, spec.files);
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `template-${index}`,
      title: `Template session ${index}`,
      summary: "Synthetic template Session.",
      completedAt: TEMPLATE_COMPLETED_AT,
      workSummary: {
        outcomes: ["Synthetic outcome"],
        scope: ["src"],
        decisions: [{ text: "Synthetic Agent decision", origin: "agent_autonomous" }],
        verification: ["pnpm test passed"],
        nextSteps: ["Synthetic pending step"],
      },
      changedFiles: templateFiles,
      verification: { status: "passed", summary: "synthetic" },
      events: Array.from({ length: spec.events }, (_, event) => ({
        type: event % 3 === 0 ? "closing" : "execution",
        summary: `Synthetic event ${event}`,
        occurredAt: TEMPLATE_COMPLETED_AT,
      })),
    });
    if (finalized.outcome !== "finalized") throw new Error(`Could not seed project ${index}`);
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `template-knowledge-${index}`,
        kind: "gotcha",
        title: `Template knowledge ${index}`,
        body: "Synthetic knowledge body.",
        appliesTo: [templateFiles[0]],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(`Could not seed Knowledge for project ${index}`);
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
    const saved = store.saveKnowledgePage({
      projectRoot: root,
      slug: "architecture",
      idempotencyKey: `template-page-${index}`,
      sections: [
        { heading: "Synthetic", content: "Synthetic page content.", sourceSessionIds: [finalized.session.id] },
      ],
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(`Could not seed a page for project ${index}`);
    pageReadAtSave(databasePath, saved.page.id);
    if (index === 0)
      store.recordAgentRead({ tool: "work_recall", projectId: project.id, result: { outcome: "recall" } });
    projects.push({ id: project.id, root, name: `Synthetic project ${index}` });
  }
  return projects;
}

/**
 * The Sessions of every project with their events and decisions.
 * @param {Copy} copy
 */
function copySessions({ database, spec, random, wideRandom, projects, sessionIdsByProject, writes, storedSeparator }) {
  const sessionCounts = skewedCounts(spec.sessions, spec.largestSessions, spec.projects);
  let receiptRevision = 10;
  projects.forEach((project, projectIndex) => {
    const sessionTemplate = templateRow(
      database,
      "SELECT * FROM sessions WHERE project_id = ? ORDER BY completed_at LIMIT 1",
      project.id,
    );
    const events = database
      .prepare("SELECT * FROM work_events WHERE session_id = ? ORDER BY id")
      .all(sessionTemplate.id);
    const decision = templateRow(database, "SELECT * FROM session_decisions WHERE session_id = ?", sessionTemplate.id);
    const addSession = copier(database, "sessions", sessionTemplate);
    const addEvent = copier(database, "work_events", events[0] ?? {});
    const addDecision = copier(database, "session_decisions", decision);
    const count = sessionCounts[projectIndex];
    const ids = [];
    let previousCompleted = START_MS;
    for (let index = 0; index < count; index += 1) {
      const id = `s-${projectIndex}-${index}`;
      ids.push(id);
      const tied = index % 100 === 7 && index > 0;
      const completedMs = tied
        ? previousCompleted
        : START_MS + Math.floor((SPAN_MS * (index + 1)) / (count + 1)) + projectIndex * 1000;
      previousCompleted = completedMs;
      const completedAt = new Date(completedMs).toISOString();
      const wide = projectIndex === 0 && index === 0;
      const indexes = drawIndexes(random, spec.files);
      // The wide Session draws the same paths as any Session and its extra ones from its own generator, so the shared
      // generator advances as it would without it and every other row is the same at every width.
      const files = (
        wide && spec.wideFiles > spec.files
          ? [...indexes, ...drawIndexes(wideRandom, spec.wideFiles - spec.files, indexes)]
          : indexes
      ).map(pathAt);
      if (projectIndex === 0 && index === 0) files[0] = COLD_PATH;
      const stored = files.map((path) => path.replaceAll("/", storedSeparator));
      const topic = TOPICS[(index + projectIndex) % TOPICS.length];
      addSession({
        id,
        idempotency_key: id,
        title: `Synthetic session ${index} ${topic}`,
        summary: `Completed synthetic task ${index} about ${topic}.`,
        completed_at: completedAt,
        created_at: completedAt,
        updated_at: completedAt,
        content_updated_at: completedAt,
        receipt_revision: ++receiptRevision,
        changed_files_json: JSON.stringify(stored),
        changed_files_provenance_json: JSON.stringify(stored.map((path) => ({ path, sources: ["agent"] }))),
      });
      const eventCount = wide ? spec.wideEvents : spec.events;
      for (let eventIndex = 0; eventIndex < eventCount; eventIndex += 1) {
        addEvent({
          ...events[eventIndex % spec.events],
          id: `e-${projectIndex}-${index}-${eventIndex}`,
          session_id: id,
          occurred_at: completedAt,
        });
      }
      if (index % 10 === 0) {
        addDecision({
          id: `d-${projectIndex}-${index}`,
          session_id: id,
          project_id: project.id,
          text: `Synthetic decision ${index}`,
          position: 0,
        });
      }
      writes.written();
    }
    sessionIdsByProject.push(ids);
  });
}

/**
 * The Knowledge of every project, and the audit rows of the first one's oldest.
 * @param {Copy} copy
 */
function copyKnowledge({ database, spec, random, projects, refs, sessionIdsByProject, writes }) {
  const knowledgeCounts = skewedCounts(spec.knowledge, spec.largestKnowledge, spec.projects);
  projects.forEach((project, projectIndex) => {
    const knowledgeTemplate = templateRow(
      database,
      "SELECT * FROM knowledge WHERE project_id = ? AND idempotency_key LIKE 'template-knowledge-%'",
      project.id,
    );
    const addKnowledge = copier(database, "knowledge", knowledgeTemplate);
    const ids = sessionIdsByProject[projectIndex];
    for (let index = 0; index < knowledgeCounts[projectIndex]; index += 1) {
      const id = `k-${projectIndex}-${index}`;
      const at = new Date(
        START_MS + Math.floor((SPAN_MS * (index + 1)) / (knowledgeCounts[projectIndex] + 1)),
      ).toISOString();
      const hot = pathAt(Math.floor(PATH_COUNT * random() ** 3));
      addKnowledge({
        id,
        idempotency_key: id,
        title: `Synthetic ${TOPICS[index % TOPICS.length]} rule ${index}`,
        body: `Synthetic knowledge body ${index} about ${TOPICS[index % TOPICS.length]}.`,
        created_at: at,
        updated_at: at,
        applies_to_json: JSON.stringify(index % 4 === 0 ? [`src/area-${index % AREAS}/**`] : [hot]),
        session_id: index % 3 === 0 && ids.length > 0 ? ids[index % ids.length] : null,
      });
      writes.written();
    }
    refs[`knowledge${projectIndex}`] = `k-${projectIndex}-0`;
  });
  const auditTemplate = database.prepare("SELECT * FROM knowledge_audit LIMIT 1").get();
  if (auditTemplate) {
    const addAudit = copier(database, "knowledge_audit", withoutStamps(auditTemplate));
    for (let index = 0; index < 150; index += 1) {
      addAudit({ id: `audit-0-${index}`, knowledge_id: "k-0-0", project_id: projects[0].id });
    }
  }
}

/**
 * The feedback on the Knowledge, about 60 rows per project.
 * @param {Copy} copy
 */
function copyFeedback({ database, spec, projects, sessionIdsByProject, writes }) {
  const knowledgeCounts = skewedCounts(spec.knowledge, spec.largestKnowledge, spec.projects);
  const feedbackKinds = ["applied", "contradicted", "manual_confirm"];
  const addFeedback = copier(database, "knowledge_feedback", {
    id: "",
    knowledge_id: "",
    project_id: "",
    session_id: null,
    kind: "applied",
    occurred_at: "",
  });
  projects.forEach((project, projectIndex) => {
    const ids = sessionIdsByProject[projectIndex];
    const stride = Math.max(1, Math.floor(knowledgeCounts[projectIndex] / 60));
    for (let index = 0; index < knowledgeCounts[projectIndex]; index += stride) {
      const kind = feedbackKinds[(index / stride) % feedbackKinds.length];
      addFeedback({
        id: `kf-${projectIndex}-${index}`,
        knowledge_id: `k-${projectIndex}-${index}`,
        project_id: project.id,
        session_id: kind === "manual_confirm" ? null : ids[index % ids.length],
        kind,
        occurred_at: new Date(START_MS + (index + 1) * 3600_000).toISOString(),
      });
      writes.written();
    }
  });
}

/**
 * The evidence of every fifth Session, and the Sessions that are voided.
 * @param {Copy} copy
 */
function copyEvidence({ database, projects, sessionIdsByProject, writes }) {
  const addEvidence = copier(database, "evidence", {
    id: "",
    session_id: "",
    project_id: "",
    kind: "commit",
    reference: "",
    summary: "Synthetic evidence",
    captured_at: "",
    voided_at: null,
    void_reason: null,
    state_changed_at: null,
  });
  projects.forEach((project, projectIndex) => {
    const ids = sessionIdsByProject[projectIndex];
    for (let index = 0; index < ids.length; index += 5) {
      addEvidence({
        id: `ev-${projectIndex}-${index}`,
        session_id: ids[index],
        project_id: project.id,
        kind: index % 10 === 0 ? "commit" : "test",
        reference: `synthetic-ref-${projectIndex}-${index}`,
        captured_at: new Date(START_MS + (index + 1) * 60_000).toISOString(),
      });
      writes.written();
    }
    // Voided Sessions stay in the table and must be filtered out of every read.
    for (let index = 3; index < ids.length - 1; index += 50) {
      if (index === Math.floor(ids.length / 2)) continue;
      database
        .prepare("UPDATE sessions SET voided_at = ?, void_reason = 'synthetic' WHERE id = ?")
        .run(new Date(START_MS + SPAN_MS).toISOString(), ids[index]);
      writes.written();
    }
  });
}

/**
 * The Knowledge pages with their versions.
 * @param {Copy} copy
 */
function copyPages({ database, spec, projects, refs, sessionIdsByProject, writes }) {
  const pageCounts = skewedCounts(spec.pages, Math.max(1, Math.floor(spec.pages * 0.2)), spec.projects);
  projects.forEach((project, projectIndex) => {
    const pageTemplate = templateRow(database, "SELECT * FROM knowledge_pages WHERE project_id = ?", project.id);
    const versionTemplate = templateRow(
      database,
      "SELECT * FROM knowledge_page_versions WHERE page_id = ?",
      pageTemplate.id,
    );
    const addPage = copier(database, "knowledge_pages", pageTemplate);
    const addVersion = copier(database, "knowledge_page_versions", versionTemplate);
    const sections = JSON.stringify(
      Array.from({ length: 3 }, (_, section) => ({
        heading: `Synthetic section ${section}`,
        content: "Synthetic page content used to size version history. ".repeat(4),
        sourceSessionIds: [sessionIdsByProject[projectIndex][0]],
      })),
    );
    for (let page = 0; page < pageCounts[projectIndex]; page += 1) {
      const pageId = `pg-${projectIndex}-${page}`;
      addPage({ id: pageId, slug: `page-${page}`, version: spec.versions, sections_json: sections });
      for (let version = 1; version <= spec.versions; version += 1) {
        addVersion({
          id: `pv-${projectIndex}-${page}-${version}`,
          page_id: pageId,
          project_id: project.id,
          version,
          sections_json: sections,
          idempotency_key: null,
          created_at: new Date(START_MS + version * 3600_000).toISOString(),
        });
      }
      writes.written();
    }
    refs[`page${projectIndex}`] = `pg-${projectIndex}-0`;
    refs[`pageSlug${projectIndex}`] = "page-0";
  });
}

/**
 * The outstanding items with the events of each.
 * @param {Copy} copy
 */
function copyOutstandingItems({ database, spec, projects, sessionIdsByProject, writes }) {
  const outstandingTemplate = templateRow(database, "SELECT * FROM outstanding_items LIMIT 1");
  const addItem = copier(database, "outstanding_items", outstandingTemplate);
  const eventTemplate = database.prepare("SELECT * FROM outstanding_item_events LIMIT 1").get();
  const addItemEvent = eventTemplate ? copier(database, "outstanding_item_events", { ...eventTemplate }) : undefined;
  const itemCounts = skewedCounts(spec.outstanding, Math.floor(spec.outstanding * 0.2), spec.projects);
  projects.forEach((project, projectIndex) => {
    const ids = sessionIdsByProject[projectIndex];
    const at = (index) => new Date(START_MS + Math.floor((SPAN_MS * (index + 1)) / (ids.length + 1))).toISOString();
    for (let item = 0; item < itemCounts[projectIndex]; item += 1) {
      const sessionIndex = Math.floor((item * ids.length) / itemCounts[projectIndex]);
      const id = `oi-${projectIndex}-${item}`;
      const status = item % 5 === 0 ? "completed" : "pending";
      addItem({
        id,
        source_session_id: ids[sessionIndex],
        project_id: project.id,
        position: 0,
        text: `Synthetic pending step ${item} for ${TOPICS[item % TOPICS.length]}`,
        status,
        created_at: at(sessionIndex),
        updated_at: at(sessionIndex),
      });
      addItemEvent?.({
        id: `oie-${projectIndex}-${item}`,
        item_id: id,
        project_id: project.id,
        // Listed by its own Session: an event names no Session of another project, and an export refuses one that does.
        actor_session_id: ids[sessionIndex],
        created_at: at(sessionIndex),
      });
      // A completed item was completed by a later Session, as in a real file: the Agent transitions fill the actor
      // index (idx_outstanding_item_events_actor), so a finalize's range on it ends on a following key at every
      // tier (a range that ends the index runs one VM step fewer).
      if (status === "completed") {
        const actorIndex = Math.min(sessionIndex + 1, ids.length - 1);
        addItemEvent?.({
          id: `oie-${projectIndex}-${item}-done`,
          item_id: id,
          project_id: project.id,
          from_status: "pending",
          to_status: "completed",
          actor_session_id: ids[actorIndex],
          created_at: at(actorIndex),
        });
      }
      writes.written();
    }
  });
}

/**
 * The requests an Agent has answered, which the request lists page through.
 * @param {Copy} copy
 */
function addCompletedRequests({ database, spec, projects, writes }) {
  // Completed cleanup requests of the largest project, spread over the span: a cursor page of its request list has
  // the whole history behind it, as an Agent's next page does in a real file, and a finalize there (the write gate)
  // has them beside the open request its held-item checks read.
  const addCleanupRequest = database.prepare(
    `INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
       VALUES (?, ?, ?, 'completed', ?, ?, 0)`,
  );
  for (let request = 0; request < spec.cleanupRequests; request += 1) {
    const at = new Date(START_MS + Math.floor((SPAN_MS * (request + 1)) / (spec.cleanupRequests + 1)));
    const id = `ocr-0-${request}`;
    addCleanupRequest.run(id, projects[0].id, id, at.toISOString(), at.toISOString());
    writes.written();
  }
  // Completed report synthesis and metadata backfill requests of the second project, spread over the span the same
  // way: a cursor page of either request list has the whole history behind it (#699 card 4).
  const addSynthesisRequest = database.prepare(
    `INSERT INTO report_synthesis_requests (id, idempotency_key, scope_type, project_id, period, range_from, range_to,
         status, requested_at, completed_at, source_session_ids_json)
       VALUES (?, ?, 'project', ?, 'day', ?, ?, 'completed', ?, ?, '[]')`,
  );
  const addBackfillRequest = database.prepare(
    `INSERT INTO metadata_backfill_requests (id, idempotency_key, scope_type, project_id, status, requested_at,
         completed_at, source_session_ids_json)
       VALUES (?, ?, 'project', ?, 'completed', ?, ?, '[]')`,
  );
  for (let request = 0; request < spec.agentRequests; request += 1) {
    const at = new Date(START_MS + Math.floor((SPAN_MS * (request + 1)) / (spec.agentRequests + 1))).toISOString();
    const day = at.slice(0, 10);
    addSynthesisRequest.run(`rsr-1-${request}`, `rsr-1-${request}`, projects[1].id, day, day, at, at);
    addBackfillRequest.run(`mbr-1-${request}`, `mbr-1-${request}`, projects[1].id, at, at);
    writes.written();
  }
  addRequestsOfTwoCalendars(database, projects[2].id, spec.agentRequests);
}

/**
 * The links between Sessions next to each other.
 * @param {Copy} copy
 */
function copyLinks({ database, spec, projects, sessionIdsByProject, writes }) {
  const linkTemplate = {
    id: "",
    session_id: "",
    related_session_id: "",
    relation: "continues",
    source: "agent",
    created_at: "",
  };
  const addLink = copier(database, "session_links", linkTemplate);
  const linkCounts = skewedCounts(spec.links, Math.floor(spec.links * 0.2), spec.projects);
  projects.forEach((project, projectIndex) => {
    const ids = sessionIdsByProject[projectIndex];
    for (let link = 0; link < linkCounts[projectIndex] && link + 1 < ids.length; link += 1) {
      addLink({
        id: `sl-${projectIndex}-${link}`,
        session_id: ids[link + 1],
        related_session_id: ids[link],
        relation: link % 2 === 0 ? "continues" : "related",
        created_at: new Date(START_MS).toISOString(),
      });
      writes.written();
    }
  });
}

/**
 * The Knowledge candidates, in one completed request per project.
 * @param {Copy} copy
 */
function copyCandidates({ database, spec, projects, sessionIdsByProject, writes }) {
  const addRequest = copier(database, "knowledge_candidate_requests", {
    id: "",
    project_id: "",
    status: "completed",
    requested_at: "",
    started_at: null,
    completed_at: "",
    failure_reason: null,
    source_session_ids_json: "[]",
    candidate_count: 0,
  });
  const addCandidate = copier(database, "knowledge_candidates", {
    id: "",
    request_id: "",
    project_id: "",
    session_id: null,
    kind: "pattern",
    title: "",
    body: "",
    tags_json: "[]",
    references_json: "[]",
    applies_to_json: "[]",
    rationale: "Synthetic rationale",
    status: "proposed",
    knowledge_id: null,
    created_at: "",
    decided_at: null,
    overlaps_json: null,
    reviewed_by: null,
    review_reason: null,
    review_request_id: null,
  });
  // The largest project holds more candidates than any fixed read window, so every tier fills the windows the same way.
  const candidateTotal = Math.max(400, Math.floor(spec.knowledge / 10));
  const candidateCounts = skewedCounts(candidateTotal, 300, spec.projects);
  projects.forEach((project, projectIndex) => {
    const requestId = `cr-${projectIndex}`;
    const at = new Date(START_MS + SPAN_MS - 3600_000).toISOString();
    addRequest({
      id: requestId,
      project_id: project.id,
      requested_at: at,
      completed_at: at,
      candidate_count: candidateCounts[projectIndex],
    });
    for (let index = 0; index < candidateCounts[projectIndex]; index += 1) {
      const status = index % 3 === 0 ? "rejected" : "proposed";
      const stamp = new Date(START_MS + SPAN_MS - 3600_000 + index * 1000).toISOString();
      addCandidate({
        id: `kc-${projectIndex}-${index}`,
        request_id: requestId,
        project_id: project.id,
        session_id: sessionIdsByProject[projectIndex][index % sessionIdsByProject[projectIndex].length],
        title: `Synthetic candidate ${index} ${TOPICS[index % TOPICS.length]}`,
        body: `Synthetic candidate body ${index}.`,
        status,
        created_at: stamp,
        decided_at: status === "proposed" ? null : stamp,
      });
      writes.written();
    }
  });
}

/**
 * The audit rows of the Agents' reads.
 * @param {Copy} copy
 */
function copyAgentReads({ database, spec, projects, writes }) {
  const auditRow = database.prepare("SELECT * FROM agent_read_audit LIMIT 1").get();
  if (auditRow) {
    const addRead = copier(database, "agent_read_audit", { ...auditRow });
    for (let read = 0; read < spec.agentReads; read += 1) {
      addRead({
        id: `ar-${read}`,
        created_at: new Date(START_MS + SPAN_MS - read * 60_000).toISOString(),
        project_id: projects[read % Math.min(3, projects.length)].id,
      });
      writes.written();
    }
  }
}

/**
 * `voidEvents`: the void history of the voided Sessions, which no read of a page's sources may pass.
 *
 * A file of any size (`specOfTier`) is written the same way: `batchBytes` splits the same rows into more transactions
 * (`batchedWrites`), `storedSeparator` is the one the copied Sessions' paths are stored with, and `extra` adds a bench's
 * own rows last.
 * @param {{ tier: string | number, directory: string, repositoryRoot: string, voidEvents?: number, batchBytes?: number, storedSeparator?: "/" | "\\", extra?: (copy: Copy) => void, log?: (message: string) => void }} options
 * @returns {Promise<{ store: import("../../src/index.js").WorkIntelligenceStore, databasePath: string, spec: (typeof TIERS)[string], refs: ScaleRefs, stats: Record<string, number> }>}
 */
export async function generateScaleDatabase({
  tier,
  directory,
  repositoryRoot,
  voidEvents = 0,
  batchBytes,
  storedSeparator = "/",
  extra = () => {},
  log = () => {},
}) {
  const spec = specOfTier(tier);
  const { WorkIntelligenceStore } = await import(
    pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href
  );
  mkdirSync(directory, { recursive: true });
  const databasePath = join(directory, `scale-${tier}.sqlite`);
  const started = performance.now();
  const random = mulberry32(SCALE_SEED);
  const store = new WorkIntelligenceStore(databasePath);
  const projects = seedProjects({ store, databasePath, directory, spec, random });
  store.close();
  const logged = (done) => log(`${done} (${((performance.now() - started) / 1000).toFixed(1)} s)`);
  logged("templates seeded");

  const database = new DatabaseSync(databasePath);
  database.exec("PRAGMA synchronous = OFF");
  /** @type {ScaleRefs} */
  const refs = { projects, hotPath: pathAt(0), coldPath: COLD_PATH, coldProjectIndex: 0 };
  /** @type {Copy} */
  const copy = {
    database,
    spec,
    random,
    wideRandom: mulberry32(SCALE_SEED + 1),
    projects,
    refs,
    sessionIdsByProject: [],
    writes: batchedWrites({ database, databasePath, batchBytes }),
    storedSeparator,
  };
  const parts = [
    { done: "sessions and events copied", copies: [copySessions] },
    {
      done: "Knowledge copied",
      copies: [copyKnowledge, copyFeedback, copyEvidence, () => addVoidHistory(database, voidEvents)],
    },
    { done: "pages copied", copies: [copyPages] },
    {
      done: "items, links and reads copied",
      copies: [copyOutstandingItems, addCompletedRequests, copyLinks, copyCandidates, copyAgentReads, extra],
    },
  ];
  try {
    for (const { done, copies } of parts) {
      copy.writes.begin();
      for (const copyRows of copies) copyRows(copy);
      copy.writes.commit();
      logged(done);
    }
    const ids = copy.sessionIdsByProject;
    refs.sessionIds = ids.map((of) => of[Math.floor(of.length / 2)]);
    refs.newestSessionIds = ids.map((of) => of[of.length - 1]);
    refs.wideSessionId = ids[0][0];
  } finally {
    database.close();
  }
  const generationMs = performance.now() - started;

  const drainStarted = performance.now();
  const reopened = new WorkIntelligenceStore(databasePath);
  // An older build (an equivalence base) indexes search by itself; this build through the projections.
  reopened.syncSearchIndex?.();
  (await projectionSettler(repositoryRoot))(reopened);
  const searchDrainMs = performance.now() - drainStarted;
  // An older build also indexes related work, at the first read of each project.
  const relatedStarted = performance.now();
  for (const sessionId of refs.sessionIds) reopened.getRelatedWork(sessionId);
  const relatedDrainMs = performance.now() - relatedStarted;
  return {
    store: reopened,
    databasePath,
    spec,
    refs,
    stats: {
      generationMs,
      searchDrainMs,
      relatedDrainMs,
      drainMs: searchDrainMs + relatedDrainMs,
      fileBytes: statSync(databasePath).size,
      ...copy.writes.stats,
    },
  };
}
