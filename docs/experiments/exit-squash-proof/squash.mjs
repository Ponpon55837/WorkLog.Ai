// The prototype: migrations 47 to 75 as one, given the helpers of schema-migrations.js the real one would keep. It runs
// as the `before` step, so it is one function to read. No product code imports it.
//
// The order is forced by five facts (README, table B):
//   1. what orders rows by the old text of a time (47, 48, 53, 54, 56) comes before the respelling (57);
//   2. what orders or compares respelled times (64, 65, 72, 74, 75) comes after it;
//   3. the stored hashes are read around the respelling through reads that name indexes, so EARLY_INDEXES exist by then;
//   4. a row numbered in 55 takes the counter as the steps before it left it, so the bases are the running sums below;
//   5. the rewrites whose rows are stamped or marked one by one (61, 73, 74, 75) run under the final triggers.
// Every other rewrite runs with all triggers off, and the counter is moved by the number of rows it wrote.

/** Columns in the order the stepwise upgrade leaves them in, except those of the report tables that need the open requests closed first. */
const COLUMNS = `
  ALTER TABLE knowledge_audit ADD COLUMN sequence INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE knowledge_audit ADD COLUMN walk_seq INTEGER;
  ALTER TABLE session_decisions ADD COLUMN retired_at TEXT;
  ALTER TABLE knowledge_feedback ADD COLUMN reversed_at TEXT;
  ALTER TABLE knowledge_feedback ADD COLUMN walk_seq INTEGER;
  ALTER TABLE session_links ADD COLUMN removed_at TEXT;
  ALTER TABLE session_links ADD COLUMN changed_at TEXT;
  ALTER TABLE session_links ADD COLUMN walk_seq INTEGER;
  ALTER TABLE agent_review_request_items ADD COLUMN decision_sequence INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agent_review_request_items ADD COLUMN walk_seq INTEGER;
  ALTER TABLE knowledge ADD COLUMN change_seq INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE knowledge ADD COLUMN walk_seq INTEGER;
  ALTER TABLE knowledge_candidates ADD COLUMN walk_seq INTEGER;
  ALTER TABLE evidence ADD COLUMN walk_seq INTEGER;
  ALTER TABLE sessions ADD COLUMN walk_seq INTEGER;
  ALTER TABLE sessions ADD COLUMN change_seq INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN checkout TEXT CHECK (
        checkout IS NULL OR (
          (checkout = 'main'
           OR (substr(checkout, 1, 7) = 'linked:' AND length(checkout) BETWEEN 8 AND 262
               AND instr(checkout, '/') = 0 AND instr(checkout, char(92)) = 0))
          AND (commit_sha IS NULL
               OR (length(commit_sha) IN (40, 64) AND commit_sha NOT GLOB '*[^0-9a-f]*'))
        ));
  ALTER TABLE sessions ADD COLUMN request_fingerprint TEXT;
  ALTER TABLE projects ADD COLUMN follow_worktrees INTEGER NOT NULL DEFAULT 0
          CHECK (follow_worktrees IN (0, 1));
  ALTER TABLE projects ADD COLUMN git_checkout_root TEXT
        CHECK (git_checkout_root IS NULL OR git_checkout_root <> '');
  ALTER TABLE work_events ADD COLUMN origin TEXT DEFAULT 'unverified' CHECK (origin IS NULL OR origin IN ('server', 'unverified'));
  ALTER TABLE knowledge_page_versions ADD COLUMN walk_seq INTEGER;
  ALTER TABLE knowledge_page_versions ADD COLUMN read_from_completed_at TEXT;
  ALTER TABLE knowledge_page_versions ADD COLUMN read_from_session_id TEXT;
  ALTER TABLE knowledge_pages ADD COLUMN review_basis_json TEXT;
  ALTER TABLE outstanding_items ADD COLUMN walk_seq INTEGER;
  ALTER TABLE outstanding_items ADD COLUMN retired_at TEXT;
  ALTER TABLE outstanding_cleanup_requests ADD COLUMN walk_seq INTEGER;
  ALTER TABLE metadata_backfill_requests ADD COLUMN walk_seq INTEGER;
  ALTER TABLE schema_migrations ADD COLUMN report TEXT;
  ALTER TABLE report_synthesis_requests ADD COLUMN time_zone TEXT;
  ALTER TABLE report_synthesis_requests ADD COLUMN calendar_json TEXT;
`;

