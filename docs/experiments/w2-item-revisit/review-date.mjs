// Prototype of the review date of one item (#570), over the released schema: no table, column or index is added.
//
//   later(i, now) = pending(i) AND EXISTS a: a.key = (project(i), 'outstanding', i.id) AND a.state = 'snoozed'
//                   AND a.source_revision = R(i) AND a.snoozed_until > now
//   R(i)          = hex(i.updated_at) padded to 64 digits; only a status write moves updated_at
//
// It is the rule AttentionService applies to a project's reminder, with an item as the source. `faults` turns on one
// wrong version at a time (run-mutants.mjs).
import { randomUUID } from "node:crypto";
import { dayStartIn, calendarDateIn } from "../../../packages/core/dist/index.js";

const PREFERENCE = "attention_preferences a INDEXED BY sqlite_autoindex_attention_preferences_2";
const SESSION = "sessions s INDEXED BY idx_sessions_id_project";
const PAD = "0000000000000000";

export class ReviewDates {
  constructor(db, faults = {}) {
    this.db = db;
    this.faults = faults;
    this.openedAt = new Date().toISOString();
  }

  now() {
    return this.faults.clockAtOpen ? this.openedAt : new Date().toISOString();
  }

  revision(item) {
    if (this.faults.noRevision) return `'${"0".repeat(64)}'`;
    if (this.faults.revisionOfText) return `substr(lower(hex(${item}.updated_at || ${item}.text)) || '${"0".repeat(64)}', 1, 48) || printf('%016x', length(${item}.text))`;
    if (this.faults.revisionOfProject)
      return `(SELECT lower(hex(MAX(o.updated_at))) || printf('%016x', COUNT(*)) FROM outstanding_items o WHERE o.project_id = ${item}.project_id AND o.status = 'pending')`;
    return `lower(hex(${item}.updated_at)) || '${PAD}'`;
  }

  applies(item) {
    return `a.state = 'snoozed' AND a.source_revision = ${this.revision(item)} AND a.snoozed_until ${this.faults.dueDayStillHidden ? ">=" : ">"} ?`;
  }

  /** The date's instant when the item waits for it, else NULL: one seek of the preference key per item. Binds `now`. */
  untilSql(item) {
    const source = this.faults.keyedByProject ? `${item}.project_id` : `${item}.id`;
    return `(SELECT a.snoozed_until FROM ${PREFERENCE}
      WHERE a.project_id = ${item}.project_id AND a.kind = 'outstanding' AND a.source_id = ${source} AND ${this.applies(item)})`;
  }

  projectIds(projectId) {
    return projectId
      ? [projectId]
      : this.db.prepare("SELECT id FROM projects WHERE status = 'tracked' ORDER BY id").all().map((row) => row.id);
  }

