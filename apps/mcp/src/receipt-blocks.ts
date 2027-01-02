import {
  CURSOR_DATABASE_HASH_LENGTH,
  PROJECT_STATUSES,
  REFUSAL_CAUSES,
  SENSITIVE_DATA_KINDS,
  VERIFICATION_STATUSES,
  type ExecutionStatus,
  type KnowledgeCandidateBacklogCounts,
  type PartlyWrittenField,
  type RequestListField,
  type PolicyStatus,
  type RedactionSummary,
  type RefusalCause,
  type ReplayConflictResult,
  type SensitiveDataKind,
  type StoredValueUnreadableResult,
  type UnresumableWindow,
  type WorkSessionRecord,
} from "@work-intelligence/core";
import { recordedVerification } from "@work-intelligence/storage";
import { ID_RULE } from "./agent-form.js";
import {
  BOOL,
  COUNT,
  ID,
  INSTANT,
  Receipt,
  TRUE,
  UNKNOWN_CODE,
  everyCode,
  boundOf,
  count,
  instant,
  oneOf,
  subsetOf,
  within,
  type Leaf,
  type Shape,
} from "./receipt-shape.js";

// The parts two or more receipts are made of: for each its shape, and the one function that fills it. A receipt spreads
// or names the shape in its own table (`receipt-shape.ts`), so the part is inside that receipt's static bound.

/** What the caller's wrapper knows and the store does not. */
export interface ReceiptSurroundings {
  server?: {
    restartRequired: boolean;
    monitoringAvailable: boolean;
    updateAvailable?: boolean;
    launcher?: { version: number; restartRequired: boolean };
  };
  /** How many registered projects match an unregistered folder; the list itself is `work_get_project_status`'s. */
  matchingProjects?: number;
}

/** A receipt whose shape holds at least the part `S`. */
type Holding<S extends Shape> = Pick<Receipt<S>, "put">;

export const SERVER = {
  restartRequired: BOOL,
  monitoringAvailable: BOOL,
  updateAvailable: BOOL,
  launcher: { version: COUNT, restartRequired: BOOL },
} as const satisfies Shape;

/** The server's status, in any receipt whose shape has one. */
export function putServer(
  receipt: Holding<{ readonly server: typeof SERVER }>,
  server: ReceiptSurroundings["server"],
): void {
  if (!server) return;
  receipt.put("server.restartRequired", server.restartRequired);
  receipt.put("server.monitoringAvailable", server.monitoringAvailable);
  receipt.put("server.updateAvailable", server.updateAvailable);
  if (server.launcher) {
    receipt.put("server.launcher.version", count(server.launcher.version));
    receipt.put("server.launcher.restartRequired", server.launcher.restartRequired);
  }
}

/** The window that cut a read, as a completeness names it. */
export const unresumableOf = (window: string) =>
  ({ window: oneOf(window), examined: COUNT, limit: COUNT }) as const satisfies Shape;

/** `at`: the path of the completeness in the receipt. */
export function putUnresumable<At extends string>(
  receipt: { put(path: `${At}.unresumable.${keyof UnresumableWindow}`, value: string | number): void },
  at: At,
  { window, examined, limit }: UnresumableWindow,
): void {
  receipt.put(`${at}.unresumable.window`, window);
  receipt.put(`${at}.unresumable.examined`, count(examined));
  receipt.put(`${at}.unresumable.limit`, count(limit));
}

/** A Session's `writeRevision`: the database hash, a dot and a safe integer (`sessionRevision`), in quotes. */
export const REVISION: Leaf = { width: CURSOR_DATABASE_HASH_LENGTH + 1 + String(Number.MAX_SAFE_INTEGER).length + 2 };

export const EXECUTION_STATUSES = everyCode<ExecutionStatus>({ completed: true });

/** Of what a receipt says of a Session, the parts nobody can read: what each would say is then left out. */
export const UNREADABLE_PARTS = subsetOf("changedFiles", "verification");

