/**
 * The independent truth of what waits for a person: which Knowledge is confirmed, contradicted or possibly stale, and the
 * reminders with their order and groups. Computed from the fact tables with plain SQL and this module's own path
 * matching; it imports no store code. The rules are the documented ones (docs/mcp-tools.md, "可信度";
 * docs/rest-api.md, "提醒聚合"). tests/storage/waiting-truth.test.ts checks it on data whose answer is written by hand.
 *
 * It reads the base build's schema, before `reversed_at`, `seen_json`, `retired_at` and `walk_seq`: every report and
 * decision row there stands, a person's confirmation has not said what it saw, and the walk number that breaks a tie in
 * time is the order of the ids (migration 55 numbers the existing rows so).
 */

const FOCUSED_FILES = 20;
const NEW_WORK = 3;
const PREVIEW = 3;
const LISTED_PAGES = 10;
const KINDS = ["synthesis", "backfill", "decision", "knowledge", "knowledge_page", "outstanding", "metadata"];
/** The kinds whose reminders of one reason and project stand in one row. */
const GROUPED_KINDS = new Set(["decision", "knowledge", "knowledge_page"]);
const PRIORITY = { review: 0, pending: 1, stale: 2, new_data: 4, missing: 4, open: 5 };

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function listOf(json) {
  const parsed = json ? JSON.parse(json) : [];
  return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
}

function groupedBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const group = groups.get(row[key]);
    if (group) group.push(row);
    else groups.set(row[key], [row]);
  }
  return groups;
}

const trackedProjects = (db) =>
  db.prepare("SELECT id, name, root_path FROM projects WHERE status = 'tracked' ORDER BY id").all();

/** A path below its project: one separator, no case, the project's root or name cut off. */
function pathIn(project) {
  const spelled = (path) => path.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase();
  const cuts = [project.root_path, project.name].map((cut) => `${spelled(cut)}/`);
  return (path) => {
    const own = spelled(path);
    const cut = cuts.find((prefix) => own.startsWith(prefix));
    return cut === undefined ? own : own.slice(cut.length);
  };
}

/** The paths a glob covers, by `*`, `**` and `?`; it may start at any folder. */
function globPattern(entry) {
  const source = entry.replace(/\*\*\/|\*\*|\*|\?|[\\^$.|+()[\]{}]/g, (token) => {
    const meaning = { "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" };
    return meaning[token] ?? `\\${token}`;
  });
  return new RegExp(`^(?:.*/)?${source}$`);
}

/** Every entry without a glob that covers a path: its runs of whole segments (itself, a folder of it, its end). */
function runsOf(path) {
  const segments = path.split("/");
  return segments.flatMap((_, start) =>
    segments.slice(start).map((_segment, length) => segments.slice(start, start + length + 1).join("/")),
  );
}

/**
 * The reports of each Knowledge:
 *   time(f) = the completion of its Session, or for a person its own time; none when the Session is voided or gone
 *   last(k) = the latest confirmation that is no half of a conflict (one Session that said both), a person first at one time
 *   doubt(k) = the latest contradiction later than last(k)
 */
function reportsOf(db) {
  const rows = db
    .prepare(
      `SELECT f.knowledge_id, f.session_id, f.kind = 'contradicted' AS against,
              CASE WHEN f.session_id IS NULL THEN f.occurred_at ELSE s.completed_at END AS at
       FROM knowledge_feedback f LEFT JOIN sessions s ON s.id = f.session_id AND s.voided_at IS NULL
       WHERE f.session_id IS NULL OR s.id IS NOT NULL`,
    )
    .all();
  const reports = new Map();
  for (const [id, own] of groupedBy(rows, "knowledge_id")) {
    const conflicted = (row) =>
      row.session_id !== null &&
      own.some((other) => other.session_id === row.session_id && other.against !== row.against);
    const last = own
      .filter((row) => !row.against && !conflicted(row))
      .sort((a, b) => byText(b.at, a.at) || byText(b.session_id ?? "~", a.session_id ?? "~"))[0];
    const doubt = own
      .filter((row) => row.against && row.at > (last?.at ?? ""))
      .sort((a, b) => byText(b.at, a.at) || byText(a.session_id, b.session_id))[0];
    reports.set(id, { last, doubt });
  }
  return reports;
}