  /** O(items of the project that ever had a date), never the project's pending items. */
  countLater(projectId) {
    if (this.faults.keyedByProject || this.faults.revisionOfProject) return this.laterOf(projectId).length;
    const pending = this.faults.countsClosed ? "" : "AND i.status = 'pending'";
    return this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM json_each(?) p CROSS JOIN ${PREFERENCE}
           ON a.project_id = p.value AND a.kind = 'outstanding'
         CROSS JOIN outstanding_items i INDEXED BY sqlite_autoindex_outstanding_items_1 ON i.id = a.source_id
         CROSS JOIN ${SESSION} ON s.id = i.source_session_id AND s.project_id = +i.project_id
         WHERE ${this.faults.countsClosed ? "a.state = 'snoozed' AND a.snoozed_until > ?" : this.applies("i")} ${pending} AND s.voided_at IS NULL`,
      )
      .get(JSON.stringify(this.projectIds(projectId)), this.now()).n;
  }

  /** The waiting items driven by their dates, in list order. */
  laterOf(projectId, limit = -1, offset = 0) {
    if (this.faults.keyedByProject || this.faults.revisionOfProject)
      return this.pendingRows(projectId, "IS NOT NULL", limit, offset);
    return this.db
      .prepare(
        `SELECT i.id, i.text, a.snoozed_until AS until FROM json_each(?) p CROSS JOIN ${PREFERENCE}
           ON a.project_id = p.value AND a.kind = 'outstanding'
         CROSS JOIN outstanding_items i INDEXED BY sqlite_autoindex_outstanding_items_1 ON i.id = a.source_id
         CROSS JOIN ${SESSION} ON s.id = i.source_session_id AND s.project_id = +i.project_id
         WHERE ${this.applies("i")} AND i.status = 'pending' AND s.voided_at IS NULL
         ORDER BY s.completed_at DESC, s.walk_seq DESC, i.position, i.id LIMIT ? OFFSET ?`,
      )
      .all(JSON.stringify(this.projectIds(projectId)), this.now(), limit, offset);
  }

  /** The product's list walk with one more condition: one project's Sessions in list order, or a sort across projects. */
  pendingRows(projectId, condition, limit, offset) {
    const until = this.untilSql("i");
    const filter = condition ? `AND ${until} ${condition}` : "";
    const now = this.now();
    const order = "ORDER BY s.completed_at DESC, s.walk_seq DESC, i.position, i.id LIMIT ? OFFSET ?";
    const sql = projectId
      ? `SELECT i.id, i.text, ${until} AS until FROM (SELECT s.id, s.completed_at, s.walk_seq
             FROM sessions s INDEXED BY idx_sessions_project_voided_completed
             WHERE s.project_id = ? AND s.voided_at IS NULL ORDER BY s.completed_at DESC, s.walk_seq DESC LIMIT -1) s
           CROSS JOIN outstanding_items i INDEXED BY idx_outstanding_items_project_status ON i.source_session_id = s.id
           WHERE i.project_id = ? AND i.status = 'pending' ${filter} ${order}`
      : `SELECT i.id, i.text, ${until} AS until FROM json_each(?) p
           CROSS JOIN outstanding_items i INDEXED BY idx_outstanding_items_project_status ON i.project_id = p.value
           CROSS JOIN ${SESSION} ON s.id = i.source_session_id AND s.project_id = +i.project_id
           WHERE i.status = 'pending' AND s.voided_at IS NULL ${filter} ${order}`;
    const scope = projectId ? [projectId, projectId] : [JSON.stringify(this.projectIds())];
    return this.db.prepare(sql).all(now, ...scope, ...(filter ? [now] : []), limit, offset);
  }

  countAll(projectId) {
    return this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM json_each(?) p
           CROSS JOIN outstanding_items i INDEXED BY idx_outstanding_items_project_status ON i.project_id = p.value
           WHERE i.status = 'pending' AND (SELECT 1 FROM ${SESSION}
             WHERE s.id = i.source_session_id AND s.project_id = i.project_id AND s.voided_at IS NULL) = 1`,
      )
      .get(JSON.stringify(this.projectIds(projectId))).n;
  }

  /** One page of a view: `all`, `now` or `later`; total(now) = total(all) - total(later). */
  list({ projectId, view = "all", page = 1, pageSize = 10 }) {
    const offset = (page - 1) * pageSize;
    if (this.faults.filtersAfterPaging) {
      const rows = this.pendingRows(projectId, "", pageSize, offset);
      const kept = rows.filter((row) => view === "all" || (row.until !== null) === (view === "later"));
      return { total: this.countAll(projectId), items: kept };
    }
    const agentHides = this.faults.hidesFromAll && view === "all";
    const later = view === "all" && !agentHides ? 0 : this.countLater(projectId);
    const total = view === "later" ? later : this.countAll(projectId) - later;
    const items =
      view === "later"
        ? this.laterOf(projectId, pageSize, offset)
        : this.pendingRows(projectId, view === "now" || agentHides ? "IS NULL" : "", pageSize, offset);
    return { total, items };
  }

  /** The ids of a select-all: the product's `(project_id, status, walk_seq)` walk with the view's condition. */
  ids({ projectId, view = "all", after = 0, limit = 5_000 }) {
    const condition =
      view === "all" || this.faults.selectAllIgnoresView ? "" : `AND ${this.untilSql("i")} ${view === "now" ? "IS NULL" : "IS NOT NULL"}`;
    const rows = this.projectIds(projectId).flatMap((id) =>
      this.db
        .prepare(
          `SELECT i.id, i.walk_seq FROM outstanding_items i INDEXED BY idx_outstanding_items_project_status_walk
           WHERE i.project_id = ? AND i.status = 'pending' AND i.walk_seq > ? AND (SELECT 1 FROM ${SESSION}
             WHERE s.id = i.source_session_id AND s.project_id = i.project_id AND s.voided_at IS NULL) = 1 ${condition}
           ORDER BY i.walk_seq LIMIT ?`,
        )
        .all(id, after, ...(condition ? [this.now()] : []), limit + 1),
    );
    rows.sort((a, b) => a.walk_seq - b.walk_seq);
    const page = rows.slice(0, limit);
    return { ids: page.map((row) => row.id), next: rows.length > limit ? page.at(-1).walk_seq : undefined };
  }

  /** The items of a batch whose view is no longer the one they were chosen in; the caller refuses the batch for them. */
  outsideView(itemIds, view) {
    if (this.faults.noGuard) return [];
    if (view === "all" && !this.faults.guardsAll) return [];
    const rows = this.db
      .prepare(
        `SELECT i.id, ${this.untilSql("i")} AS until FROM json_each(?) ids
         CROSS JOIN outstanding_items i INDEXED BY sqlite_autoindex_outstanding_items_1 ON i.id = ids.value`,
      )
      .all(this.now(), JSON.stringify(itemIds));
    return rows.filter((row) => (row.until !== null) !== (view === "later")).map((row) => row.id);
  }

  /** Sets (`date`) or takes away (`null`) the date of pending items; all or none. */
  defer({ itemIds, date, timeZone }) {
    const now = new Date();
    let until = null;
    if (date !== null) {
      if (date <= calendarDateIn(timeZone, now)) return { outcome: "rejected", reason: "date_not_future", itemIds: [] };
      until = this.faults.utcDay ? `${date}T00:00:00.000Z` : dayStartIn(timeZone, date);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.db
        .prepare(
          `SELECT i.id, i.project_id, i.status, s.voided_at, ${this.untilSql("i")} AS until, ${this.revision("i")} AS revision
           FROM json_each(?) ids CROSS JOIN outstanding_items i INDEXED BY sqlite_autoindex_outstanding_items_1 ON i.id = ids.value
           CROSS JOIN ${SESSION} ON s.id = i.source_session_id AND s.project_id = +i.project_id`,
        )
        .all(now.toISOString(), JSON.stringify(itemIds));
      const byId = new Map(rows.map((row) => [row.id, row]));
      const refused = itemIds.filter((id) => byId.get(id)?.status !== "pending" || byId.get(id).voided_at !== null);
      if (refused.length > 0) return { outcome: "rejected", reason: "status_conflict", itemIds: refused };
      const changed = rows.filter((row) => row.until !== until);
      this.db
        .prepare(
          `INSERT INTO attention_preferences
             (id, project_id, kind, source_id, source_revision, state, snoozed_until, revision, updated_at)
           SELECT value ->> 0, value ->> 1, 'outstanding', value ->> 2, value ->> 3, ?, ?, 1, ? FROM json_each(?) WHERE 1
           ON CONFLICT(project_id, kind, source_id) DO UPDATE SET source_revision = excluded.source_revision,
             state = excluded.state, snoozed_until = excluded.snoozed_until, revision = attention_preferences.revision + 1,
             updated_at = excluded.updated_at`,
        )
        .run(
          until === null ? "visible" : "snoozed",
          until,
          now.toISOString(),
          JSON.stringify(
            changed.map((row) => [randomUUID(), row.project_id, this.faults.keyedByProject ? row.project_id : row.id, row.revision]),
          ),
        );
      if (this.faults.touchesItem)
        for (const row of changed)
          this.db.prepare("UPDATE outstanding_items SET updated_at = ? WHERE id = ?").run(now.toISOString(), row.id);
      if (this.faults.touchesItem)
        for (const row of changed)
          this.db
            .prepare(`UPDATE attention_preferences SET source_revision = (SELECT ${this.revision("i")} FROM outstanding_items i WHERE i.id = source_id) WHERE source_id = ?`)
            .run(row.id);
      return { outcome: "deferred", changed: changed.map((row) => row.id), until };
    } finally {
      this.db.exec("COMMIT");
    }
  }
}
