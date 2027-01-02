import { relative } from "node:path";
import { CHANGED_FILE_SOURCES, type SessionCheckout } from "@work-intelligence/core";
import type {
  ChangedFileChange,
  ChangedFileProvenance,
  ChangedFileSource,
  ChangedFileChangesFollowUp,
  ChangedFilesFollowUp,
  EvidenceRecord,
  KnowledgeAuditAction,
  KnowledgeAuditRecord,
  KnowledgeKind,
  KnowledgeRecord,
  KnowledgeConventionWithdrawal,
  KnowledgeStatus,
  KnowledgeCellField,
  RawSnapshotRecord,
  SessionCellField,
  SessionDiagramKind,
  VerificationFollowUp,
  VerificationSummary,
  VerificationUpdateRecord,
  VerificationUpdateSource,
  VoidAuditRecord,
  VoidTargetType,
  WorkEventRecord,
  WorkEventType,
  WorkSessionRecord,
  WorkSummaryFollowUp,
  WorkSummaryDecisionEntry,
  WorkSummaryDecisionOrigin,
  WorkSummaryInputSections,
  WorkSummarySections,
} from "@work-intelligence/core";
import { createProjectPathResolver } from "@work-intelligence/project-policy";
import { isFullOid } from "@work-intelligence/schema";
import { RefusalError } from "./refusal-error.js";
import { leftSaid, type LeftSaid } from "./decision-left.js";
import { wellFormed } from "./outstanding-item-membership.js";
import { LOCAL_FACT_KEYS } from "./server-facts.js";
import { STATE_MEANINGS, stateOfRecord } from "./session-verification.js";
import { joinMarks, readFields } from "./stored-fields.js";
import { readChangedFiles, sectionsOf, verificationOf } from "./stored-json.js";
import type { SessionRow } from "./session-repository.js";
import { LONG_SEGMENT_WARNING_DAYS } from "./work-timestamps.js";
import {
  KNOWLEDGE_ANSWERS_SQL,
  knowledgeDoubtOf,
  lastConfirmationOf,
  type KnowledgeAnswerRow,
} from "./knowledge-feedback.js";

const MAX_OBSERVED_SEGMENT_MS = LONG_SEGMENT_WARNING_DAYS * 24 * 3_600_000;

export type EventRow = {
  id: string;
  session_id: string;
  type: WorkEventType;
  summary: string;
  details_json: string | null;
  occurred_at: string;
};

/**
 * The select list of a read, by its table's alias: the columns the row's mapper uses, named so that a column added to
 * the table later does not widen the read.
 */
export function selectList(columns: readonly string[]): (alias: string) => string {
  return (alias) => columns.map((column) => `${alias}.${column}`).join(", ");
}

const EVENT_COLUMNS = [
  "id",
  "session_id",
  "type",
  "summary",
  "details_json",
  "occurred_at",
] as const satisfies readonly (keyof EventRow)[];

/**
 * The select list of an event read: the columns of `EventRow`. `work_events.origin` (a server mark, never exported) is
 * not one of them, so a read of the events pays nothing for it (`SELECT e.*` would read it for every row).
 */
export const eventColumns = selectList(EVENT_COLUMNS);

export type SnapshotRow = {
  id: string;
  session_id: string;
  project_id: string;
  kind: "handoff";
  source_path: string | null;
  content: string;
  captured_at: string;
};

const SNAPSHOT_COLUMNS = [
  "id",
  "session_id",
  "project_id",
  "kind",
  "source_path",
  "content",
  "captured_at",
] as const satisfies readonly (keyof SnapshotRow)[];

export const snapshotColumns = selectList(SNAPSHOT_COLUMNS);

export type EvidenceRow = {
  id: string;
  session_id: string;
  project_id: string;
  kind: string;
  reference: string;
  summary: string | null;
  captured_at: string;
  voided_at?: string | null;
  void_reason?: string | null;
};

const EVIDENCE_COLUMNS = [
  "id",
  "session_id",
  "project_id",
  "kind",
  "reference",
  "summary",
  "captured_at",
  "voided_at",
  "void_reason",
] as const satisfies readonly (keyof EvidenceRow)[];

export const evidenceColumns = selectList(EVIDENCE_COLUMNS);

export type DiagramRow = {
  id: string;
  session_id: string;
  project_id: string;
  title: string;
  kind: SessionDiagramKind;
  format_version: number;
  source: string;
  created_at: string;
  voided_at: string | null;
  void_reason: string | null;
};