/** Indexes of schema 46 that are gone or have another form at 75. */
const REPLACED_INDEXES = [
  "idx_knowledge_feedback_knowledge",
  "idx_knowledge_audit_knowledge_occurred",
  "idx_knowledge_candidates_project_status",
  "idx_knowledge_candidates_reviewed_by",
  "idx_sessions_completed",
  "idx_sessions_project_completed",
  "idx_sessions_live_project",
  "idx_search_paths_basename",
  "idx_outstanding_cleanup_requests_date",
  "idx_metadata_backfill_requests_scope",
];

/**
 * The indexes that 47 to 56 leave, in their last form and each table's order. All of them come before the respelling:
 * the stored hashes are read around it through queries that name their index (INDEXED BY, NAMED_READ_INDEXES), and which
 * of them a file needs depends on its rows, so a file without such rows upgrades well without them.
 */
const EARLY_INDEXES = `
  CREATE INDEX idx_agent_review_items_effective
        ON agent_review_request_items(project_id, item_kind, item_id, decided_at DESC, decision_sequence DESC, id DESC)
        WHERE outcome = 'applied' AND overturned_at IS NULL;
  CREATE UNIQUE INDEX ux_agent_review_request_items_walk_seq ON agent_review_request_items(walk_seq);
  CREATE INDEX idx_agent_review_items_project_kind_decided ON agent_review_request_items(project_id, item_kind, decided_at DESC, walk_seq DESC);
  CREATE UNIQUE INDEX ux_knowledge_candidates_walk_seq ON knowledge_candidates(walk_seq);
  CREATE INDEX idx_knowledge_candidates_project_status ON knowledge_candidates(project_id, status, created_at DESC, walk_seq DESC);
  CREATE UNIQUE INDEX ux_knowledge_feedback_walk_seq ON knowledge_feedback(walk_seq);
  CREATE INDEX idx_knowledge_feedback_knowledge_occurred_walk ON knowledge_feedback(knowledge_id, occurred_at DESC, walk_seq DESC);
  CREATE UNIQUE INDEX ux_knowledge_walk_seq ON knowledge(walk_seq);
  CREATE INDEX idx_knowledge_project_created_walk ON knowledge(project_id, created_at DESC, walk_seq DESC);
  CREATE INDEX idx_knowledge_project_superseding ON knowledge(project_id, created_at DESC, walk_seq DESC)
        WHERE supersedes_id IS NOT NULL;
  CREATE INDEX idx_knowledge_project_status_updated_walk ON knowledge(project_id, status, updated_at DESC, walk_seq DESC);
  CREATE INDEX idx_projects_status_updated ON projects(status, updated_at DESC, name);
  CREATE INDEX idx_projects_status_id ON projects(status, id);
  CREATE INDEX idx_sessions_agent_client_project ON sessions(agent_client, project_id, voided_at);
  CREATE UNIQUE INDEX ux_sessions_walk_seq ON sessions(walk_seq);
  CREATE INDEX idx_sessions_project_completed_walk ON sessions(project_id, completed_at DESC, walk_seq DESC);
  CREATE INDEX idx_sessions_project_walk ON sessions(project_id, walk_seq DESC);
  CREATE INDEX idx_sessions_project_voided_completed ON sessions(project_id, voided_at, completed_at DESC, walk_seq DESC);
  CREATE INDEX idx_sessions_completed ON sessions(completed_at DESC, walk_seq DESC);
  CREATE INDEX idx_agent_read_audit_client_project ON agent_read_audit(agent_client, project_id);
  CREATE UNIQUE INDEX ux_knowledge_audit_walk_seq ON knowledge_audit(walk_seq);
  CREATE INDEX idx_knowledge_audit_knowledge_occurred ON knowledge_audit(knowledge_id, occurred_at DESC, sequence DESC, walk_seq DESC);
  CREATE INDEX idx_knowledge_candidate_requests_processing ON knowledge_candidate_requests(started_at)
        WHERE status = 'processing';
  CREATE INDEX idx_knowledge_candidates_project_status_decided ON knowledge_candidates(project_id, status, decided_at DESC, walk_seq DESC);
  CREATE INDEX idx_knowledge_candidates_reviewed_by ON knowledge_candidates(project_id, reviewed_by, decided_at DESC, walk_seq DESC);
  CREATE INDEX idx_knowledge_feedback_project_occurred_walk ON knowledge_feedback(project_id, occurred_at DESC, walk_seq DESC);
  CREATE UNIQUE INDEX ux_knowledge_page_versions_walk_seq ON knowledge_page_versions(walk_seq);
  CREATE UNIQUE INDEX ux_outstanding_items_walk_seq ON outstanding_items(walk_seq);
  CREATE INDEX idx_outstanding_items_project_status_walk ON outstanding_items(project_id, status, walk_seq);
  CREATE INDEX idx_snapshots_session_captured ON raw_snapshots(session_id, captured_at);
  CREATE INDEX idx_report_summaries_group
          ON report_summaries(project_id, period, range_from, range_to, calendar_key, created_at DESC, id DESC);
  CREATE UNIQUE INDEX ux_session_links_walk_seq ON session_links(walk_seq);
  CREATE INDEX idx_session_links_from_walk ON session_links(session_id, relation, walk_seq) WHERE removed_at IS NULL;
  CREATE INDEX idx_session_links_to_walk ON session_links(related_session_id, relation, walk_seq)
        WHERE removed_at IS NULL;
`;

