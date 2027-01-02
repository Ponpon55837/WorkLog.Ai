import { createHash, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  decode,
  SESSION_READ_FIELDS,
  type AgentNextStepStatus,
  type ChangedFileChange,
  type ChangedFileProvenance,
  type NextStepStatus,
  type PolicyDecision,
  type ProjectRecord,
  type SessionAgentReadQuery,
  type SessionAgentReadResult,
  type SessionDetail,
  type SessionDetailResult,
  type SessionFileEntry,
  type SessionNotFoundResult,
  type SessionProjectionResult,
  type SessionReadField,
  type SessionUnchangedResult,
  type WorkSessionRecord,
} from "@work-intelligence/core";
import { SESSION_REVISION_LENGTH, sessionDetailQuerySchema } from "@work-intelligence/schema";
import { truncateText } from "@work-intelligence/shared";
import { readFields } from "./stored-fields.js";
import { readChangedFiles, readVerification, withoutWord } from "./stored-json.js";
import {
  toDecision as toSessionDecision,
  type SessionDecisionRow as SessionDecisionDbRow,
  listedDecisionColumns,
} from "./session-decision-service.js";
import { agentSession } from "./session-files.js";
import { SessionSources, storedSource } from "./session-source.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { LIVE_DECISION_SQL } from "./query/validity.js";
import { throughIndex } from "./database-schema.js";
import { refusal, type Refusal } from "./policy-helper.js";
import { CELLS } from "./stored-cells.js";

/** How much of a next step its status repeats: enough to know it by. */
const STEP_LENGTH = 40;

/** The detail as it is stored; what became of its next steps is read beside it. */
type StoredDetail = Omit<SessionDetail, "nextStepStatuses">;

interface SessionAgentReadDependencies {
  checkProjectById(projectId: string): PolicyDecision;
  /** Of a Session of a project the caller's snapshot has admitted. */
  getSessionDetail(sessionId: string, admitted: ProjectRecord): StoredDetail | undefined;
  nextStepStatuses(sessionId: string, nextSteps: readonly string[]): NextStepStatus[];
}

type SelectedRow = {
  id: string;
  project_id: string;
  title: string;
  status: "finalized";
  execution_status: "completed";
  completed_at: string;
  updated_at: string | null;
  voided_at: string | null;
  void_reason: string | null;
  summary?: string;
  work_summary_json?: string | null;
  verification_json?: string | null;
  changed_files_json?: string | null;
  changed_files_confirmed?: number;
  changed_files_provenance_json?: string | null;
  changed_file_changes_json?: string | null;
  commit_sha?: string | null;
  git_branch?: string | null;
  checkout: string | null;
};

const WORK_SECTIONS = ["outcomes", "scope", "decisions", "verification", "nextSteps"] as const;
const COMPLETION: SessionReadField[] = [
  "session.summary",
  "session.workSummary.outcomes",
  "session.workSummary.verification",
  "session.workSummary.nextSteps",
  "session.verification",
  "links",
];
const HANDOFF: SessionReadField[] = [
  "session.summary",
  ...WORK_SECTIONS.map((key): SessionReadField => `session.workSummary.${key}`),
  "session.verification",
  "session.files",
  "decisions",
  "links",
];
const FILE_COLUMNS = [
  "changed_files_json",
  "changed_files_confirmed",
  "changed_files_provenance_json",
  "changed_file_changes_json",
];
const COLUMNS: Partial<Record<SessionReadField, string[]>> = {
  "session.summary": ["summary"],
  "session.verification": ["verification_json"],
  "session.changedFiles": FILE_COLUMNS,
  "session.files": FILE_COLUMNS,
  "session.git": ["commit_sha", "git_branch"],
};

function fieldsFor(query: SessionAgentReadQuery): SessionReadField[] {
  const selected = new Set(query.select ?? (query.view === "completion" ? COMPLETION : HANDOFF));
  if (selected.has("session.workSummary.decisions")) selected.add("decisions");
  if (selected.has("session.verification")) selected.add("verificationHistory");
  return SESSION_READ_FIELDS.filter((field) => selected.has(field));
}