const DIAGRAM_COLUMNS = [
  "id",
  "session_id",
  "project_id",
  "title",
  "kind",
  "format_version",
  "source",
  "created_at",
  "voided_at",
  "void_reason",
] as const satisfies readonly (keyof DiagramRow)[];

export const diagramColumns = selectList(DIAGRAM_COLUMNS);

export type KnowledgeRow = KnowledgeAnswerRow & {
  id: string;
  project_id: string;
  project_name: string | null;
  session_id: string | null;
  idempotency_key: string;
  kind: KnowledgeKind;
  title: string;
  body: string;
  tags_json: string;
  references_json: string;
  status: KnowledgeStatus;
  created_at: string;
  updated_at: string;
  applies_to_json?: string | null;
  supersedes_id?: string | null;
  convention_confirmed_at?: string | null;
  convention_withdrawal_json?: string | null;
  /** The local write stamp (migration 53); present where the reader names it (`knowledgeColumns`). */
  change_seq?: number;
};

/** The Knowledge columns a row maps (`KnowledgeRow` less its project's name and its stamps). */
const KNOWLEDGE_COLUMNS = [
  "id",
  "project_id",
  "session_id",
  "idempotency_key",
  "kind",
  "title",
  "body",
  "tags_json",
  "references_json",
  "status",
  "created_at",
  "updated_at",
  "applies_to_json",
  "supersedes_id",
  "convention_confirmed_at",
  "convention_withdrawal_json",
] as const satisfies readonly (keyof KnowledgeRow)[];

/** The select list of a Knowledge read: the columns the mapper uses and the computed answers, plus the reader's own stamps (`knowledgeColumns("k", ["walk_seq"])`). */
export function knowledgeColumns(alias: string, stamps: readonly ("change_seq" | "walk_seq")[] = []): string {
  return `${selectList([...KNOWLEDGE_COLUMNS, ...stamps])(alias)}, ${KNOWLEDGE_ANSWERS_SQL(alias)}`;
}

export type KnowledgeAuditRow = {
  id: string;
  knowledge_id: string;
  project_id: string;
  action: KnowledgeAuditAction;
  before_json: string | null;
  after_json: string;
  changed_fields_json: string;
  occurred_at: string;
};

export interface SentDecision {
  text: string;
  origin: WorkSummaryDecisionOrigin | "unspecified";
  /** Only where the request says it: a request that does not has the print it always had. */
  left?: LeftSaid;
}

export function normalizeWorkSummaryDecisions(value: WorkSummaryDecisionEntry[] | undefined): SentDecision[] {
  return (value ?? []).flatMap((item): SentDecision[] => {
    const sent = typeof item === "string" ? { text: item, origin: "unspecified" as const } : item;
    const text = wellFormed(sent.text.trim());
    if (!text) return [];
    const left = typeof item === "string" ? undefined : leftSaid(item);
    return [{ text, origin: sent.origin, ...(left ? { left } : {}) }];
  });
}

/** The items a write stores: trimmed, the empty ones left out, and each as the database will hold it. */
function trimmedItems(values: readonly string[]): string[] {
  return values.map((value) => wellFormed(value.trim())).filter(Boolean);
}

export function normalizeWorkSummarySections(
  value: WorkSummaryInputSections | undefined,
): WorkSummarySections | undefined {
  if (!value) {
    return undefined;
  }

  return {
    outcomes: trimmedItems(value.outcomes),
    scope: trimmedItems(value.scope),
    decisions: normalizeWorkSummaryDecisions(value.decisions).map((item) => item.text),
    verification: trimmedItems(value.verification),
    nextSteps: trimmedItems(value.nextSteps),
  };
}

export function normalizeWorkSummaryPatch(
  value: WorkSummaryInputSections | Partial<WorkSummaryInputSections>,
): Partial<WorkSummarySections> {
  const normalized: Partial<WorkSummarySections> = {};
  const sectionKeys: Array<keyof WorkSummarySections> = ["outcomes", "scope", "decisions", "verification", "nextSteps"];
  for (const key of sectionKeys) {
    const section = value[key];
    if (Array.isArray(section)) {
      normalized[key] =
        key === "decisions"
          ? normalizeWorkSummaryDecisions(section as WorkSummaryDecisionEntry[]).map((item) => item.text)
          : trimmedItems(section as string[]);
    }
  }
  return normalized;
}

export function completeWorkSummary(value: Partial<WorkSummarySections>): WorkSummarySections | undefined {
  if (
    !Array.isArray(value.outcomes) ||
    !Array.isArray(value.scope) ||
    !Array.isArray(value.decisions) ||
    !Array.isArray(value.verification) ||
    !Array.isArray(value.nextSteps)
  ) {
    return undefined;
  }
  return {
    outcomes: value.outcomes,
    scope: value.scope,
    decisions: value.decisions,
    verification: value.verification,
    nextSteps: value.nextSteps,
  };
}