/** The indexes that 58 to 66 leave. */
const LATE_INDEXES = `
  CREATE INDEX idx_sessions_project_voided_walk ON sessions(project_id, walk_seq DESC) WHERE voided_at IS NOT NULL;
  CREATE INDEX idx_agent_review_items_overturned ON agent_review_request_items(project_id, item_kind, item_id)
        WHERE overturned_at IS NOT NULL;
  CREATE UNIQUE INDEX ux_evidence_walk_seq ON evidence(walk_seq);
  CREATE INDEX idx_evidence_session_live ON evidence(session_id, captured_at, walk_seq) WHERE voided_at IS NULL;
  CREATE INDEX idx_knowledge_session_active ON knowledge(session_id, updated_at DESC, walk_seq DESC)
        WHERE status = 'active';
  CREATE INDEX idx_knowledge_project_unattached ON knowledge(project_id, updated_at DESC, walk_seq DESC)
        WHERE status = 'active' AND session_id IS NULL;
  CREATE INDEX idx_knowledge_supersedes ON knowledge(supersedes_id) WHERE supersedes_id IS NOT NULL;
  CREATE INDEX idx_knowledge_feedback_session_occurred ON knowledge_feedback(session_id, occurred_at DESC)
        WHERE session_id IS NOT NULL;
  CREATE INDEX idx_knowledge_page_versions_list
      ON knowledge_page_versions(page_id, version DESC, walk_seq DESC, id, title, author, created_at);
  CREATE UNIQUE INDEX ux_metadata_backfill_requests_walk_seq ON metadata_backfill_requests(walk_seq);
  CREATE INDEX idx_metadata_backfill_requests_scope
        ON metadata_backfill_requests(project_id, status, requested_at DESC, walk_seq DESC);
  CREATE INDEX idx_outstanding_cleanup_evidence_session
        ON outstanding_cleanup_proposal_evidence(session_id, project_id);
  CREATE UNIQUE INDEX ux_outstanding_cleanup_requests_walk_seq ON outstanding_cleanup_requests(walk_seq);
  CREATE INDEX idx_outstanding_cleanup_requests_date
        ON outstanding_cleanup_requests(project_id, requested_at DESC, walk_seq DESC);
  CREATE INDEX idx_outstanding_item_events_actor ON outstanding_item_events(actor_session_id, to_status, created_at, id)
        WHERE source = 'agent' AND from_status = 'pending';
  CREATE UNIQUE INDEX ux_report_synthesis_requests_walk_seq ON report_synthesis_requests(walk_seq);
  CREATE INDEX idx_report_synthesis_requests_list
        ON report_synthesis_requests(project_id, status, requested_at DESC, walk_seq DESC);
  CREATE INDEX idx_search_paths_basename ON search_paths(basename, doc_type);
`;