const newestFirst = (sessions) => sessions.sort((a, b) => byText(b.at, a.at) || byText(b.id, a.id));

/**
 * The Sessions that can make a Knowledge possibly stale (not voided, 1 to 20 files), by what an entry may say to cover
 * them. Two of each are enough: at most one Session is a record's own, so the newest other one is among them.
 */
function focusedChanges(db, project) {
  const pathOf = pathIn(project);
  const sessions = db
    .prepare(
      `SELECT id, completed_at AS at, changed_files_json AS files FROM sessions
       WHERE project_id = ? AND voided_at IS NULL ORDER BY completed_at DESC, id DESC`,
    )
    .all(project.id);
  const byPath = new Map();
  const byRun = new Map();
  const add = (newest, key, change) => {
    const changes = newest.get(key);
    if (!changes) newest.set(key, [change]);
    else if (changes.length < 2) changes.push(change);
  };
  for (const { id, at, files } of sessions) {
    const stored = new Set(listOf(files));
    if (stored.size === 0 || stored.size > FOCUSED_FILES) continue;
    const paths = new Set([...stored].map(pathOf));
    for (const path of paths) add(byPath, path, { id, at });
    for (const run of new Set([...paths].flatMap(runsOf))) add(byRun, run, { id, at });
  }
  return { byPath, byRun };
}

/**
 * The active Knowledge of the tracked projects with what stands for and against it:
 *   change(k) = the newest focused Session after max(created(k), last(k)) that touches what k covers, its own left out
 * With no contradiction, a record whose own Session is voided is in doubt since the void, unless a confirmation counts or
 * it is marked a convention.
 */
export function knowledgeStates(db, projectId) {
  const reports = reportsOf(db);
  return trackedProjects(db)
    .filter(({ id }) => projectId === undefined || id === projectId)
    .flatMap((project) => {
      const pathOf = pathIn(project);
      const { byPath, byRun } = focusedChanges(db, project);
      const touchedBy = (entry) => {
        if (!byRun.has(entry) && /[*?]/.test(entry)) {
          const covered = globPattern(entry);
          byRun.set(entry, newestFirst([...byPath].flatMap(([path, newest]) => (covered.test(path) ? newest : []))));
        }
        return byRun.get(entry) ?? [];
      };
      return db
        .prepare(
          `SELECT k.id, k.session_id, k.created_at, k.applies_to_json, k.convention_confirmed_at AS marked, s.voided_at
           FROM knowledge k LEFT JOIN sessions s ON s.id = k.session_id
           WHERE k.project_id = ? AND k.status = 'active'`,
        )
        .all(project.id)
        .map(({ id, session_id: source, created_at: created, applies_to_json: entries, marked, voided_at: voided }) => {
          const { last, doubt: contradicted } = reports.get(id) ?? {};
          const unsupported = voided && !last && !marked && { session_id: source, at: voided, source: true };
          const doubt = contradicted ?? (unsupported || undefined);
          const since = last && last.at > created ? last.at : created;
          const change = newestFirst(
            listOf(entries)
              .flatMap((entry) =>
                touchedBy(pathOf(entry))
                  .filter((session) => session.id !== source)
                  .slice(0, 1),
              )
              .filter((session) => session.at > since),
          )[0];
          return { id, projectId: project.id, last, doubt, change };
        });
    });
}