export function mergeWorkSummary(
  current: WorkSummarySections | undefined,
  patch: Partial<WorkSummarySections>,
): WorkSummarySections {
  return {
    outcomes: patch.outcomes ?? current?.outcomes ?? [],
    scope: patch.scope ?? current?.scope ?? [],
    decisions: patch.decisions ?? current?.decisions ?? [],
    verification: patch.verification ?? current?.verification ?? [],
    nextSteps: patch.nextSteps ?? current?.nextSteps ?? [],
  };
}

export function changedFileIdentity(value: string): string {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

export function sortChangedFileSources(sources: ChangedFileSource[]): ChangedFileSource[] {
  const order = new Map<ChangedFileSource, number>(CHANGED_FILE_SOURCES.map((source, index) => [source, index]));
  return [...new Set(sources)].sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0));
}

/** A changed-file path of the request that cannot be stored as one of the project's files. */
export class InvalidChangedPathError extends RefusalError {
  public constructor(message: string) {
    super("invalid_input", message);
    this.name = "InvalidChangedPathError";
  }
}

/** One reading of a written path: trimmed, resolved in the project, with `/` as the separator. */
function readChangedFilePath(
  projectRoot: string,
  value: string,
  pathResolver: ReturnType<typeof createProjectPathResolver>,
): string {
  const candidate = value.trim();
  if (!candidate) {
    throw new InvalidChangedPathError("Changed file paths must not be empty.");
  }
  // No file system has such a name, and the path tables cannot hold one.
  if (candidate.includes("\0")) {
    throw new InvalidChangedPathError("Changed file paths must not contain U+0000.");
  }

  const absolutePath = pathResolver.safePath(candidate);
  if (!absolutePath) {
    throw new InvalidChangedPathError(`Changed file path must remain inside the tracked project root: ${candidate}`);
  }

  const normalized = relative(projectRoot, absolutePath).replaceAll("\\", "/");
  if (!normalized || normalized === ".") {
    throw new InvalidChangedPathError(
      `Changed file path must identify a file inside the tracked project root: ${candidate}`,
    );
  }
  return normalized;
}

/**
 * The path a changed file is stored under: the fixed point p = g(p) of `readChangedFilePath` from `value`, so normalizing
 * a stored path gives it back. A `\` the platform does not separate by becomes `/` and may leave `..` to resolve, and a
 * dropped `./` may leave a space to trim; from the second reading on each one that changes the path shortens it. The
 * result is a `pathExact` spelling, the one form the readers and the queries compare.
 */
export function normalizeChangedFilePath(
  projectRoot: string,
  value: string,
  pathResolver = createProjectPathResolver(projectRoot),
): string {
  let path = value;
  let next = readChangedFilePath(projectRoot, path, pathResolver);
  while (next !== path) {
    path = next;
    next = readChangedFilePath(projectRoot, path, pathResolver);
  }
  return path;
}

export function normalizeChangedFileChanges(
  projectRoot: string,
  changes: readonly ChangedFileChange[] | undefined,
  pathResolver = createProjectPathResolver(projectRoot),
): ChangedFileChange[] {
  const normalized: ChangedFileChange[] = [];
  const identities = new Set<string>();

  for (const change of changes ?? []) {
    if (change.status === "renamed" && !change.previousPath?.trim()) {
      throw new InvalidChangedPathError("A renamed file change must include previousPath.");
    }
    const path = normalizeChangedFilePath(projectRoot, change.path, pathResolver);
    const previousPath = change.previousPath
      ? normalizeChangedFilePath(projectRoot, change.previousPath, pathResolver)
      : undefined;
    const identity = [
      change.status,
      changedFileIdentity(path),
      previousPath ? changedFileIdentity(previousPath) : "",
    ].join(":");
    if (identities.has(identity)) {
      continue;
    }
    identities.add(identity);
    normalized.push({
      path,
      status: change.status,
      ...(previousPath ? { previousPath } : {}),
    });
  }

  return normalized;
}

export function changedFilePathsFromChanges(changes: ChangedFileChange[]): string[] {
  return changes.flatMap((change) => [change.path, ...(change.previousPath ? [change.previousPath] : [])]);
}