/** Migration 48's repair, as it is there: a withdrawn manual confirmation put back as reversed. */
const WITHDRAWN_CONFIRMATIONS = `
  INSERT OR IGNORE INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at, reversed_at)
  SELECT a.id, a.knowledge_id, a.project_id, NULL, 'manual_confirm', a.occurred_at,
         COALESCE(
           (SELECT MIN(w.occurred_at) FROM knowledge_audit w
            WHERE w.knowledge_id = a.knowledge_id AND w.action = 'updated' AND w.occurred_at >= a.occurred_at
              AND w.id <> a.id AND json_valid(w.before_json) AND json_valid(w.after_json)
              AND json_extract(w.before_json, '$.lastConfirmedAt') = a.occurred_at
              AND COALESCE(json_extract(w.after_json, '$.lastConfirmedAt'), '') <> a.occurred_at),
           a.occurred_at)
  FROM knowledge_audit a
  JOIN knowledge k ON k.id = a.knowledge_id AND k.project_id = a.project_id
  WHERE a.action = 'updated' AND json_valid(a.after_json) AND json_valid(a.changed_fields_json)
    AND EXISTS (SELECT 1 FROM json_each(a.changed_fields_json) WHERE value = 'lastConfirmedAt')
    AND json_extract(a.after_json, '$.lastConfirmedAt') = a.occurred_at
    AND json_extract(a.after_json, '$.lastConfirmedSessionId') IS NULL
    AND (a.before_json IS NULL OR NOT json_valid(a.before_json)
         OR COALESCE(json_extract(a.before_json, '$.lastConfirmedAt'), '') <> a.occurred_at)
    AND k.last_confirmed_at IS NOT a.occurred_at
    AND NOT EXISTS (SELECT 1 FROM knowledge_feedback f WHERE f.id = a.id)`;

/** With the two list indexes, which are there when 56 reads the versions: its read names no order for equal keys. */
const REPLACEMENTS_TABLE = `
      CREATE TABLE report_summary_replacements (
        id TEXT NOT NULL PRIMARY KEY,
        replaced_id TEXT NOT NULL,
        replaced_by_id TEXT NOT NULL,
        project_id TEXT,
        period TEXT NOT NULL CHECK (period IN ('day', 'week', 'month', 'quarter', 'year', 'custom')),
        range_from TEXT NOT NULL,
        range_to TEXT NOT NULL,
        calendar_key TEXT,
        CHECK (typeof(replaced_id) = 'text' AND typeof(replaced_by_id) = 'text'
          AND id = json_array(replaced_id, replaced_by_id))
      );
      CREATE INDEX idx_report_summary_replacements_group
        ON report_summary_replacements(project_id, period, range_from, range_to, calendar_key);
      CREATE INDEX idx_report_summaries_project_created ON report_summaries(project_id, created_at DESC, id DESC);
      CREATE INDEX idx_report_summaries_created ON report_summaries(created_at DESC, id DESC);`;

/** Migration 72's positions. The counter is as it was after them there, so with the triggers off nothing is restored. */
const PAGE_POSITIONS = `
  UPDATE knowledge_pages SET covered_through_completed_at = COALESCE(sourced_through, '')
  WHERE version > 0 AND covered_through_completed_at IS NULL;
  UPDATE knowledge_pages SET covered_through_completed_at = s.completed_at, covered_through_session_id = s.id
  FROM sessions s WHERE s.id = knowledge_pages.checked_through_session_id AND s.project_id = knowledge_pages.project_id
    AND knowledge_pages.version > 0
    AND (covered_through_completed_at < s.completed_at
         OR (covered_through_completed_at = s.completed_at
             AND (covered_through_session_id IS NULL OR covered_through_session_id < s.id)));
  UPDATE knowledge_pages SET checked_through_session_id = NULL
  WHERE checked_through_session_id IS NOT NULL AND checked_through_session_id IS NOT covered_through_session_id;`;