/** What an answer says of one Knowledge, one row per thing said: the last confirmation, the doubt and the newest change. */
export function knowledgeMarks({ id, last, doubt, change }) {
  return [
    ...(last ? [`confirmed:${id}|${last.session_id ?? ""}|${last.at}`] : []),
    ...(doubt ? [`${doubt.source ? "source_voided" : "contradicted"}:${id}|${doubt.session_id}|${doubt.at}`] : []),
    ...(change ? [`changed:${id}|${change.id}|${change.at}`] : []),
  ];
}

/** The requests no save has answered: rows of their own, or, in a file from before migration 94, a column of the page. */
const waitingRequests = (db) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'knowledge_page_update_requests'").get()
    ? "SELECT 1 FROM knowledge_page_update_requests WHERE answered_by IS NULL"
    : "SELECT 1 FROM knowledge_pages WHERE update_requested_at IS NOT NULL";

/** What these rules leave out: a database that holds any is refused, never guessed at. */
const leftOut = (db) => ({
  "a request that is not finished": `SELECT 1 FROM report_synthesis_requests WHERE status IN ('pending', 'processing', 'failed')
    UNION ALL SELECT 1 FROM metadata_backfill_requests WHERE status IN ('pending', 'processing', 'failed')`,
  "a reminder put away": "SELECT 1 FROM attention_preferences WHERE state <> 'visible'",
  "a Knowledge replaced twice":
    "SELECT 1 FROM knowledge WHERE supersedes_id IS NOT NULL GROUP BY supersedes_id HAVING COUNT(*) > 1",
  "a page a person asked to update": waitingRequests(db),
});

function refuseLeftOut(db) {
  for (const [what, sql] of Object.entries(leftOut(db)))
    if (db.prepare(`SELECT EXISTS (${sql}) AS found`).get().found === 1)
      throw new Error(`The truth of the reminders does not cover ${what}.`);
}

/**
 * The pages of a project that wait for new work: three readable Sessions after the page's position. Late arrivals also
 * count when they concern the page, which this rule does not tell, so a page they could decide is refused.
 */
function waitingPages(db, projectId) {
  const sessions = db
    .prepare(
      `SELECT id, completed_at AS at, receipt_revision AS receipt,
              voided_at IS NULL AND COALESCE(json_extract(verification_json, '$.status'), '') <> 'in_progress' AS readable
       FROM sessions WHERE project_id = ?`,
    )
    .all(projectId);
  const pages = db
    .prepare(
      `SELECT p.id, p.slug, p.covered_through_completed_at AS coveredAt, p.covered_through_session_id AS coveredId,
              p.reviewed_through_revision AS reviewed,
              COALESCE((SELECT MAX(v.created_at) FROM knowledge_page_versions v WHERE v.page_id = p.id), p.created_at) AS at
       FROM knowledge_pages p WHERE p.project_id = ?`,
    )
    .all(projectId);
  return pages.filter(({ coveredAt, coveredId, reviewed }) => {
    const past = ({ id, at }) => (byText(at, coveredAt ?? "") || byText(id, coveredId ?? "")) > 0;
    const later = sessions.filter((session) => session.readable && past(session)).length;
    if (later < NEW_WORK && later + sessions.filter(({ receipt }) => receipt > reviewed).length >= NEW_WORK)
      throw new Error("The truth of the pages does not cover a page that late arrivals decide.");
    return later >= NEW_WORK;
  });
}

/** The place of a reminder: its reason's priority, the newest first, its kind, the later id, a decision's own place. */
function byPlace(a, b) {
  return (
    PRIORITY[a.reason] - PRIORITY[b.reason] ||
    byText(b.at, a.at) ||
    KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) ||
    byText(b.tie, a.tie) ||
    a.position - b.position
  );
}