export function mergeChangedFileChanges(
  projectRoot: string,
  current: WorkSessionRecord,
  incoming: ChangedFileChange[] | undefined,
  pathResolver = createProjectPathResolver(projectRoot),
): ChangedFileChange[] {
  const normalizedIncoming = normalizeChangedFileChanges(projectRoot, incoming, pathResolver);
  const byPath = new Map<string, ChangedFileChange>();
  for (const change of current.changedFileChanges) {
    byPath.set(changedFileIdentity(change.path), change);
  }
  for (const change of normalizedIncoming) {
    // A rename also settles its old path: a stored entry for it would contradict the move.
    if (change.previousPath) byPath.delete(changedFileIdentity(change.previousPath));
    byPath.set(changedFileIdentity(change.path), change);
  }
  return [...byPath.values()];
}

/** A list sent without statuses or sources keeps what was stored for the files still listed, and nothing else. */
function keepChangesForFiles(changes: ChangedFileChange[], files: string[]): ChangedFileChange[] {
  const listed = new Set(files.map(changedFileIdentity));
  return changes.filter((change) => listed.has(changedFileIdentity(change.path)));
}

export function withStoredProvenance(
  changedFiles: { files: string[]; provenance: ChangedFileProvenance[] },
  stored: ChangedFileProvenance[],
): { files: string[]; provenance: ChangedFileProvenance[] } {
  const byIdentity = new Map(stored.map((entry) => [changedFileIdentity(entry.path), entry]));
  return {
    files: changedFiles.files,
    provenance: changedFiles.provenance.map((entry) => ({
      ...(byIdentity.get(changedFileIdentity(entry.path)) ?? entry),
      path: entry.path,
    })),
  };
}

export function normalizeChangedFiles(
  projectRoot: string,
  changedFiles: string[] | undefined,
  provenance: ChangedFileProvenance[] | undefined,
  pathResolver = createProjectPathResolver(projectRoot),
): { files: string[]; provenance: ChangedFileProvenance[] } {
  const files: string[] = [];
  const fileByIdentity = new Map<string, string>();
  const provenanceByIdentity = new Map<string, { sources: ChangedFileSource[]; references: string[] }>();

  const addFile = (value: string): string => {
    const path = normalizeChangedFilePath(projectRoot, value, pathResolver);
    const identity = changedFileIdentity(path);
    const existing = fileByIdentity.get(identity);
    if (existing) {
      return existing;
    }
    fileByIdentity.set(identity, path);
    files.push(path);
    return path;
  };

  for (const file of changedFiles ?? []) {
    addFile(file);
  }

  for (const item of provenance ?? []) {
    const path = addFile(item.path);
    const identity = changedFileIdentity(path);
    const existing = provenanceByIdentity.get(identity);
    const sources: ChangedFileSource[] = item.sources.length > 0 ? item.sources : ["agent"];
    if (existing) {
      existing.sources = sortChangedFileSources([...existing.sources, ...sources]);
      existing.references.push(...(item.references ?? []));
    } else {
      provenanceByIdentity.set(identity, {
        sources: sortChangedFileSources(sources),
        references: [...(item.references ?? [])],
      });
    }
  }

  return {
    files,
    provenance: files.map((path) => {
      const record = provenanceByIdentity.get(changedFileIdentity(path));
      if (!record) {
        return { path, sources: ["agent"] };
      }
      const references = [...new Set(record.references)];
      return {
        path,
        sources: record.sources,
        ...(references.length > 0 ? { references } : {}),
      };
    }),
  };
}

export function excludeBaselineChangedFiles(
  changedFiles: { files: string[]; provenance: ChangedFileProvenance[] },
  baselineIdentities: Set<string>,
): { files: string[]; provenance: ChangedFileProvenance[] } {
  if (baselineIdentities.size === 0) {
    return changedFiles;
  }

  return {
    files: changedFiles.files.filter((file) => !baselineIdentities.has(changedFileIdentity(file))),
    provenance: changedFiles.provenance.filter((entry) => !baselineIdentities.has(changedFileIdentity(entry.path))),
  };
}

export function excludeBaselineChangedFileChanges(
  changes: ChangedFileChange[],
  baselineIdentities: Set<string>,
  options: { reattributed?: Set<string>; renameSources?: Set<string> } = {},
): ChangedFileChange[] {
  const renameSources = options.renameSources ?? baselineIdentities;
  if (baselineIdentities.size === 0 && renameSources.size === 0) {
    return changes;
  }

  return changes.flatMap((change) => {
    if (baselineIdentities.has(changedFileIdentity(change.path))) {
      return [];
    }
    if (change.status === "renamed" && options.reattributed?.has(changedFileIdentity(change.path))) {
      return [{ path: change.path, status: "modified" }];
    }
    if (
      change.status === "renamed" &&
      change.previousPath &&
      renameSources.has(changedFileIdentity(change.previousPath))
    ) {
      return [{ path: change.path, status: "added" }];
    }
    return [change];
  });
}