/** Migration 74's requests, as they are there. */
const OPEN_REQUESTS = `
  UPDATE knowledge_candidate_requests
  SET status = 'completed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', c.latest, '-0.001 seconds'),
      failure_reason = NULL, candidate_count = c.results
  FROM (SELECT request_id, MAX(created_at) AS latest, COUNT(*) AS results FROM knowledge_candidates
        GROUP BY request_id) AS c
  WHERE c.request_id = knowledge_candidate_requests.id AND status <> 'completed' AND c.latest IS NOT NULL;
  UPDATE report_synthesis_requests
  SET status = 'completed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', c.latest, '-0.001 seconds'),
      failure_reason = NULL
  FROM (SELECT request_id, MAX(created_at) AS latest FROM report_summaries GROUP BY request_id) AS c
  WHERE c.request_id = report_synthesis_requests.id AND status <> 'completed' AND c.latest IS NOT NULL;
  UPDATE agent_review_requests
  SET status = 'completed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', i.latest, '-0.001 seconds'),
      failure_reason = NULL
  FROM (SELECT request_id, MAX(decided_at) AS latest FROM agent_review_request_items
        GROUP BY request_id HAVING COUNT(*) = COUNT(outcome)) AS i
  WHERE i.request_id = agent_review_requests.id AND status IN ('pending', 'processing', 'failed')
    AND i.latest IS NOT NULL;
  UPDATE agent_review_requests
  SET status = 'cancelled', failure_reason = '要審查的項目都已隨來源 Session 刪除，沒有留下任何審查結果。'
  WHERE status IN ('pending', 'processing', 'failed')
    AND NOT EXISTS (SELECT 1 FROM agent_review_request_items i WHERE i.request_id = agent_review_requests.id);
  UPDATE outstanding_cleanup_requests
  SET status = 'completed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', i.latest, '-0.001 seconds')
  FROM (SELECT ci.request_id, MAX(s.created_at) AS latest
        FROM outstanding_cleanup_request_items ci
        LEFT JOIN outstanding_cleanup_submissions s ON s.id = ci.examined_submission_id
        GROUP BY ci.request_id HAVING COUNT(*) = COUNT(ci.examined_submission_id)) AS i
  WHERE i.request_id = outstanding_cleanup_requests.id AND status IN ('pending', 'awaiting_review')
    AND i.latest IS NOT NULL;
  UPDATE outstanding_cleanup_requests SET status = 'cancelled'
  WHERE status IN ('pending', 'awaiting_review') AND NOT EXISTS (
    SELECT 1 FROM outstanding_cleanup_request_items i WHERE i.request_id = outstanding_cleanup_requests.id);
  UPDATE metadata_backfill_requests
  SET status = 'failed', completed_at = NULL, failure_reason = '同一範圍有多個進行中的請求，升級時只保留最新建立的一個。'
  WHERE id IN (
    SELECT id FROM (
      SELECT id, ROW_NUMBER() OVER (
          PARTITION BY COALESCE(project_id, 0) ORDER BY requested_at DESC, id DESC) AS place
      FROM metadata_backfill_requests WHERE status IN ('pending', 'processing'))
    WHERE place > 1);
  UPDATE knowledge_candidate_requests
  SET status = 'cancelled', completed_at = NULL, failure_reason = '同一範圍有多個進行中的請求，升級時只保留最新建立的一個。'
  WHERE id IN (
    SELECT id FROM (
      SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY requested_at DESC, id DESC) AS place
      FROM knowledge_candidate_requests WHERE status IN ('pending', 'processing', 'failed'))
    WHERE place > 1);
  CREATE UNIQUE INDEX idx_metadata_backfill_requests_open ON metadata_backfill_requests(COALESCE(project_id, 0))
        WHERE status IN ('pending', 'processing');
  CREATE UNIQUE INDEX idx_knowledge_candidate_requests_open ON knowledge_candidate_requests(project_id)
        WHERE status IN ('pending', 'processing', 'failed');`;

