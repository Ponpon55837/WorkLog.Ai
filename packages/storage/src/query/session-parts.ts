import { throughIndex } from "../database-schema.js";
import { listedDecisionColumns } from "../session-decision-service.js";
import {
  diagramColumns,
  eventColumns,
  evidenceColumns,
  knowledgeColumns,
  snapshotColumns,
  verificationUpdateColumns,
  voidAuditColumns,
} from "../session-record-codecs.js";
import { PROJECT_NAME_SQL } from "./single-candidate.js";

/**
 * The rows one Session owns, each list read through its Session index in display order and bound to the Session id.
 * The planner picked a scan of the whole table, or another index and a sort, once the statistics called the table
 * small (docs/architecture.md, "資料庫沒有規劃器統計").
 */
export const SESSION_PART_SQL = {
  events: `SELECT ${eventColumns("e")} FROM ${throughIndex("idx_events_session_occurred", "e")} WHERE e.session_id = ? ORDER BY e.occurred_at ASC`,
  rawSnapshots: `SELECT ${snapshotColumns("r")} FROM ${throughIndex("idx_snapshots_session_captured", "r")}
    WHERE r.session_id = ? ORDER BY r.captured_at ASC`,
  evidence: `SELECT ${evidenceColumns("e")} FROM ${throughIndex("idx_evidence_session_captured", "e")}
    WHERE e.session_id = ? ORDER BY e.captured_at ASC, e.rowid ASC`,
  knowledge: `SELECT ${knowledgeColumns("k")}, ${PROJECT_NAME_SQL("k")} AS project_name FROM ${throughIndex("idx_knowledge_session_updated", "k")}
    WHERE k.session_id = ? ORDER BY k.updated_at DESC, k.id ASC`,
  decisions: `SELECT ${listedDecisionColumns("d")} FROM ${throughIndex("idx_session_decisions_session_position", "d")}
    WHERE d.session_id = ? ORDER BY d.position ASC, d.id ASC`,
  verificationHistory: `SELECT ${verificationUpdateColumns("v")} FROM ${throughIndex("idx_session_verification_updates_session", "v")}
    WHERE v.session_id = ? ORDER BY v.created_at DESC, v.rowid DESC`,
  diagrams: `SELECT ${diagramColumns("g")} FROM ${throughIndex("idx_session_diagrams_session", "g")}
    WHERE g.session_id = ? ORDER BY g.created_at ASC, g.idempotency_key ASC`,
  voidHistory: `SELECT ${voidAuditColumns("v")} FROM ${throughIndex("idx_void_audit_session", "v")}
    WHERE v.session_id = ? ORDER BY v.occurred_at DESC, v.rowid DESC`,
} as const;