/**
 * What a new list sent without statuses keeps of the stored ones: those of the files still listed that this write does
 * not settle itself, and the old paths of the renames kept. A rename whose old path this write settles, or excludes as
 * changed before the work, leaves only an added file. Stored sources are the caller's to lay over the result.
 */
export function carryStoredChanges(
  projectRoot: string,
  listed: { files: string[]; provenance: ChangedFileProvenance[] },
  stored: ChangedFileChange[],
  settled: { covered?: Set<string>; excluded?: Set<string> } = {},
  pathResolver = createProjectPathResolver(projectRoot),
): { changedFiles: { files: string[]; provenance: ChangedFileProvenance[] }; changes: ChangedFileChange[] } {
  const covered = settled.covered ?? new Set<string>();
  const excluded = settled.excluded ?? new Set<string>();
  const changes = excludeBaselineChangedFileChanges(
    keepChangesForFiles(stored, listed.files).filter((change) => !covered.has(changedFileIdentity(change.path))),
    excluded,
    { renameSources: new Set([...excluded, ...covered]) },
  );
  return {
    changedFiles: normalizeChangedFiles(
      projectRoot,
      [...listed.files, ...changedFilePathsFromChanges(changes)],
      listed.provenance,
      pathResolver,
    ),
    changes,
  };
}

export function mergeChangedFiles(
  projectRoot: string,
  current: WorkSessionRecord,
  changedFiles: string[],
  provenance: ChangedFileProvenance[] | undefined,
  pathResolver = createProjectPathResolver(projectRoot),
): { files: string[]; provenance: ChangedFileProvenance[] } {
  const incoming = normalizeChangedFiles(projectRoot, changedFiles, provenance, pathResolver);
  const files: string[] = [];
  const fileByIdentity = new Map<string, string>();
  const provenanceByIdentity = new Map<string, { sources: ChangedFileSource[]; references: string[] }>();

  const addStoredFile = (value: string): string => {
    const identity = changedFileIdentity(value);
    const existing = fileByIdentity.get(identity);
    if (existing) {
      return existing;
    }
    fileByIdentity.set(identity, value);
    files.push(value);
    return value;
  };

  const addProvenance = (item: ChangedFileProvenance, normalizePath: boolean): void => {
    const path = normalizePath
      ? normalizeChangedFilePath(projectRoot, item.path, pathResolver)
      : addStoredFile(item.path);
    const identity = changedFileIdentity(path);
    const existing = provenanceByIdentity.get(identity);
    if (existing) {
      existing.sources = sortChangedFileSources([...existing.sources, ...item.sources]);
      existing.references.push(...(item.references ?? []));
      return;
    }
    provenanceByIdentity.set(identity, {
      sources: sortChangedFileSources(item.sources),
      references: [...(item.references ?? [])],
    });
  };

  for (const file of current.changedFiles) {
    addStoredFile(file);
  }
  for (const item of current.changedFilesProvenance) {
    addProvenance(item, false);
  }
  for (const file of incoming.files) {
    addStoredFile(file);
  }
  for (const item of incoming.provenance) {
    addProvenance(item, false);
  }

  return {
    files,
    // Legacy files without provenance intentionally remain without a fabricated source.
    provenance: files.flatMap((path) => {
      const record = provenanceByIdentity.get(changedFileIdentity(path));
      if (!record) {
        return [];
      }
      const references = [...new Set(record.references)];
      return [
        {
          path,
          sources: record.sources,
          ...(references.length > 0 ? { references } : {}),
        },
      ];
    }),
  };
}

/**
 * What a stored `checkout` reads as: the value itself (the column's CHECK holds its form), or undefined for NULL, which a read leaves out.
 * @internal test-only (`toSession` is the reader)
 */
export function sessionCheckout(value: string | null | undefined): SessionCheckout | undefined {
  return (value ?? undefined) as SessionCheckout | undefined;
}