/** Migration 75's verdict times of overturned items. */
const OVERTURNED_TIMES = `
  UPDATE session_decisions SET reviewed_at = o.at
  FROM (SELECT item_id, MAX(overturned_at) AS at FROM agent_review_request_items
        WHERE item_kind = 'decision' AND overturned_at IS NOT NULL GROUP BY item_id) AS o
  WHERE session_decisions.id = o.item_id AND reviewed_at IS NULL;
  UPDATE knowledge_candidates SET decided_at = o.at
  FROM (SELECT item_id, MAX(overturned_at) AS at FROM agent_review_request_items
        WHERE item_kind = 'candidate' AND overturned_at IS NOT NULL GROUP BY item_id) AS o
  WHERE knowledge_candidates.id = o.item_id AND decided_at IS NULL;`;

const RELATED_WORK_TRIGGER = `
      CREATE TRIGGER trg_related_work_project_update AFTER UPDATE OF root_path,name ON projects
      WHEN OLD.name IS NOT NEW.name OR OLD.root_path IS NOT NEW.root_path BEGIN
        INSERT OR IGNORE INTO related_work_dirty SELECT id,project_id FROM sessions WHERE project_id=NEW.id;
      END;`;

const GRANT_TRIGGERS = `
      CREATE TRIGGER trg_projects_grant_root AFTER UPDATE OF root_path ON projects
        WHEN NEW.root_path IS NOT OLD.root_path AND (NEW.follow_worktrees <> 0 OR NEW.git_checkout_root IS NOT NULL) BEGIN
        UPDATE projects SET follow_worktrees = 0, git_checkout_root = NULL WHERE id = NEW.id;
      END;
      CREATE TRIGGER trg_projects_grant_checkout AFTER UPDATE OF git_checkout_root ON projects
        WHEN NEW.git_checkout_root IS NOT OLD.git_checkout_root AND NEW.follow_worktrees <> 0 BEGIN
        UPDATE projects SET follow_worktrees = 0 WHERE id = NEW.id;
      END;`;

/** Every table that ends stamped, in the order their triggers are made. */
const WALK = ["walk_seq"];
const WALK_AND_CHANGE = ["walk_seq", "change_seq"];
const STAMPED = [
  ["session_links", WALK],
  ["sessions", WALK_AND_CHANGE],
  ["knowledge", WALK_AND_CHANGE],
  ["knowledge_candidates", WALK],
  ["agent_review_request_items", WALK],
  ["knowledge_audit", WALK],
  ["knowledge_feedback", WALK],
  ["knowledge_page_versions", WALK],
  ["outstanding_items", WALK],
  ["evidence", WALK],
  ["outstanding_cleanup_requests", WALK],
  ["report_synthesis_requests", WALK],
  ["metadata_backfill_requests", WALK],
];

export function squashMigration(version, kept) {
  return { version, name: "release-1.8.0", sql: "", before: (db, context) => run(db, context, kept), after: report };
}

const reports = new WeakMap();
function report(db) {
  const found = reports.get(db);
  reports.delete(db);
  return found;
}