/** The decisions Agents took that no one has judged. */
const pendingDecisions = (db) =>
  db
    .prepare(
      `SELECT d.id, s.project_id, s.completed_at AS at, s.id AS tie, d.position
       FROM session_decisions d JOIN sessions s ON s.id = d.session_id JOIN projects p ON p.id = s.project_id
       WHERE p.status = 'tracked' AND s.voided_at IS NULL AND d.origin = 'agent_autonomous' AND d.review_status = 'pending'`,
    )
    .all();

/** Every reminder there is, in the order of the list. */
function remindersOf(db) {
  refuseLeftOut(db);
  const projects = trackedProjects(db);
  const reminder = (kind, reason, projectId, { id, at, tie = id, position = 0 }) => ({
    id: JSON.stringify([kind, projectId, id]),
    kind,
    reason,
    projectId,
    at,
    tie,
    position,
  });
  const sessionsWhere = (condition) => `FROM sessions s JOIN projects p ON p.id = s.project_id
    WHERE p.status = 'tracked' AND s.voided_at IS NULL AND ${condition}`;
  // One per project, at the place of its newest Session that has one.
  const perProject = (condition) =>
    projects.flatMap(({ id }) => {
      const newest = db
        .prepare(
          `SELECT s.completed_at AS at, s.id AS tie ${sessionsWhere(condition)} AND s.project_id = ?
           ORDER BY s.completed_at DESC, s.id DESC LIMIT 1`,
        )
        .get(id);
      return newest ? [{ id, at: newest.at, tie: newest.tie }] : [];
    });
  const unfinished =
    "EXISTS (SELECT 1 FROM outstanding_items i WHERE i.source_session_id = s.id AND i.status = 'pending')";
  const undetailed = "(s.changed_files_confirmed = 0 OR s.verification_json IS NULL)";
  return [
    ...pendingDecisions(db).map(({ project_id: projectId, id, at, tie, position }) =>
      reminder("decision", "pending", projectId, { id, at, tie, position }),
    ),
    ...knowledgeStates(db).flatMap(({ id, projectId, doubt, change }) => [
      ...(doubt ? [reminder("knowledge", "review", projectId, { id, at: doubt.at })] : []),
      ...(change && !doubt ? [reminder("knowledge", "stale", projectId, { id, at: change.at })] : []),
    ]),
    ...projects.flatMap(({ id: projectId }) =>
      waitingPages(db, projectId).map((page) => reminder("knowledge_page", "new_data", projectId, page)),
    ),
    ...perProject(unfinished).map((row) => reminder("outstanding", "open", row.id, row)),
    ...perProject(undetailed).map((row) => reminder("metadata", "missing", row.id, row)),
  ].sort(byPlace);
}

/** One row of the grouped list, named by all it says: how many it stands for and the first three. */
export const reminderRow = ({ id, count, preview }) => (preview ? JSON.stringify([id, count, preview]) : id);

/** The reminders asked for one list at a time: with a project and a kind, or of a kind that is never grouped. */
export function attentionTruth(db, { lists }) {
  const reminders = remindersOf(db);
  const ids = lists.flatMap(({ projectId, kind }) =>
    reminders
      .filter((item) => item.kind === kind && (projectId === undefined || item.projectId === projectId))
      .map(({ id }) => id),
  );
  return { ids, ordered: true, facts: { total: reminders.length } };
}

/**
 * The whole list. With A the reminders and g(a) = (kind, reason, project) for the grouped kinds, a row is a class of A
 * under g at the place of its first member, so every reminder stands in exactly one row and the counts sum to |A|.
 */
export function groupedAttentionTruth(db) {
  const reminders = remindersOf(db);
  const nameOf = ({ id, kind, reason, projectId }) => (GROUPED_KINDS.has(kind) ? `${kind}:${reason}:${projectId}` : id);
  const rows = [
    ...groupedBy(
      reminders.map((item) => ({ ...item, row: nameOf(item) })),
      "row",
    ),
  ];
  return {
    ids: rows.map(([id, members]) =>
      members.length === 1
        ? members[0].id
        : reminderRow({ id, count: members.length, preview: members.slice(0, PREVIEW).map((member) => member.id) }),
    ),
    ordered: true,
    facts: { total: reminders.length, reminders: reminders.length },
  };
}