/** What the JSON columns of a Session say, and which of them nobody can read. */
function sessionCells(row: SessionRow) {
  const { values, marks } = readFields("sessions", row, [
    "workSummary",
    "changedFilesProvenance",
    "changedFileChanges",
    "verification",
  ]);
  const changed = readChangedFiles(row.changed_files_json);
  return {
    workSummary: values.workSummary && sectionsOf(values.workSummary),
    changedFiles: changed.files,
    changedFilesProvenance: (values.changedFilesProvenance ?? []) as ChangedFileProvenance[],
    changedFileChanges: (values.changedFileChanges ?? []) as ChangedFileChange[],
    verification: values.verification && verificationOf(values.verification),
    marks: joinMarks<SessionCellField>(marks, changed.unreadable ? { unreadable: ["changedFiles"] } : {}),
  };
}

export function toSession(row: SessionRow): WorkSessionRecord {
  const cells = sessionCells(row);
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name ?? undefined,
    externalSessionId: row.external_session_id ?? undefined,
    idempotencyKey: row.idempotency_key,
    title: row.title,
    summary: row.summary,
    workSummary: cells.workSummary,
    redactionCount: row.redaction_count ?? 0,
    status: row.status,
    executionStatus: row.execution_status ?? "completed",
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
    commitSha: row.commit_sha ?? undefined,
    gitBranch: row.git_branch ?? undefined,
    ...(row.checkout ? { checkout: sessionCheckout(row.checkout) } : {}),
    changedFiles: cells.changedFiles,
    changedFilesProvenance: cells.changedFilesProvenance,
    changedFileChanges: cells.changedFileChanges,
    verification: cells.verification,
    ...(row.agent_client ? { agentClient: row.agent_client } : {}),
    ...(row.agent_model ? { agentModel: row.agent_model } : {}),
    ...(row.voided_at ? { voided: { at: row.voided_at, reason: row.void_reason ?? "" } } : {}),
    ...cells.marks,
  };
}

/*
 *   out(e) = e, but field(e) ∈ K_local ⟹ its details without the key that holds the identity (`LOCAL_FACT_KEYS`)
 *
 * The identity is what the server compares to tell that a checkout is the one a record was started in
 * (`localIdentityOf`). No answer that shows an event carries it. Only the key of the details themselves is left out: the
 * `worktree` of a fingerprint's path is the hash of a file. `toEvent` is the one place a stored event becomes an answered one.
 */
function shownDetails(details: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const key = LOCAL_FACT_KEYS.get(details?.field);
  if (!details || key === undefined) return details;
  const { [key]: _identity, ...shown } = details;
  return shown;
}

/** Who can have replaced a value, as the event that keeps it stores them. */
const REPLACERS: ReadonlySet<unknown> = new Set(["agent", "web", "import"]);

/** The `source` of an event that keeps a replaced value is who replaced it, not who wrote it: an answer names it so. */
function namingReplacer(details: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const keeps = typeof details?.field === "string" && details.previous !== undefined;
  if (!keeps || !REPLACERS.has(details.source)) return details;
  const { source: replacedBy, ...kept } = details;
  return { ...kept, replacedBy };
}

export function toEvent(row: EventRow): WorkEventRecord {
  const { values, marks } = readFields("work_events", row, ["details"]);
  return {
    id: row.id,
    sessionId: row.session_id,
    type: row.type,
    summary: row.summary,
    details: namingReplacer(shownDetails((values.details ?? undefined) as Record<string, unknown> | undefined)),
    occurredAt: row.occurred_at,
    ...marks,
  };
}

export function toSnapshot(row: SnapshotRow): RawSnapshotRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    projectId: row.project_id,
    kind: row.kind,
    sourcePath: row.source_path ?? undefined,
    content: row.content,
    capturedAt: row.captured_at,
  };
}

export function toEvidence(row: EvidenceRow): EvidenceRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    projectId: row.project_id,
    kind: row.kind,
    reference: row.reference,
    summary: row.summary ?? undefined,
    capturedAt: row.captured_at,
    ...(row.voided_at ? { voided: { at: row.voided_at, reason: row.void_reason ?? "" } } : {}),
  };
}

export type VoidAuditRow = {
  id: string;
  target_type: VoidTargetType;
  target_id: string;
  action: "voided" | "restored";
  reason: string | null;
  occurred_at: string;
};

const VOID_AUDIT_COLUMNS = [
  "id",
  "target_type",
  "target_id",
  "action",
  "reason",
  "occurred_at",
] as const satisfies readonly (keyof VoidAuditRow)[];

export const voidAuditColumns = selectList(VOID_AUDIT_COLUMNS);

export function toVoidAudit(row: VoidAuditRow): VoidAuditRecord {
  return {
    id: row.id,
    targetType: row.target_type,
    targetId: row.target_id,
    action: row.action,
    ...(row.reason ? { reason: row.reason } : {}),
    occurredAt: row.occurred_at,
  };
}