/** Those of `fields` a record has. */
const present = <Row, Field extends keyof Row>(row: Row, fields: readonly Field[]): Partial<Pick<Row, Field>> =>
  Object.fromEntries(
    fields.flatMap((field) => (row[field] === undefined ? [] : [[field, row[field]] as const])),
  ) as Partial<Pick<Row, Field>>;

function changedFileList(row: SelectedRow): string[] | undefined {
  const { files, unreadable } = readChangedFiles(row.changed_files_json);
  // Older Sessions stored [] for "not reported", so an empty list counts as known only once confirmed.
  return !unreadable && (files.length > 0 || row.changed_files_confirmed === 1) ? files : undefined;
}

/** The Knowledge as the detail has it, and why it may lack a staleness flag. */
function knowledgePart({
  knowledge,
  completeness,
}: SessionDetailResult): Pick<SessionProjectionResult, "knowledge" | "completeness"> {
  return { knowledge, ...(completeness ? { completeness } : {}) };
}

function mergeSessionFiles(
  files: string[],
  provenance: ChangedFileProvenance[],
  changes: ChangedFileChange[],
): SessionFileEntry[] {
  const entries = new Map<string, SessionFileEntry>();
  const entryFor = (path: string): SessionFileEntry => {
    let entry = entries.get(path);
    if (!entry) {
      entry = { path };
      entries.set(path, entry);
    }
    return entry;
  };
  for (const path of files) entryFor(path);
  for (const change of Array.isArray(changes) ? changes : []) {
    if (typeof change?.path !== "string") continue;
    const entry = entryFor(change.path);
    entry.status = change.status;
    if (change.previousPath) entry.previousPath = change.previousPath;
  }
  for (const item of Array.isArray(provenance) ? provenance : []) {
    if (typeof item?.path !== "string") continue;
    const entry = entryFor(item.path);
    if (Array.isArray(item.sources) && item.sources.length > 0) entry.sources = item.sources;
    if (Array.isArray(item.references) && item.references.length > 0) entry.references = item.references;
  }
  return [...entries.values()];
}

/**
 * Our builders emit keys in a fixed order; the project record is left out because it changes with every write, and so
 * is the Session's write revision: it tells whether the row was written, this tells whether what is read changed.
 */
export function sessionDetailRevision(detail: object): string {
  const { project: _project, outcome: _outcome, ...content } = detail as Record<string, unknown>;
  const session = content.session as Record<string, unknown> | undefined;
  if (session && "writeRevision" in session) {
    const { writeRevision: _writeRevision, ...read } = session;
    content.session = read;
  }
  return createHash("sha256").update(JSON.stringify(content)).digest("base64url").slice(0, SESSION_REVISION_LENGTH);
}

/** Exported for its test. @internal test-only */
export function sameSessionRevision(known: string | undefined, current: string): boolean {
  if (known === undefined) return false;
  const left = Buffer.from(known);
  const right = Buffer.from(current);
  return left.length === right.length && timingSafeEqual(left, right);
}

function toAgentSessionDetail(
  detail: StoredDetail,
  statuses: readonly NextStepStatus[],
  sources: SessionSources,
): SessionDetailResult {
  const nextSteps = detail.session.workSummary?.nextSteps ?? [];
  const nextStepStatuses = statuses.map(({ closedByReview: _review, ...told }, index): AgentNextStepStatus => ({
    step: truncateText(nextSteps[index]!, STEP_LENGTH),
    ...told,
  }));
  const body = {
    outcome: "session_detail" as const,
    ...detail,
    // Left out, not empty, so the revision of a Session that left nothing is what it was.
    ...(nextStepStatuses.length > 0 ? { nextStepStatuses } : {}),
    rawSnapshots: detail.rawSnapshots.map(({ content, ...snapshot }) => ({
      ...snapshot,
      contentLength: content.length,
    })),
    session: agentSession(detail.session),
    links: { ...detail.links, items: sources.mark(detail.links.items, ({ sessionId }) => sessionId) },
  };
  return { ...body, session: { ...body.session, revision: sessionDetailRevision(body) } };
}