/** Which Session was written and what it is now; everything else of it is read with work_get_session. */
export const SESSION = {
  id: ID,
  idOmitted: oneOf("too_wide"),
  executionStatus: oneOf(...EXECUTION_STATUSES),
  startedAt: INSTANT,
  completedAt: INSTANT,
  updatedAt: INSTANT,
  writeRevision: REVISION,
  verificationStatus: oneOf(...VERIFICATION_STATUSES),
  partiallyVerified: TRUE,
  changedFilesCount: COUNT,
  unreadable: UNREADABLE_PARTS,
  voidedAt: INSTANT,
} as const satisfies Shape;

/** A stored time as it is, or the unknown code for text an import put there: a time that is held is never silent. */
export const storedInstant = (value: unknown): string | undefined =>
  value === undefined || value === null ? undefined : (instant(value) ?? UNKNOWN_CODE);

/** How many changed files the Session holds, and which of the two parts a receipt says nothing of: nobody can read it. */
export function readableParts({ changedFiles, unreadable = [] }: WorkSessionRecord) {
  const parts = unreadable.filter((part) => part === "changedFiles" || part === "verification");
  return {
    changedFilesCount: parts.includes("changedFiles") ? undefined : count(changedFiles.length),
    unreadable: parts.length > 0 ? parts : undefined,
  };
}

/** The stored value is always "completed": left out where the work goes on, or nobody can read whether it does. */
export function finishedStatus(session: WorkSessionRecord): ExecutionStatus | undefined {
  const { verificationStatus } = recordedVerification(session);
  return verificationStatus === "in_progress" || verificationStatus === "unreadable"
    ? undefined
    : session.executionStatus;
}

export function putSession(receipt: Holding<{ readonly session: typeof SESSION }>, session: WorkSessionRecord): void {
  const id = within(session.id, ID);
  receipt.put("session.id", id);
  if (!id) receipt.put("session.idOmitted", "too_wide");
  receipt.put("session.executionStatus", finishedStatus(session));
  receipt.put("session.startedAt", storedInstant(session.startedAt));
  receipt.put("session.completedAt", storedInstant(session.completedAt));
  receipt.put("session.updatedAt", storedInstant(session.updatedAt));
  // What the next private selection of this Session is made against.
  receipt.put("session.writeRevision", within(session.writeRevision, REVISION));
  const { changedFilesCount, unreadable } = readableParts(session);
  receipt.put("session.verificationStatus", session.verification?.status);
  receipt.put("session.partiallyVerified", recordedVerification(session).partiallyVerified);
  receipt.put("session.changedFilesCount", changedFilesCount);
  receipt.put("session.unreadable", unreadable);
  if (session.voided) receipt.put("session.voidedAt", storedInstant(session.voided.at) ?? UNKNOWN_CODE);
}

/**
 * What structuredContent holds beside a receipt with a `session` (`buildSessionStructuredContent`, kept for clients
 * that read them): `sessionId`, `executionStatus`, `changedFilesCount`, `verification`. Their widest JSON text,
 * separators included.
 */
export const STRUCTURED_EXTRA =
  `,"sessionId":`.length +
  ID.width +
  `,"executionStatus":"completed"`.length +
  `,"changedFilesCount":`.length +
  COUNT.width +
  `,"verification":{"status":""}`.length +
  Math.max(...VERIFICATION_STATUSES.map((status) => status.length));

/** The widest answer of a shape in either channel: bound(σ), and for one with a `session` what structuredContent adds. */
const answerBound = (shape: Shape): number => boundOf(shape) + ("session" in shape ? STRUCTURED_EXTRA : 0);

/** The static bound of each outcome of an operation, from its table of shapes. */
export const answerBounds = <Outcome extends string>(
  shapes: Readonly<Record<Outcome, Shape>>,
): Record<Outcome, number> =>
  Object.fromEntries(Object.entries<Shape>(shapes).map(([outcome, shape]) => [outcome, answerBound(shape)])) as Record<
    Outcome,
    number
  >;

/** How many values were masked, by kind; never a value or a part of one. */
export const REDACTIONS = {
  total: COUNT,
  byKind: Object.fromEntries(SENSITIVE_DATA_KINDS.map((kind) => [kind, COUNT])) as Record<SensitiveDataKind, Leaf>,
} as const satisfies Shape;