export type VerificationUpdateRow = {
  id: string;
  source: VerificationUpdateSource;
  previous_json: string | null;
  resulting_json: string;
  created_at: string;
};

const VERIFICATION_UPDATE_COLUMNS = [
  "id",
  "source",
  "previous_json",
  "resulting_json",
  "created_at",
] as const satisfies readonly (keyof VerificationUpdateRow)[];

export const verificationUpdateColumns = selectList(VERIFICATION_UPDATE_COLUMNS);

export function toVerificationUpdate(row: VerificationUpdateRow): VerificationUpdateRecord {
  const { values, marks } = readFields("session_verification_updates", row, ["previous", "resulting"]);
  return {
    id: row.id,
    source: row.source,
    ...(values.previous ? { previous: verificationOf(values.previous) } : {}),
    ...(values.resulting ? { resulting: verificationOf(values.resulting) } : {}),
    createdAt: row.created_at,
    ...marks,
  };
}

export function normalizeVerification(verification: VerificationSummary): VerificationSummary {
  const summary = verification.summary?.trim();
  const gaps = verification.gaps?.map((gap) => gap.trim()).filter(Boolean);
  return {
    status: verification.status,
    ...(summary ? { summary } : {}),
    ...(gaps ? { gaps } : {}),
  };
}

export function sameVerification(left: VerificationSummary | undefined, right: VerificationSummary): boolean {
  return (
    left?.status === right.status &&
    (left.summary?.trim() || undefined) === right.summary &&
    sameGaps(left.gaps, right.gaps)
  );
}

function sameGaps(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left.length === right.length && left.every((gap, index) => gap.trim() === right[index]);
}

export type StartedAtSource = "reported" | "events" | "server_observed";

export interface ObservedStart {
  at: string;
  tool: string;
}

export function earliestObservedStart(
  completedAt: string,
  ...candidates: Array<ObservedStart | undefined>
): ObservedStart | undefined {
  let earliest: ObservedStart | undefined;
  for (const candidate of candidates) {
    if (
      candidate &&
      candidate.at <= completedAt &&
      Date.parse(completedAt) - Date.parse(candidate.at) <= MAX_OBSERVED_SEGMENT_MS &&
      (earliest === undefined || candidate.at < earliest.at)
    ) {
      earliest = candidate;
    }
  }
  return earliest;
}

export function resolveStartedAtWithSource(
  reported: string | undefined,
  events: ReadonlyArray<{ occurredAt?: string }> | undefined,
  completedAt: string,
  observed?: ObservedStart,
): { value: string; source: StartedAtSource } | undefined {
  if (reported && reported <= completedAt) {
    return { value: reported, source: "reported" };
  }
  let earliest: string | undefined;
  for (const event of events ?? []) {
    const at = event.occurredAt;
    if (at && at < completedAt && (earliest === undefined || at < earliest)) {
      earliest = at;
    }
  }
  const observedAt =
    observed &&
    observed.at <= completedAt &&
    Date.parse(completedAt) - Date.parse(observed.at) <= MAX_OBSERVED_SEGMENT_MS
      ? observed.at
      : undefined;
  if (observedAt && (earliest === undefined || observedAt < earliest)) {
    return { value: observedAt, source: "server_observed" };
  }
  return earliest === undefined ? undefined : { value: earliest, source: "events" };
}

export function requireVoidReason(voided: boolean, reason: string | undefined): string | undefined {
  const trimmed = reason?.trim();
  if (voided && !trimmed) {
    throw new Error("A reason is required to void a record.");
  }
  return trimmed || undefined;
}

export function toKnowledge(row: KnowledgeRow): KnowledgeRecord {
  const confirmed = lastConfirmationOf(row);
  const { values, marks } = readFields("knowledge", row, ["tags", "references", "appliesTo", "conventionWithdrawal"]);
  const { unreadable, ...doubt } = knowledgeDoubtOf(row);
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name ?? undefined,
    sessionId: row.session_id ?? undefined,
    idempotencyKey: row.idempotency_key,
    kind: row.kind,
    title: row.title,
    body: row.body,
    tags: values.tags ?? [],
    references: values.references ?? [],
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    appliesTo: values.appliesTo ?? [],
    ...(confirmed.at ? { lastConfirmedAt: confirmed.at } : {}),
    ...(confirmed.sessionId ? { lastConfirmedSessionId: confirmed.sessionId } : {}),
    ...(row.supersedes_id ? { supersedesId: row.supersedes_id } : {}),
    ...doubt,
    ...(row.convention_confirmed_at ? { conventionConfirmedAt: row.convention_confirmed_at } : {}),
    ...(values.conventionWithdrawal
      ? { conventionWithdrawal: values.conventionWithdrawal as KnowledgeConventionWithdrawal }
      : {}),
    ...joinMarks<KnowledgeCellField>(marks, { unreadable }),
  };
}