/** The statuses go where the list they are of goes, whichever view or field brought it. */
function withNextStepStatuses(
  result: SessionProjectionResult,
  { nextStepStatuses }: SessionDetailResult,
): SessionProjectionResult {
  return result.session.workSummary?.nextSteps && nextStepStatuses ? { ...result, nextStepStatuses } : result;
}

function sessionUnchanged(
  session: Pick<WorkSessionRecord, "id" | "projectId" | "title" | "voided" | "writeRevision">,
  revision: string,
): SessionUnchangedResult {
  return {
    outcome: "session_unchanged",
    session: {
      id: session.id,
      projectId: session.projectId,
      title: session.title,
      revision,
      // What a write is made against; every read of a Session carries it, whatever else it leaves out.
      ...(session.writeRevision ? { writeRevision: session.writeRevision } : {}),
      ...(session.voided ? { voided: session.voided } : {}),
    },
  };
}

export class SessionAgentReadService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: SessionAgentReadDependencies,
  ) {}

  /** The fields the query selects or its view names; the whole Session when it does neither. */
  public read(input: SessionAgentReadQuery): SessionAgentReadResult {
    const projected = input.view !== undefined || input.select !== undefined;
    const query = projected || input.knownRevision !== undefined ? sessionDetailQuerySchema.parse(input) : input;
    return runReadTransaction(this.db, () => {
      const found = this.detailInSnapshot(query.sessionId);
      if ("outcome" in found) return found;
      const { detail } = found;
      // The revision is always that of the whole detail, whatever this read projects.
      const nextSteps = detail.session.workSummary?.nextSteps ?? [];
      const statuses = nextSteps.length > 0 ? this.dependencies.nextStepStatuses(query.sessionId, nextSteps) : [];
      const full = toAgentSessionDetail(detail, statuses, new SessionSources(this.db));
      const { revision } = full.session;
      if (sameSessionRevision(query.knownRevision, revision)) return sessionUnchanged(full.session, revision);
      if (projected) return withNextStepStatuses(this.projected(query, detail, full), full);
      return query.includeRawSnapshots ? { ...full, rawSnapshots: detail.rawSnapshots } : full;
    });
  }

  private detailInSnapshot(
    sessionId: string,
  ): { detail: StoredDetail } | SessionNotFoundResult | Refusal<{ sessionId: string }> {
    const notFound: SessionNotFoundResult = { outcome: "not_found", sessionId, reason: "Session does not exist." };
    const identity = this.db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(sessionId) as
      { project_id: string } | undefined;
    if (!identity) return notFound;
    const decision = this.dependencies.checkProjectById(identity.project_id);
    if (!decision.allowed || !decision.project) return refusal(decision, { sessionId });
    const detail = this.dependencies.getSessionDetail(sessionId, decision.project);
    return detail ? { detail } : notFound;
  }

  /** What of `detail` the query asks for; only what the detail does not hold as it is stored is read from the row. */
  private projected(
    query: SessionAgentReadQuery,
    detail: StoredDetail,
    full: SessionDetailResult,
  ): SessionProjectionResult {
    const fields = fieldsFor(query);
    const selected = new Set(fields);
    // Every SQL fragment here is a developer-owned constant; only ids are bound from input.
    const columns = [
      "id",
      "project_id",
      "title",
      "status",
      "execution_status",
      "completed_at",
      "updated_at",
      "voided_at",
      "void_reason",
      "checkout",
    ];
    for (const field of fields)
      for (const column of COLUMNS[field] ?? []) if (!columns.includes(column)) columns.push(column);
    if (WORK_SECTIONS.some((key) => selected.has(`session.workSummary.${key}`))) columns.push("work_summary_json");
    const row = this.db
      .prepare(`SELECT ${columns.join(", ")} FROM sessions WHERE id = ?`)
      .get(query.sessionId) as SelectedRow;
    const result: SessionProjectionResult = {
      outcome: "session_detail",
      projection: {
        version: 1,
        ...(query.view ? { view: query.view } : {}),
        includedFields: fields,
        unavailableFields: [],
      },
      session: {
        id: row.id,
        projectId: row.project_id,
        title: row.title,
        status: row.status,
        executionStatus: full.session.executionStatus,
        completedAt: row.completed_at,
        checkout: storedSource(row.checkout),
        ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
        ...(row.voided_at ? { voided: { at: row.voided_at, reason: row.void_reason ?? "" } } : {}),
        revision: full.session.revision,
        ...present(full.session, ["writeRevision", "unreadable"]),
      },
    };
    const unavailable = new Set<SessionReadField>();
    if (selected.has("session.summary")) result.session.summary = row.summary;
    const workSummary = withoutWord(decode(CELLS.sessions.work_summary_json, row.work_summary_json), "beside");
    for (const key of WORK_SECTIONS) {
      const field: SessionReadField = `session.workSummary.${key}`;
      if (!selected.has(field)) continue;
      const value = workSummary?.[key];
      if (!value) {
        unavailable.add(field);
        continue;
      }
      (result.session.workSummary ??= {})[key] = value;
    }
    if (selected.has("session.verification")) {
      const verification = withoutWord(readVerification(row.verification_json), "beside");
      if (verification) result.session.verification = verification;
      else unavailable.add("session.verification");
    }
    if (selected.has("session.changedFiles") || selected.has("session.files")) {
      const files = changedFileList(row);
      const { values } = readFields("sessions", row, ["changedFilesProvenance", "changedFileChanges"]);
      const provenance = (values.changedFilesProvenance ?? []) as ChangedFileProvenance[];
      const changes = (values.changedFileChanges ?? []) as ChangedFileChange[];
      if (selected.has("session.changedFiles")) {
        if (files) {
          result.session.changedFiles = files;
          result.session.changedFilesProvenance = full.session.changedFilesProvenance;
          result.session.changedFileChanges = full.session.changedFileChanges;
        } else unavailable.add("session.changedFiles");
      }
      if (selected.has("session.files")) {
        if (files) result.session.files = mergeSessionFiles(files, provenance, changes);
        else unavailable.add("session.files");
      }
    }
    if (selected.has("session.git")) {
      if (row.commit_sha) result.session.commitSha = row.commit_sha;
      if (row.git_branch) result.session.gitBranch = row.git_branch;
      if (!row.commit_sha && !row.git_branch) unavailable.add("session.git");
    }
    if (selected.has("decisions"))
      result.decisions = (
        this.db
          .prepare(
            `SELECT ${listedDecisionColumns("d")} FROM ${throughIndex("idx_session_decisions_session_position", "d")}
             WHERE d.session_id = ? AND ${LIVE_DECISION_SQL("d")}
             ORDER BY d.position ASC, d.id ASC`,
          )
          .all(query.sessionId) as SessionDecisionDbRow[]
      ).map(toSessionDecision);
    if (selected.has("links")) result.links = full.links;
    if (selected.has("verificationHistory")) result.verificationHistory = full.verificationHistory;
    if (selected.has("voidHistory")) result.voidHistory = full.voidHistory;
    if (selected.has("events")) result.events = full.events;
    if (selected.has("evidence")) result.evidence = full.evidence;
    if (selected.has("knowledge")) Object.assign(result, knowledgePart(full));
    if (selected.has("diagrams")) result.diagrams = full.diagrams;
    if (selected.has("rawSnapshots"))
      result.rawSnapshots = query.includeRawSnapshots ? detail.rawSnapshots : full.rawSnapshots;
    result.projection.unavailableFields = fields.filter((field) => unavailable.has(field));
    return result;
  }
}