function run(db, context, kept) {
  const value = (sql) => Number(Object.values(db.prepare(sql).get())[0]);
  const write = (sql, ...parameters) => Number(db.prepare(sql).run(...parameters).changes);
  const rows = (table) => value(`SELECT COUNT(*) FROM ${table}`);

  // ---- All triggers off ----------------------------------------------------------------------------------------------
  const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY rowid").all();
  for (const { name } of triggers) db.exec(`DROP TRIGGER "${name}"`);
  for (const name of REPLACED_INDEXES) db.exec(`DROP INDEX IF EXISTS ${name}`);
  db.exec(COLUMNS);

  // ---- In the order of the old texts (47, 48, 53, 54, 55, 56, 59) ----------------------------------------------------
  let counter = value("SELECT data_revision FROM change_revisions WHERE singleton = 1");
  const audits = rows("knowledge_audit");
  counter += audits; // 47: every audit row got its sequence
  counter += value("SELECT COUNT(*) FROM knowledge_candidates WHERE status <> 'proposed' AND decided_at IS NULL"); // 47
  counter += write(WITHDRAWN_CONFIRMATIONS); // 48
  counter += rows("report_synthesis_requests"); // 50: a zone that 56 took away again
  counter += value("SELECT COUNT(*) FROM agent_review_request_items WHERE decided_at IS NOT NULL"); // 53
  /** Numbers a table's rows once, with whatever else those rows get, and moves the counter past them. */
  const number = (table, order, also = "", from = "") => {
    counter += write(
      `UPDATE OR ROLLBACK ${table} SET walk_seq = ? + numbered.n${also}
       FROM (SELECT rowid AS row_id, ROW_NUMBER() OVER (ORDER BY ${order}) AS n${from} FROM ${table}) AS numbered
       WHERE numbered.row_id = ${table}.rowid`,
      counter,
    );
  };
  number("session_links", "created_at, rowid");
  number("sessions", "id");
  number("knowledge", "id");
  number(
    "knowledge_candidates",
    "id",
    ", decided_at = CASE WHEN status <> 'proposed' AND decided_at IS NULL THEN created_at ELSE decided_at END",
  );
  number(
    "agent_review_request_items",
    "id",
    ", decision_sequence = CASE WHEN decided_at IS NULL THEN 0 ELSE numbered.decision END",
    `, ROW_NUMBER() OVER (PARTITION BY project_id, item_kind, item_id, decided_at IS NULL
                          ORDER BY decided_at, rowid) AS decision`,
  );
  number(
    "knowledge_audit",
    "id",
    ", sequence = numbered.step",
    ", ROW_NUMBER() OVER (PARTITION BY knowledge_id ORDER BY occurred_at, rowid) AS step",
  );
  number("knowledge_feedback", "id");
  number("knowledge_page_versions", "id");
  number("outstanding_items", "id");

  counter += rows("report_synthesis_requests"); // 56: every request row was written once
  const close = db.prepare("UPDATE report_synthesis_requests SET status = ?, failure_reason = ? WHERE id = ?");
  for (const row of db
    .prepare("SELECT id, status, failure_reason FROM report_synthesis_requests WHERE status IN ('pending', 'processing')")
    .all()) {
    const closed = kept.legacyReportRequest(row);
    close.run(closed.status, closed.failure_reason, row.id);
  }
  db.exec(`ALTER TABLE report_synthesis_requests ADD COLUMN calendar_key TEXT
        CHECK ((calendar_key IS NULL) = (calendar_json IS NULL)
          AND (calendar_key IS NOT NULL OR status NOT IN ('pending', 'processing')));
    ALTER TABLE report_synthesis_requests ADD COLUMN walk_seq INTEGER;
    ALTER TABLE report_summaries ADD COLUMN calendar_key TEXT;
    ${REPLACEMENTS_TABLE}`);
  counter += replacements(db, kept);
  // Dropped after that read, as in 56: with it gone the read would meet equal keys in another order.
  db.exec("DROP INDEX idx_report_summaries_current_scope; ALTER TABLE report_summaries DROP COLUMN is_current");
  number("evidence", "rowid"); // 59

  // ---- The respelling (57), and what reads respelled times without stamping a row (61's count, 64, 65, 72) -----------
  db.exec(EARLY_INDEXES);
  kept.beforeStoredTimes(db, context);
  const respelled = kept.afterStoredTimes(db);
  const cleared = value(`SELECT COUNT(*) FROM (${kept.FOREIGN_SESSION_CITATIONS_SQL})`);
  const atClearing = counter;
  counter += cleared; // 61, written below
  number("outstanding_cleanup_requests", "requested_at, id"); // 64
  number("report_synthesis_requests", "requested_at, id"); // 65
  number("metadata_backfill_requests", "requested_at, id"); // 65
  db.exec(PAGE_POSITIONS); // 72
  db.exec(LATE_INDEXES);

  // ---- The final triggers, once --------------------------------------------------------------------------------------
  db.exec(finalTriggers(db, triggers, kept));

  // ---- Row by row under the final triggers (61, 73, 74, 75) ----------------------------------------------------------
  const setCounter = db.prepare("UPDATE change_revisions SET data_revision = ? WHERE singleton = 1");
  setCounter.run(atClearing);
  write(`UPDATE knowledge
         SET session_id = cleared.session_id, last_confirmed_session_id = cleared.last_confirmed_session_id,
             last_confirmed_at = cleared.last_confirmed_at
         FROM (${kept.FOREIGN_SESSION_CITATIONS_SQL}) AS cleared
         WHERE knowledge.id = cleared.id`);
  setCounter.run(counter);
  db.exec(`
    ${kept.LIST_MEMBERSHIP_SQL}
    CREATE UNIQUE INDEX idx_outstanding_items_live_position
        ON outstanding_items(source_session_id, position) WHERE retired_at IS NULL;`);
  kept.addMissingListRows(db);
  db.exec(OPEN_REQUESTS);
  db.exec(OVERTURNED_TIMES);
  kept.archiveBehindSuperseding(db, context);
  reports.set(db, { ...respelled, knowledgeSessionCleared: cleared });
}