export function withKnowledgeDefaults(record: KnowledgeRecord): KnowledgeRecord {
  return { ...record, appliesTo: record.appliesTo ?? [] };
}

/** A complete commit id, the one predicate (`isFullOid`, the schema's) under the name the storage layer reads it by. */
export function isCommitSha(value: string): boolean {
  return isFullOid(value);
}

export function cleanList(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim().replace(/\\/g, "/")).filter(Boolean))];
}

export function toKnowledgeAudit(row: KnowledgeAuditRow): KnowledgeAuditRecord {
  const { values, marks } = readFields("knowledge_audit", row, ["changedFields", "before"]);
  const after = readFields("knowledge_audit", row, ["after"]).values.after as KnowledgeRecord | undefined;
  const before = values.before as KnowledgeRecord | undefined;
  const change = {
    id: row.id,
    knowledgeId: row.knowledge_id,
    projectId: row.project_id,
    action: row.action,
    changedFields: values.changedFields ?? [],
    occurredAt: row.occurred_at,
  };
  if (!after) return { ...change, unreadable: true };
  return {
    ...change,
    ...(before ? { before: withKnowledgeDefaults(before) } : {}),
    after: withKnowledgeDefaults(after),
    ...marks,
  };
}

export function getVerificationFollowUp(session: WorkSessionRecord): VerificationFollowUp | undefined {
  if (!STATE_MEANINGS[stateOfRecord(session)].toBackfill) return undefined;
  const message =
    session.verification?.status === "not_run"
      ? "Verification is marked not_run. Re-check the completed work and call work_update_session_metadata with passed or failed when a confirmed result is available; keep not_run only when no verification was actually executed."
      : `${
          session.unreadable?.includes("verification")
            ? "The stored verification cannot be read."
            : "Verification was not supplied."
        } If verification was completed, call work_update_session_metadata with this sessionId and the confirmed result; otherwise explicitly report status not_run.`;
  return {
    required: true,
    sessionId: session.id,
    message,
  };
}

export function getChangedFilesFollowUp(session: WorkSessionRecord): ChangedFilesFollowUp | undefined {
  if (session.changedFiles.length > 0) {
    return undefined;
  }
  return {
    required: true,
    sessionId: session.id,
    message: `${
      session.unreadable?.includes("changedFiles")
        ? "The stored changedFiles cannot be read."
        : "No changedFiles metadata was supplied."
    } Inspect the working tree and worktree diff before finishing; call work_update_session_metadata with the confirmed file list, using [] only when the work intentionally changed no files.`,
  };
}

const MAX_FOLLOW_UP_PATHS = 20;

export function getChangedFileChangesFollowUp(session: WorkSessionRecord): ChangedFileChangesFollowUp | undefined {
  if (session.changedFiles.length === 0) {
    return undefined;
  }
  const covered = new Set(changedFilePathsFromChanges(session.changedFileChanges).map(changedFileIdentity));
  const missing = session.changedFiles.filter((file) => !covered.has(changedFileIdentity(file)));
  if (missing.length === 0) {
    return undefined;
  }
  return {
    required: true,
    sessionId: session.id,
    missingPaths: missing.slice(0, MAX_FOLLOW_UP_PATHS),
    missingCount: missing.length,
    message: `${
      session.unreadable?.includes("changedFileChanges")
        ? "The stored changedFileChanges cannot be read, and these changedFiles need a change status"
        : "These changedFiles have no change status"
    } (added/modified/deleted/renamed with previousPath). From the worktree/diff, call work_update_session_metadata with { sessionId, changedFilesMode: "merge", changedFileChanges } for them; never guess a status.`,
  };
}

export function getWorkSummaryFollowUp(session: WorkSessionRecord): WorkSummaryFollowUp | undefined {
  if (session.workSummary) {
    return undefined;
  }
  return {
    required: true,
    sessionId: session.id,
    message: `${
      session.unreadable?.includes("workSummary")
        ? "The stored work summary sections cannot be read."
        : "Work summary sections were not supplied."
    } Provide outcomes (confirmed results), scope (important changed areas), decisions (explicit choices only), verification (actual results and unverified coverage), and nextSteps (objective current open state/limitations only; no future recommendations) as concise arrays. Use [] when a section has no supported facts.`,
  };
}