/** Only when something was masked; a kind this version does not know is in `total` alone. */
export function putRedactions(
  receipt: Holding<{ readonly redactions: typeof REDACTIONS }>,
  redactions: RedactionSummary | undefined,
): void {
  if (count(redactions?.total) === 0) return;
  receipt.put("redactions.total", count(redactions?.total));
  for (const kind of SENSITIVE_DATA_KINDS) {
    const masked = count(redactions?.byKind?.[kind]);
    if (masked > 0) receipt.put(`redactions.byKind.${kind}`, masked);
  }
}

/** A field as the product names it: `summary`, `workSummary.outcomes`, `gaps[3]`; an imported text may be anything. */
const FIELD_PATH_FORM = /^[A-Za-z]+(?:\.[A-Za-z]+)*(?:\[\d+\])?$/;
const FIELD_PATH: Leaf = { width: 42 };
/** The store lists at most this many fields of one write. */
const MAX_FIELDS = 10;

/**
 * `<private>` tags a write stored as text: the fields that hold them and how many. `fieldsOmitted` counts names that
 * are no field path.
 */
export const PRIVATE_TAGS = {
  fields: { width: 2 + MAX_FIELDS * FIELD_PATH.width + (MAX_FIELDS - 1) } as Leaf,
  fieldsOmitted: COUNT,
  unclosed: COUNT,
  stray: COUNT,
} as const satisfies Shape;

export function putPrivateTags(
  receipt: Holding<{ readonly privateTagWarnings: typeof PRIVATE_TAGS }>,
  tags: { fields?: readonly string[]; unclosed?: number; stray?: number } | undefined,
): void {
  if (!tags) return;
  const named = Array.isArray(tags.fields) ? (tags.fields as readonly unknown[]) : [];
  const fields = named
    .map((field) => within(field, FIELD_PATH))
    .filter((field): field is string => field !== undefined && FIELD_PATH_FORM.test(field))
    .slice(0, MAX_FIELDS);
  receipt.put("privateTagWarnings.fields", fields);
  if (named.length > fields.length)
    receipt.put("privateTagWarnings.fieldsOmitted", count(named.length - fields.length));
  receipt.put("privateTagWarnings.unclosed", count(tags.unclosed));
  if (count(tags.stray) > 0) receipt.put("privateTagWarnings.stray", count(tags.stray));
}

/** Nothing was read or written: the project is not recorded, or for `cause`. */
export const SKIPPED = {
  outcome: oneOf("skipped"),
  projectStatus: oneOf(...PROJECT_STATUSES),
  matchingProjects: COUNT,
  cause: oneOf(...REFUSAL_CAUSES),
  server: SERVER,
} as const satisfies Shape;

export function skippedReceipt(
  result: { projectStatus: PolicyStatus; cause?: RefusalCause },
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const receipt = new Receipt(SKIPPED);
  receipt.put("outcome", "skipped");
  receipt.put("projectStatus", result.projectStatus);
  if (count(around.matchingProjects) > 0) receipt.put("matchingProjects", count(around.matchingProjects));
  if (result.cause) receipt.put("cause", result.cause);
  putServer(receipt, around.server);
  return receipt.value;
}

/** The id the request names matched nothing; the request holds it, so it is not sent back. */
export const NOT_FOUND = {
  outcome: oneOf("not_found"),
  idRule: oneOf(ID_RULE),
  server: SERVER,
} as const satisfies Shape;

export function notFoundReceipt(around: ReceiptSurroundings): Record<string, unknown> {
  const receipt = new Receipt(NOT_FOUND);
  receipt.put("outcome", "not_found");
  receipt.put("idRule", ID_RULE);
  putServer(receipt, around.server);
  return receipt.value;
}

const NOT_READABLE =
  "What is stored there cannot be read, so changing a part of it would lose the rest. Nothing was written.";
const SEND_WHOLE_FILES =
  "Send changedFiles, changedFilesProvenance and changedFileChanges whole, with changedFilesMode=replace; the history keeps the old text.";