/** Migration 56's records of which version replaced which; the number of them. */
function replacements(db, kept) {
  const versions = db
    .prepare(
      `SELECT id, created_at, is_current, project_id, period, range_from, range_to, calendar_key
       FROM report_summaries ORDER BY project_id, period, range_from, range_to, calendar_key`,
    )
    .all();
  const insert = db.prepare(
    `INSERT INTO report_summary_replacements
       (id, replaced_id, replaced_by_id, project_id, period, range_from, range_to, calendar_key)
     VALUES (json_array(?, ?), ?, ?, ?, ?, ?, ?, ?)`,
  );
  let count = 0;
  for (const group of Map.groupBy(versions, (row) => JSON.stringify(kept.REPORT_GROUP_COLUMNS.map((name) => row[name]))).values())
    for (const { replaced_id: from, replaced_by_id: to } of kept.legacyReportReplacements(group)) {
      insert.run(from, to, from, to, ...kept.reportGroupParameters(group[0]));
      count += 1;
    }
  return count;
}

/**
 * Every trigger of schema 75, made once: the instant triggers, those of schema 46 that stay, and the generated stamps.
 * Two triggers of one table keep the order the stepwise upgrade leaves them in.
 */
function finalTriggers(db, before, kept) {
  const stamped = new Set(STAMPED.map(([table]) => table));
  const replaced = new Set([
    "trg_related_work_project_update",
    ...[...stamped].flatMap((table) => [`trg_data_revision_${table}_insert`, `trg_data_revision_${table}_update`]),
    ...["insert", "update", "delete"].map((event) => `trg_data_revision_void_audit_${event}`),
  ]);
  const stays = before.filter(({ name }) => !replaced.has(name)).map(({ sql }) => `${sql};`);
  // Two tables got a stored time later, and with it their instant triggers again: the items after the triggers that stay
  // (73), the page versions after their stamps too (72).
  const late = ["outstanding_items", "knowledge_page_versions"];
  const instants = Map.groupBy(kept.instantTriggersSql(db).split("\n"), (line) =>
    late.find((table) => line.startsWith(`CREATE TRIGGER trg_instant_${table}_`)),
  );
  db.exec([...instants.get(undefined), ...stays, ...instants.get("outstanding_items")].join("\n"));
  const citation = (event) => `BEFORE ${event} ON knowledge
        WHEN (${kept.citesForeignSessionSql("NEW", "session_id")})
          OR (${kept.citesForeignSessionSql("NEW", "last_confirmed_session_id")})
      BEGIN SELECT RAISE(ABORT, 'knowledge cites a Session of another project'); END;`;
  return [
    ...STAMPED.map(([table, stamps]) =>
      kept.stampedTableSql(db, { table, stamps, previous: stamps }).replaceAll("DROP TRIGGER ", "DROP TRIGGER IF EXISTS "),
    ),
    ...instants.get("knowledge_page_versions"),
    kept.projectDataRevisionTriggersSql(["report_summary_replacements"]),
    RELATED_WORK_TRIGGER,
    `CREATE TRIGGER trg_knowledge_session_project_insert ${citation("INSERT")}
      CREATE TRIGGER trg_knowledge_session_project_update
        ${citation("UPDATE OF session_id, last_confirmed_session_id, project_id")}`,
    kept.voidAuditStampTriggersSql(),
    GRANT_TRIGGERS,
  ].join("\n");
}