/**
 * A project's context without a focus. The pages it asks to update: the first ten, those not saved for longest first,
 * and how many wait. The unfinished items it may show, newest Session first; `matched` marks the rows as ones that may
 * be listed (context-truth.mjs), since how many fit is a matter of budget, and none the base build shows may be missing.
 */
export function unfocusedContextTruth(db, { projectId }) {
  refuseLeftOut(db);
  const waiting = waitingPages(db, projectId).sort((a, b) => byText(a.at, b.at) || byText(a.id, b.id));
  const items = db
    .prepare(
      `SELECT s.id || '|' || i.text AS name FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id
       WHERE i.project_id = ? AND i.status = 'pending' AND s.voided_at IS NULL
       ORDER BY s.completed_at DESC, s.id DESC, i.position`,
    )
    .all(projectId);
  return {
    ids: [...waiting.slice(0, LISTED_PAGES).map(({ slug }) => `p:${slug}`), ...items.map(({ name }) => `o:${name}`)],
    ordered: true,
    covers: ["waiting", "items"],
    matched: {},
    facts: { waiting: waiting.length },
  };
}

/** The proposed candidate `c` waits for a verdict only while the Session it came from is not voided; one deleted counts. */
export const CANDIDATE_WAITS_SQL =
  "NOT EXISTS (SELECT 1 FROM sessions source WHERE source.id = c.session_id AND source.voided_at IS NOT NULL)";

/** What an Agent can be asked to review: undecided Agent decisions, proposed candidates, doubted or possibly stale Knowledge. */
export function agentReviewTruth(db) {
  const candidates = db
    .prepare(
      `SELECT c.project_id FROM knowledge_candidates c JOIN projects p ON p.id = c.project_id
       WHERE p.status = 'tracked' AND c.status = 'proposed' AND ${CANDIDATE_WAITS_SQL}`,
    )
    .all();
  const decisions = pendingDecisions(db);
  const knowledge = knowledgeStates(db).filter(({ doubt, change }) => doubt || change);
  return {
    ids: [
      ...new Set(
        [...decisions, ...candidates].map((row) => row.project_id).concat(knowledge.map((row) => row.projectId)),
      ),
    ],
    facts: { decisions: decisions.length, candidates: candidates.length, knowledge: knowledge.length },
  };
}

/** The active Knowledge of a project, the last edited first, with what stands for and against each. */
export function knowledgeListTruth(db, { projectId }) {
  const states = new Map(knowledgeStates(db, projectId).map((state) => [state.id, state]));
  const ids = db
    .prepare("SELECT id FROM knowledge WHERE project_id = ? AND status = 'active' ORDER BY updated_at DESC, id DESC")
    .all(projectId)
    .map(({ id }) => id);
  return {
    ids: [...ids, ...ids.flatMap((id) => knowledgeMarks(states.get(id)))],
    ordered: true,
    facts: { total: ids.length },
  };
}

/** The first `count` of that list as an Agent reads it: whether any of them needs a check, not why. */
export function compactKnowledgeTruth(db, { id: projectId }, count) {
  const { ids } = knowledgeListTruth(db, { projectId });
  const doubted = new Set(knowledgeStates(db, projectId).flatMap(({ id, doubt }) => (doubt ? [id] : [])));
  const first = ids.slice(0, count);
  return { ids: first, ordered: true, facts: { needsReview: first.filter((id) => doubted.has(id)).length } };
}

/** One Knowledge found by a search, with what stands for and against it. */
export function foundKnowledgeTruth(db, { projectId, knowledgeId }) {
  return { ids: [knowledgeId, ...knowledgeMarks(knowledgeStates(db, projectId).find(({ id }) => id === knowledgeId))] };
}