/** What to send in place of a part of a stored value nobody can read. */
const SEND_WHOLE: Readonly<Record<PartlyWrittenField, string>> = {
  workSummary: `${NOT_READABLE} Send all five sections with mode=replace; the history keeps the old text.`,
  changedFiles: `${NOT_READABLE} ${SEND_WHOLE_FILES}`,
  changedFilesProvenance: `${NOT_READABLE} ${SEND_WHOLE_FILES}`,
  changedFileChanges: `${NOT_READABLE} ${SEND_WHOLE_FILES}`,
  sections: `${NOT_READABLE} Send the whole page in sections.`,
};
export const VALUE_UNREADABLE = {
  outcome: oneOf("stored_value_unreadable"),
  field: oneOf(...(Object.keys(SEND_WHOLE) as PartlyWrittenField[])),
  say: oneOf(...Object.values(SEND_WHOLE)),
  server: SERVER,
} as const satisfies Shape;

export function valueUnreadableReceipt(
  { outcome, field }: StoredValueUnreadableResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const receipt = new Receipt(VALUE_UNREADABLE);
  receipt.put("outcome", outcome);
  receipt.put("field", field);
  receipt.put("say", SEND_WHOLE[field]);
  putServer(receipt, around.server);
  return receipt.value;
}

const SOURCES_NOT_READABLE =
  "The saved list of this request's source Sessions cannot be read, so what you cite cannot be checked. Nothing was written and the request is as it was. Do not send it again. Tell the user, who can cancel this request and make a new one.";
/** A save for a request whose sources nobody can read. */
export const SOURCES_UNREADABLE = {
  outcome: oneOf("stored_value_unreadable"),
  field: oneOf("sourceSessionIds"),
  say: oneOf(SOURCES_NOT_READABLE),
  server: SERVER,
} as const satisfies Shape;

export function sourcesUnreadableReceipt(
  { outcome, field }: StoredValueUnreadableResult<RequestListField>,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const receipt = new Receipt(SOURCES_UNREADABLE);
  receipt.put("outcome", outcome);
  receipt.put("field", field);
  receipt.put("say", SOURCES_NOT_READABLE);
  putServer(receipt, around.server);
  return receipt.value;
}

/** What a project still has waiting for Knowledge candidates, and how many requests nobody can read the Sessions of. */
export const BACKLOG = {
  uncoveredSessions: COUNT,
  highValueSessions: COUNT,
  unreadableRequests: COUNT,
} as const satisfies Shape;

export function putBacklog<Path extends "remaining" | "next.remaining">(
  receipt: { put(path: `${Path}.${keyof typeof BACKLOG}`, value: number): void },
  path: Path,
  backlog: KnowledgeCandidateBacklogCounts,
): void {
  receipt.put(`${path}.uncoveredSessions`, count(backlog.uncoveredSessions));
  receipt.put(`${path}.highValueSessions`, count(backlog.highValueSessions));
  if (backlog.unreadableRequests) receipt.put(`${path}.unreadableRequests`, count(backlog.unreadableRequests));
}

/** A key that stands for something else, or, with a cause, for something nobody can read. */
export const KEY_CONFLICT = {
  outcome: oneOf("idempotency_conflict"),
  cause: oneOf("unconfirmed"),
  server: SERVER,
} as const satisfies Shape;

export function keyConflictReceipt(
  { outcome, cause }: ReplayConflictResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const receipt = new Receipt(KEY_CONFLICT);
  receipt.put("outcome", outcome);
  receipt.put("cause", cause);
  putServer(receipt, around.server);
  return receipt.value;
}

/** An answer that is only a code: the description says what each means and what to do. */
export const codeOnly = (outcome: string) => ({ outcome: oneOf(outcome), server: SERVER });

export function codeReceipt(outcome: string, around: ReceiptSurroundings): Record<string, unknown> {
  const receipt = new Receipt(codeOnly(outcome));
  receipt.put("outcome", outcome);
  putServer(receipt, around.server);
  return receipt.value;
}
