import {
  AGENT_ANSWER_CHARACTERS,
  APPLIES_TO_GLOB_WILDCARDS_FIX,
  isOverComplexAppliesToGlob,
  MAX_APPLIES_TO_ENTRIES,
  MAX_APPLIES_TO_ENTRY_LENGTH,
  MAX_CHANGED_PATH_LENGTH,
  isSafeRepositoryUrl,
  SESSION_DIAGRAM_KINDS,
  SESSION_READ_FIELDS,
  CHANGED_FILE_SOURCES,
  CHANGED_FILE_CHANGE_STATUSES,
  CHANGED_FILES_MODES,
  HOTSPOT_GROUPS,
  KNOWLEDGE_CONVENTION_ACTORS,
  KNOWLEDGE_CONVENTION_WITHDRAWAL_REASONS,
  KNOWLEDGE_FEEDBACK_KINDS,
  SESSION_VERIFICATION_FILTERS,
  KNOWLEDGE_KINDS,
  KNOWLEDGE_STATUSES,
  METADATA_BACKFILL_REQUEST_STATUSES,
  METADATA_BACKFILL_SCOPE_TYPES,
  PROJECT_STATUSES,
  REPORT_EXPORT_FORMATS,
  REPORT_EVIDENCE_KINDS,
  CALENDAR_RANGE_RULES,
  isCalendarDate,
  isCalendarRangeIssue,
  readingZone,
  resolveCalendarRange,
  type CalendarRangeRule,
  REPORT_PERIODS,
  REPORT_SYNTHESIS_SCOPE_TYPES,
  REPORT_SYNTHESIS_STATUSES,
  SESSION_SUMMARY_UPDATE_MODES,
  KNOWLEDGE_PAGE_AUTHORS,
  KNOWLEDGE_PAGE_DEFAULTS,
  KNOWLEDGE_PAGE_INSUFFICIENT,
  KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT,
  KNOWLEDGE_PAGE_MAX_CONTENT_CHARS,
  KNOWLEDGE_PAGE_MAX_SECTIONS,
  REPORT_BLOCK_SOURCE_SESSION_LIMIT,
  REPORT_SOURCE_SESSION_LIMIT,
  SESSION_DECISION_ORIGINS,
  SESSION_DECISION_REVIEW_STATUSES,
  OUTSTANDING_ITEM_STATUSES,
  OUTSTANDING_ITEMS_PAGE_LIMIT,
  OUTSTANDING_ITEM_CLOSED_BY,
  AGENT_REVIEW_KNOWLEDGE_OUTCOMES,
  AGENT_REVIEW_PAGE_REASONS,
  AGENT_REVIEW_REQUEST_STATUSES,
  AGENT_REVIEW_RESULT_OUTCOMES,
  OUTSTANDING_CLEANUP_REQUEST_STATUSES,
  OUTSTANDING_CLEANUP_PROPOSAL_KINDS,
  OUTSTANDING_CLEANUP_PROPOSAL_STATUSES,
  OUTSTANDING_CLEANUP_VERDICT_STATUSES,
  MAX_OUTSTANDING_ITEM_BATCH_SIZE,
  WORK_SUMMARY_DECISION_ORIGINS,
  WORK_REPORT_PERIODS,
  WORK_SUMMARY_UPDATE_MODES,
  WORK_EVENT_TYPES,
  VERIFICATION_GAP_MAX_LENGTH,
  VERIFICATION_GAPS_MAX_ITEMS,
  VERIFICATION_STATUSES,
  INSIGHT_AVAILABILITIES,
  INSIGHT_PROVIDER_EXECUTIONS,
  PROJECT_DATA_IMPORT_STRATEGIES,
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_TABLES,
  boundedText,
  readInstant,
  readStoredJsonTimes,
  storedTimeGroupLine,
  StoredTimeFindings,
  TIME_COLUMN_LIST,
  TIME_COLUMNS,
  TIME_JSON_FIELDS,
  timeJsonFieldColumn,
  AGENT_REVIEW_ITEM_KINDS,
  ATTENTION_KINDS,
  isTimeZone,
  reportCalendarIssue,
  type StoredTimeFinding,
  type WorkReportPeriod,
  MAX_PROJECT_DATA_ROWS,
} from "@work-intelligence/core";
import { z } from "zod";
import { parseArchitectureDiagram } from "./architecture-diagram.js";
import { reportPresentationStateSchema } from "./report-presentation.js";
import { knowledgePageHeadingSchema, sessionReferenceSchema, storedRecordIdSchema } from "./stored-names.js";
export { storedShapeOf } from "./stored-names.js";
export { attentionQuerySchema, updateAttentionPreferenceSchema } from "./attention.js";
export { usageScanRequestSchema } from "./usage.js";
import { cursorSchema } from "./cursor.js";
import { COMMIT_PREFIX_MESSAGE, COMMIT_PREFIX_PATTERN, isValidBranchName, MAX_BRANCH_LENGTH } from "./git-facts.js";
export {
  COMMIT_PREFIX_SOURCE,
  isCommitPrefix,
  isFullOid,
  isValidBranchName,
  isWorktreeName,
  MAX_BRANCH_LENGTH,
  MAX_WORKTREE_NAME_LENGTH,
} from "./git-facts.js";
import { NAMED_KEY_LIMIT } from "./unrecognized-keys.js";
import {
  BACKFILL_CONTEXT_PAGE_LIMIT,
  BACKFILL_PREVIEW_PAGE_LIMIT,
  BACKFILL_REQUESTS_PAGE_LIMIT,
  CLEANUP_REQUESTS_PAGE_LIMIT,
  KNOWLEDGE_ITEMS_PAGE_LIMIT,
  REPORT_ANSWER_MAX_CHARACTERS,
  REPORT_SOURCES_PAGE_LIMIT,
  SESSION_DIGESTS_PAGE_LIMIT,
  SYNTHESIS_REQUESTS_PAGE_LIMIT,
} from "./agent-page-limits.js";
export { cursorSchema } from "./cursor.js";
export {
  CLEANUP_CONTEXT_ITEMS_PAGE_LIMIT,
  CLEANUP_CONTEXT_SESSIONS_PAGE_LIMIT,
  CLEANUP_REQUESTS_PAGE_LIMIT,
  KNOWLEDGE_ITEMS_PAGE_LIMIT,
  LIGHTEST_CLEANUP_CONTEXT_ITEM,
  LIGHTEST_CLEANUP_CONTEXT_SESSION,
  BACKFILL_CONTEXT_PAGE_LIMIT,
  BACKFILL_PREVIEW_PAGE_LIMIT,
  BACKFILL_REQUESTS_PAGE_LIMIT,
  LIGHTEST_BACKFILL_ITEM,
  LIGHTEST_BACKFILL_REQUEST,
  LIGHTEST_CLEANUP_REQUEST,
  LIGHTEST_REVIEW_CONTEXT_ITEM,
  REVIEW_CONTEXT_PAGE_LIMIT,
  LIGHTEST_KNOWLEDGE_ITEM,
  LIGHTEST_REPORT_SOURCE,
  LIGHTEST_SESSION_DIGEST,
  LIGHTEST_SYNTHESIS_REQUEST,
  REPORT_ANSWER_MAX_CHARACTERS,
  REPORT_SOURCES_PAGE_LIMIT,
  SESSION_DIGESTS_PAGE_LIMIT,
  SYNTHESIS_REQUESTS_PAGE_LIMIT,
} from "./agent-page-limits.js";
export { flattenInputError } from "./union-errors.js";
export {
  findUnrecognizedKeys,
  objectFieldSchema,
  namedUnrecognizedKeys,
  safeParseStrict,
  unrecognizedKeysMessage,
  validationIssueMessage,
  type StrictParseResult,
  type UnrecognizedKeys,
} from "./unrecognized-keys.js";
export {
  FILE_HISTORY_SESSION_LIMIT,
  fileHistoryQuerySchema,
  fileHistoryQuerySchemaBase,
  isRepositoryRelativePath,
} from "./file-history.js";
export { relatedWorkQuerySchema } from "./related-work.js";
export {
  DESKTOP_BACKEND_ACTIVITIES,
  DESKTOP_INTEGRITY_CHECK_FAILED_DETAIL,
  DATABASE_INITIALIZATION_ERROR_CODES,
  type DatabaseInitializationErrorCode,
  DESKTOP_BACKEND_ERROR_CODES,
  DESKTOP_CHILD_PROTOCOL_VERSION,
  desktopChildMessageSchema,
  desktopDatabaseIdentitySchema,
  desktopFactsSchema,
  SHELL_LANGUAGE_PREFERENCES,
  SHELL_LOCALES,
  type ShellLanguagePreference,
  desktopParentMessageSchema,
  desktopPreflightResultSchema,
  parseDesktopChildMessage,
  parseDesktopParentMessage,
  type DesktopBackendActivity,
  type DesktopBackendErrorCode,
  type DesktopCopyResultMessage,
  type DesktopInspectedBackup,
  type DesktopInspectResultMessage,
  type DesktopRestoreResultMessage,
  type DesktopBackupCompareResultMessage,
  type DesktopRestoreExpectation,
  type DesktopBackupRootsResultMessage,
  type DesktopMaintainResultMessage,
  type DesktopMaintenanceHintMessage,
  DESKTOP_MAX_BACKUP_ROOTS,
  DESKTOP_MAX_RESTORE_REMAPS,
  DESKTOP_MAX_INSPECTED_BACKUPS,
  type DesktopChildMessage,
  type DesktopDatabaseIdentity,
  type DesktopFacts,
  type DesktopHelloMessage,
  type DesktopParentMessage,
  type DesktopPreflightResultMessage,
  type DesktopReadyMessage,
  type DesktopStartMessage,
  type ParsedDesktopMessage,
} from "./desktop-child-protocol.js";
export { upgradeRunVerdict, upgradeRunIdSchema, upgradeRunSchema, type UpgradeRun } from "./upgrade-fence.js";
export { upgradeStopSchema, type UpgradeStop } from "./upgrade-stop.js";
export {
  MAX_HANDOFF_ROUTE_LENGTH,
  PORT_HANDOFF_FRAGMENT_KEY,
  SIDE_PANEL_WIDTH_KEYS,
  browserPreferencesSchema,
  decodePortHandoffFragment,
  encodePortHandoffFragment,
  isSafeHandoffRoute,
  openPortSettingsInputSchema,
  sanitizeBrowserPreferences,
  sanitizeHandoffRoute,
  type BrowserPreferences,
  type PortHandoff,
} from "./port-handoff.js";
export {
  reportPresentationStateSchema,
  reportPresentationQuerySchema,
  reportPresentationExportQuerySchema,
  reportPresentationHistoryQuerySchema,
  updateReportPresentationSchema,
} from "./report-presentation.js";
export {
  architectureDiagramSchema,
  parseArchitectureDiagram,
  type ArchitectureDiagram,
} from "./architecture-diagram.js";

export const projectStatusSchema = z.enum(PROJECT_STATUSES);
export const workEventTypeSchema = z.enum(WORK_EVENT_TYPES);
export const staticFileRequestPathSchema = z.string().min(1).max(4_096).startsWith("/");

export const createProjectInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  rootPath: z.string().trim().min(1).max(1_000),
});

const repositoryUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => value === "" || isSafeRepositoryUrl(value), {
    message: "Use an https:// URL without a user name or token.",
  });

export const updateProjectInputSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  status: projectStatusSchema.optional(),
  repositoryUrl: repositoryUrlSchema.nullable().optional(),
});

export const updateProjectLocationInputSchema = z.object({
  rootPath: z.string().trim().min(1).max(1_000),
  confirmedTrackedScope: z.boolean().optional().default(false),
});

/** One grant at a time: the checkout around the project (null ends it), or whether its linked worktrees are followed. */
export const updateProjectGitSourceInputSchema = z.union([
  z.strictObject({ checkoutRoot: z.string().trim().min(1).max(1_000).nullable() }),
  z.strictObject({ followWorktrees: z.boolean() }),
]);

export const deleteProjectInputSchema = z.object({
  confirmationName: z.string().trim().min(1).max(120),
});

/** Permanent Session deletion is a Web/REST-only action and needs an explicit JSON confirmation. */
export const deleteSessionInputSchema = z.object({
  confirm: z.literal(true),
});

/**
 * `expectedVersionCount` is the number of versions the confirmation named: the deletion checks it in its own
 * transaction and refuses (409 `knowledge_page_changed`) when the page has another number of versions by then.
 */
export const deleteKnowledgePageInputSchema = z.object({
  confirm: z.literal(true),
  expectedVersionCount: z.number().int().nonnegative(),
});

export const databaseBackupFileNameSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.sqlite$/)
  .refine((fileName) => !fileName.includes(".."), "Backup file name is invalid.");

export const deleteDatabaseBackupBodySchema = z.object({}).strict();
export const discardStagedImportBodySchema = z.object({}).strict();

export const verificationSchema = z.object({
  status: z.enum(VERIFICATION_STATUSES),
  summary: z.string().max(2_000).optional(),
  gaps: z
    .array(z.string().trim().min(1).max(VERIFICATION_GAP_MAX_LENGTH))
    .max(VERIFICATION_GAPS_MAX_ITEMS)
    .optional()
    .describe("Unverified scope and why."),
});

export const changedFileSourceSchema = z.enum(CHANGED_FILE_SOURCES);
export const changedFilesModeSchema = z.enum(CHANGED_FILES_MODES);
export const changedFileChangeStatusSchema = z.enum(CHANGED_FILE_CHANGE_STATUSES);

export const changedFileProvenanceSchema = z.object({
  path: z.string().trim().min(1).max(MAX_CHANGED_PATH_LENGTH),
  sources: z.array(changedFileSourceSchema).min(1).max(CHANGED_FILE_SOURCES.length),
  references: z.array(z.string().trim().min(1).max(1_000)).max(20).optional(),
});

export const changedFileChangeSchema = z
  .object({
    path: z.string().trim().min(1).max(MAX_CHANGED_PATH_LENGTH),
    status: changedFileChangeStatusSchema,
    previousPath: z.string().trim().min(1).max(MAX_CHANGED_PATH_LENGTH).optional(),
  })
  .superRefine((value, context) => {
    if (value.status === "renamed" && !value.previousPath) {
      context.addIssue({
        code: "custom",
        path: ["previousPath"],
        message: "A renamed file must include previousPath.",
      });
    }
  });

/**
 * The Git facts a write sends. Their form is decided here, once for every writer (`git-facts.ts`): a commit id is hex,
 * a full id or a prefix the server resolves in the project folder, and a branch name is one Git itself would take. What
 * only a repository can say (the prefix names one commit) is asked of it when the write is made.
 */
const gitSchema = z.object({
  branch: z
    .string()
    .max(MAX_BRANCH_LENGTH)
    .refine(isValidBranchName, "branch must be a branch name Git accepts; leave it out when HEAD is detached.")
    .optional(),
  commitSha: z.string().trim().regex(COMMIT_PREFIX_PATTERN, COMMIT_PREFIX_MESSAGE).optional(),
  dirty: z.boolean().optional(),
});

/** How far ahead of the server clock a timestamp may be before it counts as "in the future". */
export const WORK_TIMESTAMP_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * A work time as stored: `readInstant`'s value, the same function import and the upgrade use. A valid time outside UTC
 * years 0000–9999 is refused by that domain (it is never moved into it), before the future check. A future value is
 * rejected with the server time in the message, a business rule beside that contract: an Agent does not know the
 * current time.
 */
export function workTimestampSchema(field: string) {
  return z.string().transform((value, context) => {
    const read = readInstant(value);
    if (read.kind === "outside") {
      context.addIssue({
        code: "custom",
        message: `${field} ${boundedText(value)} is ${read.exact} in UTC, outside the stored range: a time must be in UTC years 0000 to 9999.`,
      });
      return z.NEVER;
    }
    if (read.kind === "unreadable") {
      context.addIssue({
        code: "custom",
        message: `${field} must be an ISO 8601 time with its UTC offset, such as 2026-01-31T09:30:00+08:00.`,
      });
      return z.NEVER;
    }
    const instant = read.value;
    const time = Date.parse(instant);
    const now = Date.now();
    if (time > now + WORK_TIMESTAMP_FUTURE_TOLERANCE_MS) {
      const hoursAhead = ((time - now) / 3_600_000).toFixed(1);
      context.addIssue({
        code: "custom",
        message:
          `${field} ${instant} is ${hoursAhead} h after the server time ` +
          `${new Date(now).toISOString()}. Omit ${field} for work that just finished; otherwise use a time ` +
          "taken from evidence (a transcript or Git timestamp) with its UTC offset. Never estimate it.",
      });
      return z.NEVER;
    }
    return instant;
  });
}

const eventSchema = z.object({
  type: workEventTypeSchema,
  summary: z.string().trim().min(1).max(4_000),
  details: z.record(z.string(), z.unknown()).optional(),
  occurredAt: workTimestampSchema("occurredAt").optional(),
});

const workSummarySectionSchema = z.array(z.string().trim().min(1).max(4_000)).max(20);
export const workSummarySectionsSchema = z.object({
  outcomes: workSummarySectionSchema.describe("成果：確認完成的交付或已解決問題，用語符合證據。"),
  scope: workSummarySectionSchema.describe("範圍：重要 module、API、UI、locale、test 與可確認的變更數量。"),
  decisions: workSummarySectionSchema.describe("決策：只記錄來源明確提及的技術、API、相容性或安全決策；理由不得推測。"),
  verification: workSummarySectionSchema.describe(
    "驗證：實際命令、結果、數量、平台覆蓋、人工確認與未驗證範圍；局部驗證不寫成全面通過。",
  ),
  nextSteps: workSummarySectionSchema.describe(
    "狀態／未結項：只記錄未完成項、限制、證據缺口或未驗證情境；不寫建議、計畫或展望；沒有時用空陣列。",
  ),
});

const workSummaryDecisionInputSchema = z.union([
  z.string().trim().min(1).max(4_000),
  z
    .object({
      text: z.string().trim().min(1).max(4_000),
      origin: z.enum(WORK_SUMMARY_DECISION_ORIGINS),
    })
    .strict(),
]);

export const workSummaryInputSectionsSchema = workSummarySectionsSchema.extend({
  decisions: z.array(workSummaryDecisionInputSchema).max(20),
});

const diagramTitleSchema = z.string().trim().min(1).max(200);
export const diagramContentInputSchemaBase = z.object({
  title: diagramTitleSchema,
  source: z.string().trim().min(1).max(100_000).describe("Architecture JSON v1; see architecture-diagram-v1."),
  kind: z.literal("architecture"),
  formatVersion: z.literal(1),
});

function validateDiagramContent(input: z.infer<typeof diagramContentInputSchemaBase>, context: z.RefinementCtx): void {
  const valid = Boolean(parseArchitectureDiagram(input.source));
  if (!valid)
    context.addIssue({
      code: "custom",
      path: ["source"],
      message: "Invalid diagram source or size for its kind/version.",
    });
}

export const diagramContentInputSchema = diagramContentInputSchemaBase.superRefine(validateDiagramContent);

const knowledgePageSlugSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{1,39}$/, "Use 2–40 lowercase letters, digits, or hyphens.")
  .describe(`Page slug; defaults: ${KNOWLEDGE_PAGE_DEFAULTS.map((page) => page.slug).join(", ")}.`);

const knowledgeIdListSchema = z.array(z.string().trim().min(1).max(200)).max(30);
const appliedKnowledgeIdsSchema = knowledgeIdListSchema
  .optional()
  .describe("Knowledge this work used and found still valid.");
const contradictedKnowledgeIdsSchema = knowledgeIdListSchema
  .optional()
  .describe("Knowledge found no longer true; flagged for review.");

/** One private block the writer selected. The shape is stated here and nowhere else: contracts and guides refer to it. */
const privateBlockSchema = z
  .object({
    field: z.string().trim().min(1).max(40).optional(),
    start: z.number().int().min(0),
    end: z.number().int().min(1),
  })
  .describe(
    "One whole <private>…</private> block: [start, end) in UTF-16 units of the field's text (list: items joined by \\n); field e.g. workSummary.outcomes.",
  );
const privateBlockListSchema = z.array(privateBlockSchema).max(50);
const privateBlocksSchema = privateBlockListSchema.min(1);

/** Blocks the writer selected in the text the fields will hold, against the revision of the Session the writer read. */
export const privateSelectionSchema = z.object({
  baseVersion: z.string().trim().min(1).max(100).describe("writeRevision as last read"),
  blocks: privateBlockListSchema,
});

export const finalizeSessionInputSchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000),
  idempotencyKey: z.string().trim().min(1).max(300),
  title: z.string().trim().min(1).max(300),
  summary: z.string().trim().min(1).max(20_000).describe("One outcome-first sentence; details go in workSummary."),
  workSummary: workSummaryInputSectionsSchema.optional(),
  privateSelection: privateSelectionSchema.optional(),
  externalSessionId: z.string().trim().max(300).optional(),
  agentModel: z.string().trim().min(1).max(100).optional().describe("Your exact model id if stated; else omit."),
  handoffPath: z.string().max(1_000).optional(),
  handoffContent: z.string().max(200_000).optional(),
  events: z.array(eventSchema).max(100).optional(),
  changedFiles: z.array(z.string().max(MAX_CHANGED_PATH_LENGTH)).max(200),
  baselineChangedFiles: z
    .array(z.string().max(MAX_CHANGED_PATH_LENGTH))
    .max(200)
    .optional()
    .describe("Paths changed before this work started; excluded."),
  baselineReEditedFiles: z
    .array(z.string().max(MAX_CHANGED_PATH_LENGTH))
    .max(200)
    .optional()
    .describe("Baseline paths you edited again yourself; the rest stay excluded."),
  changedFilesProvenance: z.array(changedFileProvenanceSchema).max(200).optional(),
  changedFileChanges: z.array(changedFileChangeSchema).max(200).optional(),
  verification: verificationSchema,
  git: gitSchema.optional(),
  startedAt: workTimestampSchema("startedAt")
    .optional()
    .describe("First user message of this segment, from evidence with UTC offset; never estimate; omit when unknown."),
  completedAt: workTimestampSchema("completedAt")
    .optional()
    .describe(
      "Omit for work that just finished. To backfill, give an evidence time (e.g. commit time) with its UTC offset; a local time written with Z shifts it.",
    ),
  parentSessionId: z.string().trim().min(1).max(200).optional().describe("An earlier Session this one continues."),
  relatedSessionIds: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  appliedKnowledgeIds: appliedKnowledgeIdsSchema,
  contradictedKnowledgeIds: contradictedKnowledgeIdsSchema,
  diagrams: z.array(diagramContentInputSchema).max(5).optional().describe("Up to five; see the diagrams guide."),
  maintainedKnowledgePages: z
    .array(knowledgePageSlugSchema)
    .max(10)
    .optional()
    .describe("Knowledge page slugs this work saved or checked (not counted as new data for them)."),
  resolvedOutstandingItemIds: z
    .array(z.string().trim().min(1).max(200))
    .max(200)
    .optional()
    .describe("Same-project pending items this work directly verified as completed."),
  supersededOutstandingItemIds: z
    .array(z.string().trim().min(1).max(200))
    .max(200)
    .optional()
    .describe("Pending items this Session's nextSteps explicitly replace; become not_needed."),
});

export const sessionSummaryUpdateModeSchema = z.enum(SESSION_SUMMARY_UPDATE_MODES);
export const workSummaryUpdateModeSchema = z.enum(WORK_SUMMARY_UPDATE_MODES);

export const mcpFinalizeSessionInputSchema = finalizeSessionInputSchema.extend({
  workSummary: workSummaryInputSectionsSchema.extend({
    nextSteps: workSummarySectionsSchema.shape.nextSteps.default([]),
  }),
});

export const updateSessionSummaryInputSchema = z.object({
  sessionId: z.string().trim().min(1).max(200),
  idempotencyKey: z.string().trim().min(1).max(300),
  mode: sessionSummaryUpdateModeSchema.default("replace"),
  summary: z.string().trim().min(1).max(20_000),
  privateSelection: privateSelectionSchema.optional(),
});

const workSummaryPatchSchema = workSummaryInputSectionsSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, "At least one workSummary section is required.");

export const updateSessionWorkSummaryInputSchemaBase = z.object({
  sessionId: z.string().trim().min(1).max(200),
  idempotencyKey: z.string().trim().min(1).max(300),
  mode: workSummaryUpdateModeSchema.default("replace"),
  workSummary: z.union([workSummaryInputSectionsSchema, workSummaryPatchSchema]),
  privateSelection: privateSelectionSchema.optional(),
});

export const updateSessionWorkSummaryInputSchema = updateSessionWorkSummaryInputSchemaBase.superRefine(
  (value, context) => {
    if (value.mode === "replace" && !workSummaryInputSectionsSchema.safeParse(value.workSummary).success) {
      context.addIssue({
        code: "custom",
        path: ["workSummary"],
        message: 'replace mode requires all five workSummary sections; to change only some, send mode="patch".',
      });
    }
  },
);

const recallPathsSchema = z.array(z.string().trim().min(1).max(MAX_CHANGED_PATH_LENGTH)).max(20);

export const contextQuerySchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000).optional(),
  task: z.string().trim().min(1).max(500).optional(),
  paths: recallPathsSchema.optional(),
  linkedSessionIds: z
    .array(z.string().trim().min(1).max(200))
    .max(20)
    .refine((ids) => new Set(ids).size === ids.length, "linkedSessionIds must be distinct.")
    .optional(),
});

export const sessionDecisionListQuerySchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000).optional(),
  status: z.enum(["pending", "all", "agent_reviewed"]).default("pending"),
  retired: z.enum(["exclude", "include", "only"]).default("exclude"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const sessionDecisionReviewFields = {
  decisionId: z.string().trim().min(1).max(200),
  projectRoot: z.string().trim().min(1).max(1_000),
};

export const reviewSessionDecisionInputSchema = z.discriminatedUnion("reviewStatus", [
  z.object({ ...sessionDecisionReviewFields, reviewStatus: z.literal("confirmed") }).strict(),
  z.object({ ...sessionDecisionReviewFields, reviewStatus: z.literal("rejected") }).strict(),
  z
    .object({
      ...sessionDecisionReviewFields,
      reviewStatus: z.literal("promoted"),
      knowledgeId: z.string().trim().min(1).max(200),
    })
    .strict(),
]);

export const outstandingItemListQuerySchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000).optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  status: z.enum(OUTSTANDING_ITEM_STATUSES).default("pending"),
  /** Only the items of this source Session, by its full id. */
  sourceSessionId: z.string().trim().min(1).max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(0).max(100).default(20),
});

/**
 * The Agent's walk of the items: by cursor only. `limit` is at most L = floor((B - F) / w_min), the most items one
 * answer can hold (`OUTSTANDING_ITEMS_PAGE_LIMIT`); without it a page is filled up to the answer's budget.
 */
export const mcpOutstandingItemListQuerySchema = outstandingItemListQuerySchema
  .omit({ projectId: true, page: true, pageSize: true })
  .extend({
    cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
    limit: z.coerce.number().int().min(1).max(OUTSTANDING_ITEMS_PAGE_LIMIT).optional(),
  })
  .strict();

export const updateOutstandingItemStatusInputSchema = z.object({
  itemId: z.string().trim().min(1).max(200),
  status: z.enum(OUTSTANDING_ITEM_STATUSES),
});

/** The viewer's IANA zone for the calendar dates of a read (REST only; Agents read in the server's zone). */
const timeZoneSchema = z.string().trim().max(64).refine(isTimeZone, "Use an IANA time zone name such as Asia/Taipei.");

/** A real calendar date (YYYY-MM-DD that exists: not 2026-02-30), checked by core. */
const calendarDateSchema = z.string().refine(isCalendarDate, "Use a calendar date (YYYY-MM-DD) that exists.");

/**
 * The range rule of a read, checked by the core resolver the store applies too: in order, within the rule's length,
 * the defaults filled in the zone the read uses (none when a page continues: `cursor`). The ends themselves are checked by
 * `calendarDateSchema`.
 */
function checkCalendarRange(rule: CalendarRangeRule) {
  return (
    value: { from?: string; to?: string; timeZone?: string; cursor?: string },
    context: z.RefinementCtx,
  ): void => {
    if ([value.from, value.to].some((date) => date !== undefined && !isCalendarDate(date))) return;
    if (value.timeZone !== undefined && !isTimeZone(value.timeZone)) return;
    const range = resolveCalendarRange(value, readingZone(value.timeZone), rule, value.cursor ? undefined : Date.now());
    if (isCalendarRangeIssue(range)) context.addIssue({ code: "custom", path: [range.field], message: range.reason });
  };
}

const outstandingClosedByFilterSchema = z.preprocess(
  (value) => (typeof value === "string" ? value.split(",") : value),
  z.array(z.enum(OUTSTANDING_ITEM_CLOSED_BY)).min(1).max(OUTSTANDING_ITEM_CLOSED_BY.length),
);

const webOutstandingItemFilterShape = {
  from: calendarDateSchema.optional(),
  to: calendarDateSchema.optional(),
  timeZone: timeZoneSchema.optional(),
  closedBy: outstandingClosedByFilterSchema.optional(),
};

/** The rules both list reads share: a closer filter needs a closed status, and the date range is an open range. */
function refineOutstandingFilters<
  T extends z.ZodType<{ status: string; closedBy?: unknown; from?: string; to?: string; timeZone?: string }>,
>(schema: T): T {
  return schema
    .refine((value) => !value.closedBy || value.status !== "pending", {
      message: "closedBy applies only to completed or not_needed items.",
      path: ["closedBy"],
    })
    .superRefine(checkCalendarRange(CALENDAR_RANGE_RULES.open)) as T;
}

export const webOutstandingItemListQuerySchema = refineOutstandingFilters(
  outstandingItemListQuerySchema.extend(webOutstandingItemFilterShape),
);

/** The same filters without paging, plus the select-all walk's cursor and page size (default and maximum 5,000). */
export const webOutstandingItemIdsQuerySchema = refineOutstandingFilters(
  outstandingItemListQuerySchema.omit({ page: true, pageSize: true }).extend({
    ...webOutstandingItemFilterShape,
    cursor: cursorSchema.optional(),
    limit: z.coerce.number().int().min(1).max(5_000).optional(),
  }),
);

export const batchUpdateOutstandingItemStatusInputSchema = z
  .object({
    itemIds: z
      .array(z.string().trim().min(1).max(200))
      .min(1)
      .max(MAX_OUTSTANDING_ITEM_BATCH_SIZE)
      .refine((ids) => new Set(ids).size === ids.length, "Item ids must be unique."),
    status: z.enum(OUTSTANDING_ITEM_STATUSES),
    expectedStatus: z.enum(OUTSTANDING_ITEM_STATUSES).optional(),
  })
  .strict();

const resolveOutstandingItemIdListSchema = z
  .array(z.string().trim().min(1).max(200))
  .max(200)
  .refine((ids) => new Set(ids).size === ids.length, "Item ids must be unique.");

export const resolveOutstandingItemsInputSchemaBase = z
  .object({
    sessionId: z.string().trim().min(1).max(200).describe("The finalized Session whose own work verified the items."),
    resolvedOutstandingItemIds: resolveOutstandingItemIdListSchema
      .optional()
      .describe("Pending items this Session's work directly verified as completed."),
    supersededOutstandingItemIds: resolveOutstandingItemIdListSchema
      .optional()
      .describe(
        "Pending items this Session's nextSteps explicitly replaced; they become not_needed. Needs a non-empty stored nextSteps.",
      ),
  })
  .strict();

export const resolveOutstandingItemsInputSchema = resolveOutstandingItemsInputSchemaBase.refine(
  (value) => (value.resolvedOutstandingItemIds?.length ?? 0) + (value.supersededOutstandingItemIds?.length ?? 0) > 0,
  { message: "Provide at least one item id to resolve or supersede." },
);

const recallDateRangeFields = {
  from: calendarDateSchema
    .optional()
    .describe("Only records dated on or after this calendar day (YYYY-MM-DD, server time zone)."),
  to: calendarDateSchema
    .optional()
    .describe("Only records dated on or before this calendar day (YYYY-MM-DD, server time zone)."),
};

export const recallQuerySchemaBase = z.object({
  q: z.string().trim().min(1).max(500).optional(),
  paths: recallPathsSchema.optional(),
  projectRoot: z.string().trim().min(1).max(1_000).optional(),
  limit: z.number().int().min(1).max(30).optional(),
  types: z
    .array(z.enum(["session", "knowledge"]))
    .min(1)
    .optional(),
  ...recallDateRangeFields,
});

export const recallQuerySchema = recallQuerySchemaBase
  .refine((value) => Boolean(value.q) || (value.paths?.length ?? 0) > 0, { message: "Provide q, paths, or both." })
  .superRefine(checkCalendarRange(CALENDAR_RANGE_RULES.open));

export const searchQuerySchemaBase = z.object({
  q: z.string().trim().min(1).max(500),
  projectRoot: z.string().trim().min(1).max(1_000).optional(),
  ...recallDateRangeFields,
});

export const searchQuerySchema = searchQuerySchemaBase.superRefine(checkCalendarRange(CALENDAR_RANGE_RULES.open));

export const timelineQuerySchema = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000).optional(),
    projectId: z.string().trim().min(1).max(200).optional(),
    ...recallDateRangeFields,
    limit: z.coerce.number().int().min(1).max(2_000).default(500),
    cursor: cursorSchema.optional(),
    timeZone: timeZoneSchema.optional(),
  })
  .strict()
  .superRefine(checkCalendarRange(CALENDAR_RANGE_RULES.timeline));

export const activityQuerySchema = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000).optional(),
    projectId: z.string().trim().min(1).max(200).optional(),
    from: calendarDateSchema,
    to: calendarDateSchema,
    timeZone: timeZoneSchema.optional(),
  })
  .strict()
  .superRefine(checkCalendarRange(CALENDAR_RANGE_RULES.activity));

export const hotspotQuerySchema = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000).optional(),
    projectId: z.string().trim().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    groupBy: z.enum(HOTSPOT_GROUPS).optional(),
    ...recallDateRangeFields,
    timeZone: timeZoneSchema.optional(),
  })
  .strict()
  .superRefine(checkCalendarRange(CALENDAR_RANGE_RULES.open));
export const hotspotSessionsQuerySchema = z
  .object({
    projectId: z.string().trim().min(1).max(200),
    // Not trimmed: a space can be part of a file name.
    path: z.string().min(1).max(MAX_CHANGED_PATH_LENGTH),
    cursor: cursorSchema.optional(),
    limit: z.number().int().min(1).max(100).optional(),
    ...recallDateRangeFields,
    timeZone: timeZoneSchema.optional(),
  })
  .strict()
  .superRefine(checkCalendarRange(CALENDAR_RANGE_RULES.open));
const listPageSizeSchema = z.union([z.literal(0), z.number().int().min(1).max(100)]);

const voidedFilterSchema = z.enum(["exclude", "include", "only"]);

export const sessionsQuerySchema = z
  .object({
    q: z.string().trim().max(500).optional(),
    projectId: z.string().trim().min(1).max(200).optional(),
    agent: z.string().trim().min(1).max(100).optional(),
    voided: voidedFilterSchema.default("exclude"),
    verification: z.enum(SESSION_VERIFICATION_FILTERS).optional(),
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
    timeZone: timeZoneSchema.optional(),
    page: z.number().int().min(1).max(10_000).default(1),
    pageSize: listPageSizeSchema.default(10),
  })
  .superRefine(checkCalendarRange(CALENDAR_RANGE_RULES.open));

/** The Sessions list by cursor: the same filters, no page numbers, `limit` rows per page (default 50). */
export const sessionsCursorQuerySchema = z
  .object({
    q: z.string().trim().max(500).optional(),
    projectId: z.string().trim().min(1).max(200).optional(),
    agent: z.string().trim().min(1).max(100).optional(),
    voided: voidedFilterSchema.default("exclude"),
    verification: z.enum(SESSION_VERIFICATION_FILTERS).optional(),
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
    timeZone: timeZoneSchema.optional(),
    cursor: cursorSchema.optional(),
    limit: z.number().int().min(1).max(100).optional(),
    page: z.undefined({ error: "page and pageSize belong to page-number mode; leave them out with cursor or limit." }),
    pageSize: z.undefined({
      error: "page and pageSize belong to page-number mode; leave them out with cursor or limit.",
    }),
  })
  .superRefine(checkCalendarRange(CALENDAR_RANGE_RULES.open));

export const threadListQuerySchema = z.object({
  q: z.string().trim().max(500).optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  cursor: cursorSchema.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const threadOwedQuerySchema = z.object({
  sessionId: z.string().trim().min(1).max(200),
  cursor: cursorSchema.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const threadSegmentQuerySchema = threadOwedQuerySchema.extend({
  after: z.string().trim().min(1).max(200),
  before: z.string().trim().min(1).max(200),
});

const projectRootSchema = z.string().trim().min(1).max(1_000);
const projectIdSchema = z.string().trim().min(1).max(200);
/** The value of each project key, for a read that was given the form its operation does not declare. */
export const projectScopeValueSchemas = { projectRoot: projectRootSchema, projectId: projectIdSchema };

export const projectStatusQuerySchema = z.object({
  projectRoot: projectRootSchema,
});

export const agentReadsQuerySchema = z.object({
  projectId: z.string().trim().min(1).max(200).optional(),
  agent: z.string().trim().min(1).max(100).optional(),
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: z.number().int().min(1).max(100).default(20),
});

export const agentReadStatsQuerySchema = z.object({
  projectId: z.string().trim().min(1).max(200).optional(),
  agentClient: z.string().trim().min(1).max(100).optional(),
});

export const SESSION_REVISION_LENGTH = 16;
const SESSION_REVISION_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${SESSION_REVISION_LENGTH}}$`);

export const sessionDetailQuerySchemaBase = z.object({
  sessionId: z.string().trim().min(1).max(200),
  includeRawSnapshots: z.boolean().default(false),
  view: z.enum(["completion", "handoff"]).optional(),
  select: z.array(z.enum(SESSION_READ_FIELDS)).min(1).max(SESSION_READ_FIELDS.length).optional(),
  knownRevision: z
    .string()
    .regex(SESSION_REVISION_PATTERN)
    .optional()
    .describe(
      "The revision of this Session's body that you still hold in full in this context. If it still matches, the result is session_unchanged without the body. Never pass it for content you no longer hold.",
    ),
  linksCursor: cursorSchema.optional().describe("links.completeness.nextCursor of an earlier read."),
});
export const sessionDetailQuerySchema = sessionDetailQuerySchemaBase.superRefine((input, context) => {
  if (input.view && input.select)
    context.addIssue({
      code: "custom",
      path: ["select"],
      message: "view and select are mutually exclusive.",
    });
  if (input.select && new Set(input.select).size !== input.select.length)
    context.addIssue({
      code: "custom",
      path: ["select"],
      message: "Duplicate select fields are not allowed.",
    });
  if (input.linksCursor && (input.view || input.select || input.knownRevision || input.includeRawSnapshots))
    context.addIssue({
      code: "custom",
      path: ["linksCursor"],
      message: "linksCursor reads only the next page of links; pass it with sessionId alone.",
    });
  if (input.includeRawSnapshots && (input.view || input.select) && !input.select?.includes("rawSnapshots"))
    context.addIssue({
      code: "custom",
      path: ["includeRawSnapshots"],
      message: "Projected raw content requires selecting rawSnapshots explicitly.",
    });
});

// Hex only, so the value can only ever be a commit id or its prefix; Git writes SHA-1 (40) or SHA-256 (64).
const commitShaFilterSchema = z
  .string()
  .trim()
  .regex(COMMIT_PREFIX_PATTERN, COMMIT_PREFIX_MESSAGE)
  .describe(
    "A full commit sha or an unambiguous prefix of at least 7 hex characters. Lists the Sessions whose recorded commit starts with it.",
  );

/**
 * The Agent's Session list: by cursor only. `limit` is at most L = floor((B - F) / w_min), the most digests one answer
 * can hold (`SESSION_DIGESTS_PAGE_LIMIT`); without it a page is filled up to the answer's budget.
 */
export const mcpListSessionsInputSchemaBase = z
  .object({
    q: z.string().trim().max(500).optional(),
    projectRoot: projectRootSchema.optional(),
    projectId: projectIdSchema.optional(),
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
    voided: voidedFilterSchema.default("exclude"),
    commitSha: commitShaFilterSchema.optional(),
    cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
    limit: z.number().int().min(1).max(SESSION_DIGESTS_PAGE_LIMIT).optional(),
  })
  .strict();

export const mcpListSessionsInputSchema = mcpListSessionsInputSchemaBase.superRefine(
  checkCalendarRange(CALENDAR_RANGE_RULES.open),
);

/** from/to come together, and then follow the report range rule. */
function checkCustomReportRange(value: { from?: string; to?: string }, context: z.RefinementCtx): void {
  if ((value.from === undefined) !== (value.to === undefined)) {
    context.addIssue({ code: "custom", path: ["to"], message: "from and to must be given together." });
    return;
  }
  if (value.from && value.to) checkCalendarRange(CALENDAR_RANGE_RULES.report)(value, context);
}

export const reportQueryObjectSchema = z.object({
  period: z.enum(REPORT_PERIODS).default("week"),
  date: calendarDateSchema.optional(),
  from: calendarDateSchema.optional(),
  to: calendarDateSchema.optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  evidenceKind: z.enum(REPORT_EVIDENCE_KINDS).optional(),
  evidenceQuery: z.string().trim().max(500).optional(),
  evidencePage: z.number().int().min(1).max(10_000).default(1),
  evidencePageSize: listPageSizeSchema.default(20),
});

export const reportQuerySchema = reportQueryObjectSchema
  .extend({ timeZone: timeZoneSchema.optional() })
  .superRefine(checkCustomReportRange);
const agentReportViewShape = {
  view: z.enum(["agent", "full"]).default("agent"),
  maxCharacters: z.number().int().min(12_000).max(REPORT_ANSWER_MAX_CHARACTERS).default(AGENT_ANSWER_CHARACTERS),
};
/** A cursor and a page limit belong to the paged Agent view; view=full answers in one piece. */
function checkPagedView(value: { view: "agent" | "full"; cursor?: string; limit?: number }, context: z.RefinementCtx) {
  if (value.view !== "full") return;
  for (const key of ["cursor", "limit"] as const) {
    if (value[key] !== undefined)
      context.addIssue({
        code: "custom",
        path: [key],
        message: `${key} pages view=agent only; view=full is one answer.`,
      });
  }
}
export const mcpReportQueryObjectSchema = reportQueryObjectSchema
  .omit({ evidencePage: true, evidencePageSize: true })
  .extend({
    ...agentReportViewShape,
    cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
    // The read pages the `sessions.list` keyset, whose page bound is the Session list's L.
    limit: z.number().int().min(1).max(SESSION_DIGESTS_PAGE_LIMIT).optional(),
  });
export const mcpReportQuerySchema = mcpReportQueryObjectSchema
  .superRefine(checkCustomReportRange)
  .superRefine(checkPagedView);

export const reportExportQueryObjectSchema = reportQueryObjectSchema.extend({
  format: z.enum(REPORT_EXPORT_FORMATS).default("markdown"),
});
export const reportExportQuerySchema = reportExportQueryObjectSchema.superRefine(checkCustomReportRange);
export const webReportExportQuerySchema = reportExportQueryObjectSchema
  .extend({ timeZone: timeZoneSchema.optional() })
  .superRefine(checkCustomReportRange);

export const reportSynthesisStatusSchema = z.enum(REPORT_SYNTHESIS_STATUSES);
export const reportSynthesisScopeTypeSchema = z.enum(REPORT_SYNTHESIS_SCOPE_TYPES);

export const createReportSynthesisRequestInputObjectSchema = z.object({
  period: z.enum(WORK_REPORT_PERIODS).default("week"),
  date: calendarDateSchema.optional(),
  from: calendarDateSchema.optional(),
  to: calendarDateSchema.optional(),
  timeZone: timeZoneSchema.optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  idempotencyKey: z.string().trim().min(1).max(300).optional(),
});

function checkCreateReportSynthesisRange(
  value: { period: (typeof WORK_REPORT_PERIODS)[number]; from?: string; to?: string },
  context: z.RefinementCtx,
): void {
  checkCustomReportRange(value, context);
  if (value.period === "custom" && (!value.from || !value.to)) {
    context.addIssue({
      code: "custom",
      path: [value.from ? "to" : "from"],
      message: "A custom report synthesis request needs both from and to.",
    });
  }
}

export const createReportSynthesisRequestInputSchema = createReportSynthesisRequestInputObjectSchema.superRefine(
  checkCreateReportSynthesisRange,
);

// Agents read in the server's zone, so the MCP tool takes no zone.
export const mcpCreateReportSynthesisRequestInputObjectSchema = createReportSynthesisRequestInputObjectSchema
  .omit({ timeZone: true })
  .extend({
    projectRoot: projectRootSchema.optional(),
  });
export const mcpCreateReportSynthesisRequestInputSchema = mcpCreateReportSynthesisRequestInputObjectSchema.superRefine(
  checkCreateReportSynthesisRange,
);

// The viewer's zone names the viewer's group: its calendar over the dates.
export const reportSynthesisStateQuerySchema = createReportSynthesisRequestInputObjectSchema
  .omit({ idempotencyKey: true })
  .superRefine(checkCreateReportSynthesisRange);

export const reportSynthesisRequestQueryObjectSchema = z.object({
  period: z.enum(WORK_REPORT_PERIODS).optional(),
  date: calendarDateSchema.optional(),
  from: calendarDateSchema.optional(),
  to: calendarDateSchema.optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  scopeType: reportSynthesisScopeTypeSchema.optional(),
  status: reportSynthesisStatusSchema.optional(),
  requestId: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});
export const reportSynthesisRequestQuerySchema =
  reportSynthesisRequestQueryObjectSchema.superRefine(checkCustomReportRange);
/**
 * The Agent's read of the requests: by cursor only. `limit` is at most L = floor((B - F) / w_min), the most requests one
 * answer can hold (`SYNTHESIS_REQUESTS_PAGE_LIMIT`); without it a page is filled up to the answer's budget.
 */
export const mcpReportSynthesisRequestQueryObjectSchema = reportSynthesisRequestQueryObjectSchema
  .extend({
    cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
    limit: z.number().int().min(1).max(SYNTHESIS_REQUESTS_PAGE_LIMIT).optional(),
  })
  .strict();
export const mcpReportSynthesisRequestQuerySchema =
  mcpReportSynthesisRequestQueryObjectSchema.superRefine(checkCustomReportRange);

export const reportSynthesisContextQuerySchema = z.object({
  requestId: z.string().trim().min(1).max(200),
  cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
  limit: z.number().int().min(1).max(REPORT_SOURCES_PAGE_LIMIT).optional(),
  maxHandoffCharacters: z.number().int().min(1_000).max(200_000).default(40_000),
});

/** The Agent's context has one form, within one answer: no view and no raw handoffs, which `work_get_session` reads. */
export const mcpReportSynthesisContextQuerySchema = reportSynthesisContextQuerySchema
  .omit({ maxHandoffCharacters: true })
  .extend({
    maxCharacters: z.number().int().min(12_000).max(AGENT_ANSWER_CHARACTERS).default(AGENT_ANSWER_CHARACTERS),
  });

// The zone is used only when the request has no stored calendar (a request from before stored calendars).
export const retryReportSynthesisRequestInputSchema = z.object({
  requestId: z.string().trim().min(1).max(200),
  timeZone: timeZoneSchema.optional(),
});

export const cancelReportSynthesisRequestInputSchema = z.object({
  requestId: z.string().trim().min(1).max(200),
});

const reportSummaryBlockSchema = z.object({
  title: z.string().trim().min(1).max(300),
  detail: z.string().trim().min(1).max(8_000),
  sourceSessionIds: z.array(sessionReferenceSchema).max(REPORT_BLOCK_SOURCE_SESSION_LIMIT),
});
/** A report summary's block field (`themes_json`, `highlights_json`, …) as stored. */
export const storedReportBlocksSchema = z.array(reportSummaryBlockSchema);

export const saveReportSummaryInputSchema = z.object({
  requestId: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(300),
  executiveSummary: z.string().trim().min(1).max(12_000),
  themes: z
    .array(reportSummaryBlockSchema)
    .max(30)
    .default([])
    .describe(
      "Group at period scale: daily task/feature, weekly workstream, monthly project/milestone, quarterly initiative, annual major contribution.",
    ),
  highlights: z
    .array(reportSummaryBlockSchema)
    .max(50)
    .describe(
      "Evidence-backed outcomes and material scope; group related Sessions and avoid chronology or duplicate facts.",
    ),
  verification: z
    .array(reportSummaryBlockSchema)
    .max(30)
    .default([])
    .describe(
      "Exact representative verification evidence; distinguish passed, failed, in_progress, not_run, not_supplied, partial coverage, and unverified platforms.",
    ),
  comparison: z
    .array(reportSummaryBlockSchema)
    .max(30)
    .default([])
    .describe(
      "Previous-period comparisons or objective trends only when deterministic source data supports them; otherwise use an empty array.",
    ),
  risks: z
    .array(reportSummaryBlockSchema)
    .max(50)
    .describe(
      "Evidence-backed risks and known limitations that remain; do not turn them into future-work recommendations.",
    ),
  decisions: z
    .array(reportSummaryBlockSchema)
    .max(50)
    .describe("Explicit decisions and documented trade-offs only; cite the Sessions that support each block."),
  nextSteps: z
    .array(reportSummaryBlockSchema)
    .max(50)
    .describe(
      "Compatibility field for confirmed current status/open items/limitations only. Do not add plans, recommendations, or future outlook; use an empty array when none.",
    ),
  sourceSessionIds: z.array(z.string().trim().min(1).max(200)).max(REPORT_SOURCE_SESSION_LIMIT),
  generatedByAgent: z.string().trim().min(1).max(120),
  generatedByModel: z.string().trim().max(200).optional(),
  promptVersion: z.string().trim().min(1).max(120),
});

export const updateSessionVerificationInputSchema = z.object({
  sessionId: z.string().trim().min(1).max(200),
  verification: verificationSchema,
});

const sessionMetadataFieldsSchema = z.object({
  sessionId: z.string().trim().min(1).max(200),
  changedFiles: z
    .array(z.string().max(MAX_CHANGED_PATH_LENGTH))
    .max(200)
    .optional()
    .describe(
      "Omit to keep the stored changed files, provenance, and changes unchanged (e.g. a time-only correction).",
    ),
  changedFilesMode: changedFilesModeSchema.default("replace"),
  changedFilesProvenance: z.array(changedFileProvenanceSchema).max(200).optional(),
  changedFileChanges: z.array(changedFileChangeSchema).max(200).optional(),
  verification: verificationSchema.optional(),
  git: gitSchema.optional(),
  startedAt: workTimestampSchema("startedAt")
    .optional()
    .describe("Corrects when the work began; must not be after completedAt. Take it from evidence, never estimate."),
  completedAt: workTimestampSchema("completedAt")
    .optional()
    .describe(
      "Corrects a wrong completion time from evidence; must not be in the future or before startedAt. The change is kept as a note event on the Session.",
    ),
  completedAtNow: z
    .literal(true)
    .optional()
    .describe(
      "The work recorded in this Session continued and has just finished: the server records its current time as completedAt. Use instead of completedAt when continuing the same Session; mutually exclusive with completedAt.",
    ),
});

function refineCompletedAtNow(value: { completedAtNow?: true; completedAt?: string }, context: z.RefinementCtx): void {
  if (value.completedAtNow && value.completedAt !== undefined) {
    context.addIssue({
      code: "custom",
      path: ["completedAtNow"],
      message: "completedAtNow and completedAt are mutually exclusive; provide only one.",
    });
  }
}

export const updateSessionMetadataInputSchemaBase = sessionMetadataFieldsSchema.extend({
  appliedKnowledgeIds: appliedKnowledgeIdsSchema,
  contradictedKnowledgeIds: contradictedKnowledgeIdsSchema,
});

export const updateSessionMetadataInputSchema = updateSessionMetadataInputSchemaBase.superRefine(refineCompletedAtNow);

const voidReasonSchema = z.string().trim().min(1).max(1_000);

function requireReasonWhenVoiding(value: { voided: boolean; reason?: string }, context: z.RefinementCtx): void {
  if (value.voided && !value.reason) {
    context.addIssue({ code: "custom", path: ["reason"], message: "A reason is required to void." });
  }
}

/** One save of a Session's text from an editor; at least one part. */
export const saveSessionEditsInputSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(200),
    idempotencyKey: z.string().trim().min(1).max(300),
    title: z.string().trim().min(1).max(300).optional(),
    summary: z.string().trim().min(1).max(20_000).optional(),
    workSummary: workSummaryPatchSchema.optional(),
    verification: verificationSchema.optional(),
    baseVersion: z.string().trim().min(1).max(100),
    privateBlocks: privateBlocksSchema.optional(),
  })
  .refine(
    (value) =>
      value.title !== undefined ||
      value.summary !== undefined ||
      value.workSummary !== undefined ||
      value.verification !== undefined,
    { message: "A save names at least one of title, summary, workSummary and verification." },
  );

export const updateSessionTitleInputSchema = z.object({
  sessionId: z.string().trim().min(1).max(200),
  title: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe("The corrected title, a short description of what the Session delivered. Same limits as finalize."),
});

export const setSessionVoidInputSchemaBase = z.object({
  sessionId: z.string().trim().min(1).max(200),
  voided: z.boolean().default(true),
  reason: voidReasonSchema.optional(),
});

export const setSessionVoidInputSchema = setSessionVoidInputSchemaBase.superRefine(requireReasonWhenVoiding);

export const sessionVoidImpactInputSchema = setSessionVoidInputSchemaBase.pick({ sessionId: true });

export const setEvidenceVoidInputSchemaBase = z.object({
  evidenceId: z.string().trim().min(1).max(200),
  voided: z.boolean().default(true),
  reason: voidReasonSchema.optional(),
});

export const setEvidenceVoidInputSchema = setEvidenceVoidInputSchemaBase.superRefine(requireReasonWhenVoiding);

export const attachDiagramInputSchemaBase = diagramContentInputSchemaBase.extend({
  sessionId: z.string().trim().min(1).max(200),
  idempotencyKey: z.string().trim().min(1).max(300),
});
export const attachDiagramInputSchema = attachDiagramInputSchemaBase.superRefine(validateDiagramContent);

export const setDiagramVoidInputSchemaBase = z.object({
  diagramId: z.string().trim().min(1).max(200),
  voided: z.boolean().default(true),
  reason: voidReasonSchema.optional(),
});

export const setDiagramVoidInputSchema = setDiagramVoidInputSchemaBase.superRefine(requireReasonWhenVoiding);

export const linkSessionsInputSchema = z.object({
  sessionId: z.string().trim().min(1).max(200),
  relatedSessionId: z.string().trim().min(1).max(200),
  relation: z.enum(["continues", "related"]).default("related"),
  linked: z.boolean().default(true),
});

export const attachEvidenceInputSchema = z.object({
  sessionId: z.string().trim().min(1).max(200),
  kind: z.string().trim().min(1).max(80),
  reference: z.string().trim().min(1).max(1_000),
  summary: z.string().trim().max(2_000).optional(),
  correctsVoidedAt: z.iso.datetime().optional(),
});

export const knowledgeKindSchema = z.enum(KNOWLEDGE_KINDS);
export const knowledgeStatusSchema = z.enum(KNOWLEDGE_STATUSES);

const appliesToEntrySchema = z.string().trim().min(1).max(MAX_APPLIES_TO_ENTRY_LENGTH);

// An update may keep an entry already stored above the wildcard bound, so editing other fields never fails on it.
const knowledgeAppliesToSchema = z
  .array(
    appliesToEntrySchema.refine((pattern) => !isOverComplexAppliesToGlob(pattern), {
      message: `This appliesTo glob has too many wildcards. ${APPLIES_TO_GLOB_WILDCARDS_FIX}`,
    }),
  )
  .max(MAX_APPLIES_TO_ENTRIES)
  .describe("Project-relative paths or globs (*, **, ?) this Knowledge is about.");

const updatedKnowledgeAppliesToSchema = z
  .array(appliesToEntrySchema)
  .max(MAX_APPLIES_TO_ENTRIES)
  .describe("Project-relative paths or globs (*, **, ?) this Knowledge is about.");

export const recordKnowledgeInputSchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000),
  idempotencyKey: z.string().trim().min(1).max(300),
  kind: knowledgeKindSchema,
  title: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(20_000),
  sessionId: z.string().trim().min(1).max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  references: z.array(z.string().trim().min(1).max(1_000)).max(30).optional(),
  appliesTo: knowledgeAppliesToSchema.optional(),
  supersedesId: z.string().trim().min(1).max(200).optional(),
});

const AGENT_SAVE_SOURCE_INPUT_MAX = 200;

const knowledgePageSectionSchemaFor = (maxSources: number) =>
  z
    .object({
      heading: knowledgePageHeadingSchema,
      content: z.string().trim().min(1).max(4_000),
      sourceSessionIds: z.array(sessionReferenceSchema).max(maxSources),
    })
    .strict()
    .refine((section) => section.sourceSessionIds.length > 0 || section.content === KNOWLEDGE_PAGE_INSUFFICIENT, {
      message: `Cite the Sessions this section is based on, or write exactly "${KNOWLEDGE_PAGE_INSUFFICIENT}" when they do not answer it.`,
      path: ["sourceSessionIds"],
    });
const knowledgePageSectionsSchemaFor = (sectionSchema: ReturnType<typeof knowledgePageSectionSchemaFor>) =>
  z
    .array(sectionSchema)
    .min(1)
    .max(KNOWLEDGE_PAGE_MAX_SECTIONS, {
      message: `A page holds at most ${KNOWLEDGE_PAGE_MAX_SECTIONS} sections; move sections to a custom page instead of merging them.`,
    })
    .refine(
      (sections) =>
        sections.reduce((total, section) => total + section.content.length, 0) <= KNOWLEDGE_PAGE_MAX_CONTENT_CHARS,
      {
        message: `A page holds at most ${KNOWLEDGE_PAGE_MAX_CONTENT_CHARS.toLocaleString("en-US")} characters of section content; move sections to a custom page instead of shortening them.`,
      },
    );
const knowledgePageSectionSchema = knowledgePageSectionSchemaFor(KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT);
/** `knowledge_pages.sections_json` as stored: a section may carry the time its sources were read through. */
export const storedKnowledgePageSectionsSchema = z.array(
  z
    .object({
      heading: knowledgePageHeadingSchema,
      content: z.string().trim().min(1).max(4_000),
      sourceSessionIds: z.array(sessionReferenceSchema),
      sourcedThrough: z.iso.datetime({ offset: true }).nullable().optional(),
    })
    .strict(),
);
/**
 * What every reader of a stored page needs of its sections, for an import, which refuses nothing any version wrote: the
 * bounds above are not in it, because masking may lengthen a stored text.
 */
export const importedKnowledgePageSectionsSchema = z.array(
  z.looseObject({
    heading: z.string(),
    content: z.string(),
    sourceSessionIds: z.array(z.string()).optional(),
  }),
);
const storedTimeSchema = z.iso.datetime({ offset: true });
/** `knowledge.review_json` as stored. */
export const storedKnowledgeReviewSchema = z.object({
  reason: z.literal("contradicted"),
  sessionId: sessionReferenceSchema.optional(),
  at: storedTimeSchema,
});
/** `agent_review_requests.completion_pages_json` as stored: each page's title is a copy of the page's own. */
export const storedAgentReviewPagesSchema = z.array(
  z.object({
    slug: z.string(),
    title: z.string(),
    reasons: z.array(z.enum(AGENT_REVIEW_PAGE_REASONS)),
  }),
);
/** `agent_review_submissions.results_json` as stored: an item id is whatever the caller sent. */
export const storedAgentReviewResultsSchema = z.array(
  z.object({
    itemKind: z.enum(AGENT_REVIEW_ITEM_KINDS),
    itemId: z.string(),
    outcome: z.enum(AGENT_REVIEW_RESULT_OUTCOMES),
    knowledgeOutcome: z.enum(AGENT_REVIEW_KNOWLEDGE_OUTCOMES).optional(),
  }),
);
/** A Knowledge record as `knowledge_audit` stores it before and after a change. */
export const storedKnowledgeSnapshotSchema = z.object({
  id: storedRecordIdSchema,
  projectId: storedRecordIdSchema,
  projectName: z.string().optional(),
  sessionId: sessionReferenceSchema.optional(),
  idempotencyKey: storedRecordIdSchema,
  kind: z.enum(KNOWLEDGE_KINDS),
  title: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  references: z.array(z.string()),
  status: z.enum(KNOWLEDGE_STATUSES),
  createdAt: storedTimeSchema,
  updatedAt: storedTimeSchema,
  appliesTo: z.array(z.string()),
  lastConfirmedAt: storedTimeSchema.optional(),
  lastConfirmedSessionId: sessionReferenceSchema.optional(),
  supersedesId: storedRecordIdSchema.optional(),
  review: storedKnowledgeReviewSchema.optional(),
  conventionConfirmedAt: storedTimeSchema.optional(),
  conventionWithdrawal: z
    .object({
      at: storedTimeSchema,
      by: z.enum(KNOWLEDGE_CONVENTION_ACTORS),
      reason: z.enum(KNOWLEDGE_CONVENTION_WITHDRAWAL_REASONS),
    })
    .optional(),
  /** On the record a user decided to keep every replacement of: the direct replacements the decision covers. */
  keptSuccessorIds: z.array(storedRecordIdSchema).optional(),
});
const knowledgePageSectionsSchema = knowledgePageSectionsSchemaFor(knowledgePageSectionSchema);
const agentKnowledgePageSectionSchema = knowledgePageSectionSchemaFor(AGENT_SAVE_SOURCE_INPUT_MAX);

export const knowledgePageListQuerySchema = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000).optional(),
    projectId: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
/** The list by cursor: `limit` rows per page (default 20). */
export const knowledgePageCursorListQuerySchema = knowledgePageListQuerySchema.extend({
  cursor: cursorSchema.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
export const knowledgePageSearchQuerySchema = z.object({ q: z.string().trim().min(1).max(200) }).strict();
export const requestKnowledgePageUpdateInputSchema = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000),
    slug: knowledgePageSlugSchema,
    title: z.string().trim().min(1).max(80).optional(),
    question: z.string().trim().min(1).max(300).optional(),
  })
  .strict();
export const knowledgePageContextQuerySchemaBase = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000),
    slug: knowledgePageSlugSchema,
    query: z.string().trim().min(1).max(200).optional(),
    headings: z.array(z.string().trim().min(1).max(200)).min(1).max(12).optional(),
    reviewOnly: z
      .boolean()
      .optional()
      .describe("Only the sections that need review, their reasons and Sessions; not with query or headings."),
    sessionsSeenIn: z
      .string()
      .trim()
      .min(1)
      .max(1_000)
      .optional()
      .describe(
        "reviewToken of the first plain or reviewOnly page read; Sessions it showed return as previewSeen stubs.",
      ),
    cursor: z
      .string()
      .trim()
      .min(1)
      .max(1_000)
      .optional()
      .describe(
        "Only for a page never written, whose read left older Sessions out (notListed.unreadHistory): its reviewToken, to read the next older ones. Send it alone with projectRoot and slug.",
      ),
  })
  .strict();
export const knowledgePageContextQuerySchema = knowledgePageContextQuerySchemaBase.superRefine((value, context) => {
  if (value.reviewOnly && (value.query !== undefined || value.headings !== undefined)) {
    context.addIssue({
      code: "custom",
      message: "reviewOnly reads the sections that need review; send it without query and headings.",
      path: ["reviewOnly"],
    });
  }
  if (
    value.cursor !== undefined &&
    [value.query, value.headings, value.reviewOnly, value.sessionsSeenIn].some((other) => other !== undefined)
  ) {
    context.addIssue({
      code: "custom",
      message: "cursor reads on from one read; send it without query, headings, reviewOnly and sessionsSeenIn.",
      path: ["cursor"],
    });
  }
});
export const markKnowledgePageCheckedInputSchemaBase = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000),
    slug: knowledgePageSlugSchema,
    throughSessionId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("The last new Session reviewed. Omit it when the read listed only late Sessions."),
    reviewToken: z
      .string()
      .trim()
      .min(1)
      .max(1_000)
      .optional()
      .describe(
        "Required: the unchanged reviewToken of the read that returned the Session; its late Sessions count as reviewed.",
      ),
  })
  .strict();
export const markKnowledgePageCheckedInputSchema = markKnowledgePageCheckedInputSchemaBase.superRefine(
  (value, context) => {
    if (value.throughSessionId === undefined && value.reviewToken === undefined) {
      context.addIssue({
        code: "custom",
        message: "Send throughSessionId, reviewToken, or both.",
        path: ["throughSessionId"],
      });
    }
  },
);
export const saveKnowledgePageInputSchemaBase = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000),
    slug: knowledgePageSlugSchema,
    idempotencyKey: z.string().trim().min(1).max(300),
    sections: knowledgePageSectionsSchemaFor(agentKnowledgePageSectionSchema).optional(),
    upsertSections: z
      .array(agentKnowledgePageSectionSchema)
      .min(1)
      .max(12)
      .optional()
      .describe("Section update: sections to add, or to replace when the heading exists. Needs reviewToken."),
    removeHeadings: z
      .array(z.string().trim().min(1).max(120))
      .min(1)
      .max(12)
      .optional()
      .describe("Section update: headings of sections to remove. Needs reviewToken."),
    reviewToken: z
      .string()
      .trim()
      .min(1)
      .max(1_000)
      .optional()
      .describe("The reviewToken from the work_get_knowledge_page_context read this page was written from, unchanged."),
    checkedThroughSessionId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("Section update only: also mark the page checked through this reviewed Session."),
  })
  .strict();
const normalizedHeading = (heading: string): string => heading.toLowerCase();
export const saveKnowledgePageInputSchema = saveKnowledgePageInputSchemaBase.superRefine((value, context) => {
  const isSectionUpdate = value.upsertSections !== undefined || value.removeHeadings !== undefined;
  if ((value.sections !== undefined) === isSectionUpdate) {
    context.addIssue({
      code: "custom",
      message: "Send either sections (the whole page) or upsertSections and/or removeHeadings (a section update).",
      path: [isSectionUpdate ? "sections" : "upsertSections"],
    });
    return;
  }
  if (!isSectionUpdate) {
    if (value.checkedThroughSessionId !== undefined) {
      context.addIssue({
        code: "custom",
        message:
          "checkedThroughSessionId belongs to a section update; with sections, the save already counts coverage.",
        path: ["checkedThroughSessionId"],
      });
    }
    return;
  }
  if (value.reviewToken === undefined) {
    context.addIssue({
      code: "custom",
      message: "A section update needs the reviewToken from work_get_knowledge_page_context.",
      path: ["reviewToken"],
    });
  }
  const upserted = new Set<string>();
  value.upsertSections?.forEach((section, index) => {
    if (upserted.has(normalizedHeading(section.heading))) {
      context.addIssue({
        code: "custom",
        message: "Each heading may appear once in upsertSections (case-insensitive).",
        path: ["upsertSections", index, "heading"],
      });
    }
    upserted.add(normalizedHeading(section.heading));
  });
  const removed = new Set<string>();
  value.removeHeadings?.forEach((heading, index) => {
    const key = normalizedHeading(heading);
    if (removed.has(key)) {
      context.addIssue({
        code: "custom",
        message: "Each heading may appear once in removeHeadings (case-insensitive).",
        path: ["removeHeadings", index],
      });
    } else if (upserted.has(key)) {
      context.addIssue({
        code: "custom",
        message: "A heading cannot be in both upsertSections and removeHeadings.",
        path: ["removeHeadings", index],
      });
    }
    removed.add(key);
  });
});
export const updateKnowledgePageInputSchema = z
  .object({
    pageId: z.string().trim().min(1).max(200),
    title: z.string().trim().min(1).max(80).optional(),
    sections: knowledgePageSectionsSchema,
    baseVersion: z.number().int().min(0).optional(),
  })
  .strict();

export const requestKnowledgeCandidatesInputSchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000),
});

export const mcpRequestKnowledgeCandidatesInputSchema = requestKnowledgeCandidatesInputSchema.extend({
  idempotencyKey: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Optional and not stored: the request is idempotent because an open request is returned."),
});

export const cancelKnowledgeCandidateRequestInputSchema = z.object({
  requestId: z.string().trim().min(1).max(200),
});

export const knowledgeCandidateContextQuerySchemaBase = z.object({
  requestId: z.string().trim().min(1).max(200).optional(),
  projectRoot: z.string().trim().min(1).max(1_000).optional(),
});

export const knowledgeCandidateContextQuerySchema = knowledgeCandidateContextQuerySchemaBase.refine(
  (value) => Boolean(value.requestId || value.projectRoot),
  { message: "Provide requestId or projectRoot." },
);

const knowledgeCandidateSchema = z.object({
  sourceSessionId: z.string().trim().min(1).max(200),
  kind: knowledgeKindSchema,
  title: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(20_000),
  tags: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  references: z.array(z.string().trim().min(1).max(1_000)).max(30).optional(),
  appliesTo: knowledgeAppliesToSchema.optional(),
  rationale: z
    .string()
    .trim()
    .min(1)
    .max(2_000)
    .describe("Why this is reusable, pointing to the supporting part of the source Session."),
});

export const submitKnowledgeCandidatesInputSchema = z.object({
  requestId: z.string().trim().min(1).max(200),
  candidates: z.array(knowledgeCandidateSchema).max(30),
});

const OVERLAP_RELATION_BY_STATUS: Record<string, Record<string, string>> = {
  knowledge: { active: "possible_duplicate", archived: "overlaps_archived" },
  candidate: { proposed: "possible_duplicate", rejected: "overlaps_rejected" },
};

// Ids, statuses and scores only, never text, so there is nothing in it to redact.
export const storedKnowledgeCandidateOverlapsSchema = z
  .array(
    z
      .object({
        relation: z.enum(["possible_duplicate", "overlaps_archived", "overlaps_rejected"]),
        type: z.enum(["knowledge", "candidate"]),
        id: z.string().min(1).max(200),
        status: z.enum(["active", "archived", "proposed", "rejected"]),
        score: z.number().min(0).max(1),
      })
      .strict()
      .refine((overlap) => OVERLAP_RELATION_BY_STATUS[overlap.type]?.[overlap.status] === overlap.relation, {
        message: "The overlap relation does not match the matched record's type and status.",
      }),
  )
  .max(3)
  .refine((overlaps) => new Set(overlaps.map((overlap) => `${overlap.type}:${overlap.id}`)).size === overlaps.length, {
    message: "Each matched record appears once.",
  });

export const knowledgeCandidateListQuerySchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000).optional(),
  status: z.enum(["proposed", "accepted", "rejected"]).default("proposed"),
  reviewedBy: z.literal("agent").optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: cursorSchema.optional(),
});

const knowledgeCandidateEditsSchema = z.object({
  kind: knowledgeKindSchema.optional(),
  title: z.string().trim().min(1).max(300).optional(),
  body: z.string().trim().min(1).max(20_000).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  references: z.array(z.string().trim().min(1).max(1_000)).max(30).optional(),
  appliesTo: knowledgeAppliesToSchema.optional(),
});

export const decideKnowledgeCandidateInputSchema = z.object({
  candidateId: z.string().trim().min(1).max(200),
  decision: z.enum(["accept", "reject"]),
  edits: knowledgeCandidateEditsSchema.optional(),
});

export const updateKnowledgeInputSchemaBase = z.object({
  projectRoot: z.string().trim().min(1).max(1_000),
  knowledgeId: storedRecordIdSchema,
  kind: knowledgeKindSchema.optional(),
  title: z.string().trim().min(1).max(300).optional(),
  body: z.string().trim().min(1).max(20_000).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  references: z.array(z.string().trim().min(1).max(1_000)).max(30).optional(),
  status: knowledgeStatusSchema.optional(),
  appliesTo: updatedKnowledgeAppliesToSchema.optional(),
  confirm: z.literal(true).optional().describe("Record that the Knowledge was checked and still holds."),
});

export const updateKnowledgeInputSchema = updateKnowledgeInputSchemaBase.superRefine((value, context) => {
  if (
    value.kind === undefined &&
    value.title === undefined &&
    value.body === undefined &&
    value.tags === undefined &&
    value.references === undefined &&
    value.status === undefined &&
    value.appliesTo === undefined &&
    value.confirm === undefined
  ) {
    context.addIssue({
      code: "custom",
      path: ["knowledgeId"],
      message: "At least one Knowledge field must be updated.",
    });
  }
});

export const setKnowledgeConventionInputSchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000),
  knowledgeId: storedRecordIdSchema,
  confirmed: z.boolean(),
});

export const knowledgeForkQuerySchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000),
  knowledgeId: storedRecordIdSchema,
});

export const keepKnowledgeForkInputSchema = knowledgeForkQuerySchema
  .extend({
    /** Every active item the user was shown, so a decision never covers one they did not see. */
    ruleIds: z.array(storedRecordIdSchema).min(2),
  })
  .strict();

export const knowledgeQuerySchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000).optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  q: z.string().trim().max(500).optional(),
  kind: knowledgeKindSchema.optional(),
  status: knowledgeStatusSchema.default("active"),
  limit: z.number().int().min(1).max(200).optional(),
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: listPageSizeSchema.default(10),
});

export const restKnowledgeQuerySchema = knowledgeQuerySchema.extend({
  convention: z.literal(true).optional(),
  possiblyStale: z.literal(true).optional(),
  unreported: z.literal(true).optional(),
});

/**
 * The Agent's Knowledge list: by cursor only. `limit` is at most L = floor((B - F) / w_min), the most items one answer
 * can hold (`KNOWLEDGE_ITEMS_PAGE_LIMIT`); without it a page is filled up to the answer's budget.
 */
export const mcpKnowledgeQuerySchema = knowledgeQuerySchema
  .omit({ page: true, pageSize: true, limit: true })
  .extend({
    view: z
      .enum(["full", "compact"])
      .optional()
      .describe("compact: items carry id, kind, status, title, updatedAt, appliesToCount, needsReview only."),
    cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
    limit: z.number().int().min(1).max(KNOWLEDGE_ITEMS_PAGE_LIMIT).optional(),
  })
  .strict();

export const knowledgeHistoryQuerySchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000),
  knowledgeId: storedRecordIdSchema,
  limit: z.number().int().min(1).max(200).default(100),
  cursor: cursorSchema.optional(),
});
/** The Agent's read: a Knowledge id is unique across projects, so its project may be left out. */
export const mcpKnowledgeHistoryQuerySchemaBase = knowledgeHistoryQuerySchema.partial({ projectRoot: true }).extend({
  view: z.enum(["full", "current", "changes"]).default("full"),
});
export const mcpKnowledgeHistoryQuerySchema = mcpKnowledgeHistoryQuerySchemaBase.refine(
  (query) => query.view !== "current" || query.cursor === undefined,
  { path: ["cursor"], message: "cursor does not apply to view current, which answers with one record." },
);

export const graphQuerySchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000).optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(200).default(50),
  maxNodes: z.number().int().min(1).max(500).default(180),
  maxEdges: z.number().int().min(1).max(1_000).default(360),
  pageSize: z.number().int().min(1).max(500).optional(),
  cursor: z.string().trim().min(1).max(500).optional(),
  includeDerived: z
    .boolean()
    .optional()
    .describe("Add derived co_changed edges between loaded files that several Sessions changed together."),
  coChangeMinSessions: z.number().int().min(2).max(20).optional(),
});

const graphNodeIdSchema = z.string().trim().min(3).max(1_500);

export const graphPathQuerySchema = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000).optional(),
    projectId: z.string().trim().min(1).max(200).optional(),
    from: graphNodeIdSchema.describe(
      'Start node id from work_get_graph, e.g. "session:<id>" or "file:<projectId>:<path>".',
    ),
    to: graphNodeIdSchema.describe("End node id from work_get_graph."),
    includeDerived: z.boolean().optional().describe("Also walk derived co_changed edges."),
  })
  .strict();

export const metadataBackfillPreviewQuerySchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000).optional(),
  limit: z.number().int().min(1).max(500).default(50),
});
/**
 * The Agent's read of the Sessions with gaps: by cursor only, `limit` at most L (`BACKFILL_PREVIEW_PAGE_LIMIT`); without
 * it a page is filled up to the answer's budget.
 */
export const mcpMetadataBackfillPreviewQuerySchema = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000).optional(),
    cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
    limit: z.number().int().min(1).max(BACKFILL_PREVIEW_PAGE_LIMIT).optional(),
  })
  .strict();

export const metadataBackfillApplyInputSchema = z.object({
  requestId: z.string().trim().min(1).max(200).optional(),
  updates: z.array(sessionMetadataFieldsSchema.superRefine(refineCompletedAtNow)).min(1).max(100),
});

export const metadataBackfillRequestStatusSchema = z.enum(METADATA_BACKFILL_REQUEST_STATUSES);
export const metadataBackfillScopeTypeSchema = z.enum(METADATA_BACKFILL_SCOPE_TYPES);

export const createMetadataBackfillRequestInputSchema = z.object({
  projectId: z.string().trim().min(1).max(200).optional(),
  idempotencyKey: z.string().trim().min(1).max(300).optional(),
});

export const mcpCreateMetadataBackfillRequestInputSchema = createMetadataBackfillRequestInputSchema.extend({
  projectRoot: projectRootSchema.optional(),
});

export const metadataBackfillRequestQuerySchema = z.object({
  scopeType: metadataBackfillScopeTypeSchema.optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  status: metadataBackfillRequestStatusSchema.optional(),
  requestId: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});
/** The Agent's read of the requests: by cursor only, `limit` at most L (`BACKFILL_REQUESTS_PAGE_LIMIT`). */
export const mcpMetadataBackfillRequestQuerySchema = metadataBackfillRequestQuerySchema
  .extend({
    cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
    limit: z.number().int().min(1).max(BACKFILL_REQUESTS_PAGE_LIMIT).optional(),
  })
  .strict();

/**
 * A request's open gaps, by cursor only (REST and the Agent read the same list): `limit` at most L
 * (`BACKFILL_CONTEXT_PAGE_LIMIT`); without it the Agent's page is filled up to its answer's budget.
 */
export const metadataBackfillRequestContextQuerySchema = z
  .object({
    requestId: z.string().trim().min(1).max(200),
    cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
    limit: z.number().int().min(1).max(BACKFILL_CONTEXT_PAGE_LIMIT).optional(),
  })
  .strict();

export const cancelMetadataBackfillRequestInputSchema = z.object({
  requestId: z.string().trim().min(1).max(200),
});

export const handoffImportOptionsSchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000),
  handoffDirectory: z.string().trim().min(1).max(1_000).default(".openspec/handoffs"),
  excludePaths: z.array(z.string().trim().min(1).max(1_000)).max(500).default([]),
  maxFiles: z.number().int().min(1).max(500).default(100),
});

export const handoffImportApplyInputSchema = handoffImportOptionsSchema.extend({
  sourcePaths: z.array(z.string().trim().min(1).max(1_000)).max(500),
});

const insightChoiceQuestionSchema = z.object({
  type: z.literal("choice"),
  instructions: z.string(),
  criteria: z.record(z.string(), z.string()),
});

const insightScoreQuestionSchema = z.object({
  type: z.literal("score"),
  instructions: z.string(),
  criteria: z.array(z.string()),
});

const insightNoulQuestionSchema = z.object({
  type: z.literal("noul"),
  instructions: z.string(),
});

export const insightProviderExecutionSchema = z.enum(INSIGHT_PROVIDER_EXECUTIONS);
export const insightAvailabilitySchema = z.enum(INSIGHT_AVAILABILITIES);
export const insightProviderDescriptorSchema = z.object({
  id: z.string(),
  execution: insightProviderExecutionSchema,
  model: z.string(),
});
export const insightQuestionSchema = z.discriminatedUnion("type", [
  insightChoiceQuestionSchema,
  insightScoreQuestionSchema,
  insightNoulQuestionSchema,
]);
export const insightQuestionsSchema = z.record(z.string(), insightQuestionSchema);
export const insightSignalSchema = z.object({
  value: z.unknown(),
  confidence: z.number().optional(),
  probability: z.number().optional(),
  distribution: z.record(z.string(), z.number()).optional(),
});
export const insightEvaluationSchema = z.object({
  provider: z.string(),
  model: z.string(),
  results: z.record(z.string(), insightSignalSchema),
  usage: z
    .object({
      inputTokens: z.number().optional(),
      outputTokens: z.number().optional(),
      requestUnits: z.number().optional(),
      estimatedCost: z.number().optional(),
      currency: z.string().optional(),
    })
    .optional(),
  latencyMs: z.number(),
  evaluatedAt: z.string(),
  adapterVersion: z.string().optional(),
});

export type CreateProjectInput = z.infer<typeof createProjectInputSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectInputSchema>;
export type UpdateProjectLocationInput = z.infer<typeof updateProjectLocationInputSchema>;
export type DeleteProjectInput = z.infer<typeof deleteProjectInputSchema>;
export type DeleteSessionInput = z.infer<typeof deleteSessionInputSchema>;
export type ResolveOutstandingItemsInput = z.infer<typeof resolveOutstandingItemsInputSchema>;
export type UpdateSessionTitleInput = z.infer<typeof updateSessionTitleInputSchema>;
export type SaveSessionEditsInput = z.infer<typeof saveSessionEditsInputSchema>;
export type FinalizeSessionInput = z.infer<typeof finalizeSessionInputSchema>;
export type McpFinalizeSessionInput = z.infer<typeof mcpFinalizeSessionInputSchema>;
export type UpdateSessionSummaryInput = z.infer<typeof updateSessionSummaryInputSchema>;
export type UpdateSessionWorkSummaryInput = z.infer<typeof updateSessionWorkSummaryInputSchema>;
export type SessionDecisionListQuery = z.infer<typeof sessionDecisionListQuerySchema>;
export type ReviewSessionDecisionInput = z.infer<typeof reviewSessionDecisionInputSchema>;
export type OutstandingItemListQuery = z.infer<typeof outstandingItemListQuerySchema>;
export type UpdateOutstandingItemStatusInput = z.infer<typeof updateOutstandingItemStatusInputSchema>;
export type SessionsQuery = z.infer<typeof sessionsQuerySchema>;
export type AgentReadsQuery = z.infer<typeof agentReadsQuerySchema>;
export type AgentReadStatsQuery = z.infer<typeof agentReadStatsQuerySchema>;
export type ReportQuery = z.infer<typeof reportQuerySchema>;
export type ReportExportQuery = z.infer<typeof reportExportQuerySchema>;
export type CreateReportSynthesisRequestInput = z.infer<typeof createReportSynthesisRequestInputSchema>;
export type ReportSynthesisRequestQuery = z.infer<typeof reportSynthesisRequestQuerySchema>;
export type ReportSynthesisContextQuery = z.infer<typeof reportSynthesisContextQuerySchema>;
export type RetryReportSynthesisRequestInput = z.infer<typeof retryReportSynthesisRequestInputSchema>;
export type CancelReportSynthesisRequestInput = z.infer<typeof cancelReportSynthesisRequestInputSchema>;
export type SaveReportSummaryInput = z.infer<typeof saveReportSummaryInputSchema>;
export type UpdateSessionVerificationInput = z.infer<typeof updateSessionVerificationInputSchema>;
export type UpdateSessionMetadataInput = z.infer<typeof updateSessionMetadataInputSchema>;
export type AttachEvidenceInput = z.infer<typeof attachEvidenceInputSchema>;
export type RecordKnowledgeInput = z.infer<typeof recordKnowledgeInputSchema>;
export type UpdateKnowledgeInput = z.infer<typeof updateKnowledgeInputSchema>;
export type SetKnowledgeConventionInput = z.infer<typeof setKnowledgeConventionInputSchema>;
export type KnowledgeQuery = z.infer<typeof knowledgeQuerySchema>;
export type KnowledgeHistoryQuery = z.infer<typeof knowledgeHistoryQuerySchema>;
export type GraphQuery = z.infer<typeof graphQuerySchema>;
export type MetadataBackfillPreviewQuery = z.infer<typeof metadataBackfillPreviewQuerySchema>;
export type MetadataBackfillApplyInput = z.infer<typeof metadataBackfillApplyInputSchema>;
export type CreateMetadataBackfillRequestInput = z.infer<typeof createMetadataBackfillRequestInputSchema>;
export type MetadataBackfillRequestQuery = z.infer<typeof metadataBackfillRequestQuerySchema>;
export type MetadataBackfillRequestContextQuery = z.infer<typeof metadataBackfillRequestContextQuerySchema>;
export type CancelMetadataBackfillRequestInput = z.infer<typeof cancelMetadataBackfillRequestInputSchema>;
export type HandoffImportOptions = z.infer<typeof handoffImportOptionsSchema>;
export type HandoffImportApplyInput = z.infer<typeof handoffImportApplyInputSchema>;
export type ProjectStatusQuery = z.infer<typeof projectStatusQuerySchema>;
export type SessionDetailQuery = z.infer<typeof sessionDetailQuerySchema>;
export type McpListSessionsInput = z.infer<typeof mcpListSessionsInputSchema>;
export type StoredKnowledgeCandidateOverlap = z.infer<typeof storedKnowledgeCandidateOverlapsSchema>[number];
export type McpCreateReportSynthesisRequestInput = z.infer<typeof mcpCreateReportSynthesisRequestInputSchema>;
export type McpCreateMetadataBackfillRequestInput = z.infer<typeof mcpCreateMetadataBackfillRequestInputSchema>;

const cleanupIdSchema = z.string().trim().min(1).max(200);
const cleanupPageSchema = z.number().int().min(1).max(1_000_000).optional();

export const createOutstandingCleanupRequestInputSchema = z.object({
  projectId: cleanupIdSchema,
  idempotencyKey: cleanupIdSchema,
});
export const requestOutstandingCleanupInputSchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000),
  idempotencyKey: cleanupIdSchema
    .optional()
    .describe("Optional; the server generates one. An open request is returned either way."),
});
export const outstandingCleanupRequestQuerySchema = z.object({
  projectId: cleanupIdSchema.optional(),
  status: z.enum(OUTSTANDING_CLEANUP_REQUEST_STATUSES).optional(),
  page: cleanupPageSchema,
  pageSize: z.number().int().min(1).max(100).optional(),
});
/**
 * The Agent's read of the requests: by cursor only. `limit` is at most L = floor((B - F) / w_min), the most requests one
 * answer can hold (`CLEANUP_REQUESTS_PAGE_LIMIT`); without it a page is filled up to the answer's budget.
 */
export const mcpOutstandingCleanupRequestQuerySchemaBase = outstandingCleanupRequestQuerySchema
  .omit({ page: true, pageSize: true })
  .extend({
    projectRoot: z.string().trim().min(1).max(1_000).optional(),
    cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
    limit: z.number().int().min(1).max(CLEANUP_REQUESTS_PAGE_LIMIT).optional(),
  })
  .strict();
export const mcpOutstandingCleanupRequestQuerySchema = mcpOutstandingCleanupRequestQuerySchemaBase.refine(
  (value) => !(value.projectRoot && value.projectId),
  { message: "Provide projectRoot or projectId, not both." },
);
const agentReviewIdSchema = z.string().trim().min(1).max(200);
const agentReviewReasonSchema = z.string().trim().min(1).max(2_000);

export const requestAgentReviewInputSchema = z.object({
  projectRoot: z.string().trim().min(1).max(1_000),
  idempotencyKey: agentReviewIdSchema
    .optional()
    .describe("Optional; the server generates one. An open request is returned either way."),
});
export const createAgentReviewRequestInputSchema = z.object({
  projectId: agentReviewIdSchema,
  idempotencyKey: agentReviewIdSchema,
});
export const agentReviewRequestQuerySchema = z.object({
  projectId: agentReviewIdSchema.optional(),
  status: z.enum(AGENT_REVIEW_REQUEST_STATUSES).optional(),
  page: cleanupPageSchema,
  pageSize: z.number().int().min(1).max(20).default(5),
});
/** A snapshot read by cursor only: each page is cut by the answer's budget, so it takes no page size. */
export const agentReviewContextQuerySchemaBase = z
  .object({
    requestId: agentReviewIdSchema.optional(),
    projectRoot: z.string().trim().min(1).max(1_000).optional(),
    cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
  })
  .strict();
export const agentReviewContextQuerySchema = agentReviewContextQuerySchemaBase.refine(
  (value) => Boolean(value.requestId || value.projectRoot),
  { message: "Provide requestId or projectRoot." },
);

const agentReviewKnowledgeSchema = z
  .object({
    kind: knowledgeKindSchema.default("decision"),
    title: z.string().trim().min(1).max(300),
    body: z.string().trim().min(1).max(20_000),
    tags: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
    references: z.array(z.string().trim().min(1).max(1_000)).max(30).optional(),
    appliesTo: knowledgeAppliesToSchema.optional(),
  })
  .strict();

const agentReviewDecisionVerdictSchema = z
  .object({
    itemKind: z.literal("decision"),
    itemId: agentReviewIdSchema,
    verdict: z.enum(["confirm", "reject", "promote"]),
    reason: agentReviewReasonSchema,
    knowledge: agentReviewKnowledgeSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.verdict === "promote" && !value.knowledge) {
      context.addIssue({
        code: "custom",
        path: ["knowledge"],
        message: "knowledge is required to promote a decision.",
      });
    }
    if (value.verdict !== "promote" && value.knowledge) {
      context.addIssue({ code: "custom", path: ["knowledge"], message: "knowledge is only allowed when promoting." });
    }
  });

const agentReviewCandidateVerdictSchema = z
  .object({
    itemKind: z.literal("candidate"),
    itemId: agentReviewIdSchema,
    verdict: z.enum(["accept", "reject"]),
    reason: agentReviewReasonSchema,
    edits: knowledgeCandidateEditsSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.verdict !== "accept" && value.edits) {
      context.addIssue({ code: "custom", path: ["edits"], message: "edits are only allowed when accepting." });
    }
  });

const agentReviewKnowledgeVerdictSchema = z
  .object({
    itemKind: z.literal("knowledge"),
    itemId: agentReviewIdSchema,
    verdict: z.enum(["confirm", "archive", "supersede"]),
    reason: agentReviewReasonSchema,
    knowledge: agentReviewKnowledgeSchema.extend({ kind: knowledgeKindSchema.optional() }).strict().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.verdict === "supersede" && !value.knowledge) {
      context.addIssue({
        code: "custom",
        path: ["knowledge"],
        message: "knowledge is required to supersede a Knowledge item.",
      });
    }
    if (value.verdict !== "supersede" && value.knowledge) {
      context.addIssue({ code: "custom", path: ["knowledge"], message: "knowledge is only allowed when superseding." });
    }
  });

export const submitAgentReviewVerdictsInputSchemaBase = z
  .object({
    requestId: agentReviewIdSchema,
    idempotencyKey: agentReviewIdSchema,
    verdicts: z
      .array(
        z.discriminatedUnion("itemKind", [
          agentReviewDecisionVerdictSchema,
          agentReviewCandidateVerdictSchema,
          agentReviewKnowledgeVerdictSchema,
        ]),
      )
      .max(50),
    complete: z.boolean().optional(),
  })
  .strict();

export const submitAgentReviewVerdictsInputSchema = submitAgentReviewVerdictsInputSchemaBase.superRefine(
  (value, context) => {
    const keys = value.verdicts.map((verdict) => `${verdict.itemKind}:${verdict.itemId}`);
    if (new Set(keys).size !== keys.length) {
      context.addIssue({ code: "custom", path: ["verdicts"], message: "Each item may appear once." });
    }
    if (value.verdicts.length === 0 && !value.complete) {
      context.addIssue({ code: "custom", path: ["verdicts"], message: "Provide verdicts, or set complete to true." });
    }
  },
);

export const overturnAgentReviewInputSchema = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000),
    itemKind: z.enum(AGENT_REVIEW_ITEM_KINDS),
    itemId: agentReviewIdSchema,
    expectedRequestId: agentReviewIdSchema
      .optional()
      .describe("The request of the Agent decision being reversed, as listed. Left out only when the list names none."),
    expectedKnowledgeRevision: z
      .string()
      .max(200)
      .optional()
      .describe("Knowledge only: the knowledgeRevision listed with the verdict."),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.itemKind === "knowledge" && input.expectedKnowledgeRevision === undefined)
      context.addIssue({
        code: "custom",
        path: ["expectedKnowledgeRevision"],
        message: "A Knowledge overturn names the knowledgeRevision it saw.",
      });
    if (input.itemKind === "knowledge" && input.expectedRequestId === undefined)
      context.addIssue({
        code: "custom",
        path: ["expectedRequestId"],
        message: "A Knowledge overturn names the request it saw.",
      });
  });

export const agentReviewedKnowledgeQuerySchema = z
  .object({
    projectRoot: z.string().trim().min(1).max(1_000).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: cursorSchema.optional(),
  })
  .strict();

export const agentReviewRequestIdSchema = z.object({ requestId: agentReviewIdSchema });
export const outstandingCleanupRequestIdSchema = z.object({ requestId: cleanupIdSchema });
/** A snapshot and its later Sessions read by cursor only: each page is cut by the answer's budget. */
export const outstandingCleanupContextQuerySchemaBase = z
  .object({
    requestId: cleanupIdSchema.optional(),
    projectRoot: z.string().trim().min(1).max(1_000).optional(),
    cursor: cursorSchema.optional().describe("completeness.nextCursor of the previous page."),
  })
  .strict();
export const outstandingCleanupContextQuerySchema = outstandingCleanupContextQuerySchemaBase.refine(
  (value) => Boolean(value.requestId) !== Boolean(value.projectRoot),
  { message: "Provide exactly one of requestId or projectRoot." },
);
export const submitOutstandingCleanupProposalsInputSchema = z.object({
  requestId: cleanupIdSchema,
  idempotencyKey: cleanupIdSchema,
  examinedItemIds: z.array(cleanupIdSchema).min(1).max(100),
  proposals: z
    .array(
      z
        .object({
          itemId: cleanupIdSchema,
          status: z.enum(OUTSTANDING_CLEANUP_VERDICT_STATUSES),
          reason: z.string().trim().min(1).max(2_000),
          evidenceSessionIds: z.array(cleanupIdSchema).max(10).default([]),
        })
        .refine((proposal) => proposal.status === "acknowledged" || proposal.evidenceSessionIds.length > 0, {
          message: "completed and not_needed verdicts need at least one evidence Session.",
          path: ["evidenceSessionIds"],
        }),
    )
    .max(100),
});
export const outstandingCleanupProposalQuerySchema = z.object({
  requestId: cleanupIdSchema,
  reviewStatus: z.enum(OUTSTANDING_CLEANUP_PROPOSAL_STATUSES).optional(),
  page: cleanupPageSchema,
  pageSize: z.number().int().min(1).max(100).optional(),
});
export const projectDataExportTableColumns = PROJECT_DATA_EXPORT_COLUMNS;

// Far below what recursive consumers (JSON.stringify, zod, structured clone) can survive.
export const MAX_STORED_JSON_DEPTH = 100;

/** A single linear scan outside strings, safe on hostile text before JSON.parse. */
export function jsonTextExceedsDepth(text: string, limit: number = MAX_STORED_JSON_DEPTH): boolean {
  let depth = 0;
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (inString) {
      if (code === 0x5c) {
        index += 1; // A backslash escapes the next character, including a quote.
      } else if (code === 0x22) {
        inString = false;
      }
    } else if (code === 0x22) {
      inString = true;
    } else if (code === 0x5b || code === 0x7b) {
      depth += 1;
      if (depth > limit) return true;
    } else if ((code === 0x5d || code === 0x7d) && depth > 0) {
      depth -= 1;
    }
  }
  return false;
}

export const MAX_PROJECT_DATA_VALUE_LENGTH = 2_000_000;

/**
 * Names the value by table, row and column, as `tables.sessions[0].summary`, from a bundle path or a row path. The
 * column is a key of the uploaded row, so it enters the message only through `boundedText` (the table too: this takes
 * any path, and the cost of bounding it is 13 units).
 */
export function projectDataValueTooLongMessage(path: readonly PropertyKey[]): string {
  const at = path.indexOf("tables");
  const [table, index, column] = at >= 0 ? path.slice(at + 1) : [undefined, undefined, path.at(-1)];
  const name =
    table === undefined
      ? boundedText(String(column))
      : `tables.${boundedText(String(table))}[${String(index)}].${boundedText(String(column))}`;
  return `${name} 超過每個值 ${MAX_PROJECT_DATA_VALUE_LENGTH.toLocaleString("en-US")} 字元的大小上限。`;
}

const projectDataValueSchema = z.union([
  z.string().max(MAX_PROJECT_DATA_VALUE_LENGTH, { error: (issue) => projectDataValueTooLongMessage(issue.path ?? []) }),
  z.number().finite(),
  z.null(),
]);
export { MAX_PROJECT_DATA_ROWS };
export const projectDataImportRowSchema = z.record(z.string().regex(/^[a-z_]+$/), projectDataValueSchema);
const projectDataRows = z.array(projectDataImportRowSchema).max(MAX_PROJECT_DATA_ROWS);
const projectDataTablesShape = {
  projects: projectDataRows,
  sessions: projectDataRows,
  work_events: projectDataRows,
  raw_snapshots: projectDataRows,
  evidence: projectDataRows,
  void_audit: projectDataRows,
  session_verification_updates: projectDataRows,
  session_links: projectDataRows,
  knowledge: projectDataRows,
  session_decisions: projectDataRows,
  knowledge_pages: projectDataRows,
  knowledge_page_versions: projectDataRows,
  knowledge_audit: projectDataRows,
  session_diagrams: projectDataRows,
  knowledge_feedback: projectDataRows,
  knowledge_candidate_requests: projectDataRows,
  knowledge_candidates: projectDataRows,
  report_synthesis_requests: projectDataRows,
  report_summaries: projectDataRows,
  report_presentations: projectDataRows.default([]),
  attention_preferences: projectDataRows.default([]),
  metadata_backfill_requests: projectDataRows,
  session_summary_updates: projectDataRows,
  session_work_summary_updates: projectDataRows,
  outstanding_items: projectDataRows,
  outstanding_item_events: projectDataRows,
  outstanding_cleanup_requests: projectDataRows,
  outstanding_cleanup_submissions: projectDataRows,
  outstanding_cleanup_request_items: projectDataRows,
  outstanding_cleanup_proposals: projectDataRows,
  outstanding_cleanup_proposal_evidence: projectDataRows,
  agent_review_requests: projectDataRows.default([]),
  agent_review_submissions: projectDataRows.default([]),
  agent_review_request_items: projectDataRows.default([]),
  // Which report version replaced which; a file from before it has none (a format-1 file's flag is converted on import).
  report_summary_replacements: projectDataRows.default([]),
};

export const PROJECT_DATA_IMPORT_TABLE_ORDER: readonly string[] = Object.keys(projectDataTablesShape);

export const projectDataExportScopeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("all") }).strict(),
  z.object({ type: z.literal("project"), projectId: z.string().trim().min(1).max(200) }).strict(),
]);

const projectDataImportStatusValues: Partial<
  Record<(typeof PROJECT_DATA_TABLES)[number], Record<string, readonly string[]>>
> = {
  projects: { status: PROJECT_STATUSES },
  outstanding_cleanup_requests: { status: OUTSTANDING_CLEANUP_REQUEST_STATUSES },
  outstanding_cleanup_proposals: {
    target_status: ["completed", "not_needed"],
    review_status: OUTSTANDING_CLEANUP_PROPOSAL_STATUSES,
    kind: OUTSTANDING_CLEANUP_PROPOSAL_KINDS,
  },
  sessions: { status: ["finalized"], execution_status: ["completed"] },
  work_events: { type: WORK_EVENT_TYPES },
  raw_snapshots: { kind: ["handoff"] },
  void_audit: { target_type: ["session", "evidence"], action: ["voided", "restored"] },
  session_verification_updates: { source: ["web", "agent"] },
  session_links: { relation: ["continues", "related"], source: ["web", "agent"] },
  knowledge: { kind: KNOWLEDGE_KINDS, status: KNOWLEDGE_STATUSES },
  session_decisions: {
    origin: SESSION_DECISION_ORIGINS,
    review_status: SESSION_DECISION_REVIEW_STATUSES,
    reviewed_by: ["user", "agent"],
  },
  knowledge_page_versions: { author: KNOWLEDGE_PAGE_AUTHORS },
  knowledge_audit: { action: ["created", "updated", "archived", "restored"] },
  knowledge_feedback: { kind: KNOWLEDGE_FEEDBACK_KINDS },
  session_diagrams: { kind: SESSION_DIAGRAM_KINDS },
  knowledge_candidate_requests: { status: METADATA_BACKFILL_REQUEST_STATUSES },
  knowledge_candidates: {
    kind: KNOWLEDGE_KINDS,
    status: ["proposed", "accepted", "rejected"],
    reviewed_by: ["user", "agent"],
  },
  report_synthesis_requests: {
    scope_type: REPORT_SYNTHESIS_SCOPE_TYPES,
    period: WORK_REPORT_PERIODS,
    status: REPORT_SYNTHESIS_STATUSES,
  },
  report_summaries: { period: WORK_REPORT_PERIODS },
  report_summary_replacements: { period: WORK_REPORT_PERIODS },
  report_presentations: { actor: ["web"] },
  attention_preferences: { kind: [...ATTENTION_KINDS, "cleanup"], state: ["visible", "hidden", "snoozed"] },
  metadata_backfill_requests: { scope_type: METADATA_BACKFILL_SCOPE_TYPES, status: METADATA_BACKFILL_REQUEST_STATUSES },
  session_summary_updates: { mode: SESSION_SUMMARY_UPDATE_MODES },
  session_work_summary_updates: { mode: WORK_SUMMARY_UPDATE_MODES },
  outstanding_items: { status: OUTSTANDING_ITEM_STATUSES },
  outstanding_item_events: {
    from_status: [...OUTSTANDING_ITEM_STATUSES],
    to_status: OUTSTANDING_ITEM_STATUSES,
    source: ["agent", "web", "migration"],
  },
  agent_review_requests: { status: AGENT_REVIEW_REQUEST_STATUSES },
  agent_review_request_items: {
    item_kind: AGENT_REVIEW_ITEM_KINDS,
    verdict: ["confirm", "reject", "promote", "accept", "archive", "supersede"],
    outcome: ["applied", "skipped_stale", "skipped_reviewed"],
  },
};

const NULLABLE_STATUS_COLUMNS = new Set(["from_status", "reviewed_by", "verdict", "outcome"]);

const projectDataRequiredColumns: Record<(typeof PROJECT_DATA_TABLES)[number], readonly string[]> = {
  projects: ["id", "name", "root_path", "status", "created_at", "updated_at"],
  sessions: [
    "id",
    "project_id",
    "idempotency_key",
    "title",
    "summary",
    "work_summary_json",
    "status",
    "execution_status",
    "completed_at",
    "created_at",
    "changed_files_json",
    "changed_files_provenance_json",
    "changed_file_changes_json",
  ],
  work_events: ["id", "session_id", "type", "summary", "occurred_at"],
  raw_snapshots: ["id", "session_id", "project_id", "kind", "content", "captured_at"],
  evidence: ["id", "session_id", "project_id", "kind", "reference", "captured_at"],
  void_audit: ["id", "target_type", "target_id", "session_id", "project_id", "action", "occurred_at"],
  session_verification_updates: ["id", "session_id", "source", "resulting_json", "created_at"],
  session_links: ["id", "session_id", "related_session_id", "relation", "source", "created_at"],
  knowledge: [
    "id",
    "project_id",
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
  ],
  session_decisions: ["id", "session_id", "project_id", "position", "text", "origin", "review_status"],
  knowledge_pages: ["id", "project_id", "slug", "title", "question", "sections_json", "created_at", "updated_at"],
  knowledge_page_versions: [
    "id",
    "page_id",
    "project_id",
    "title",
    "question",
    "sections_json",
    "author",
    "created_at",
  ],
  knowledge_audit: ["id", "knowledge_id", "project_id", "action", "after_json", "changed_fields_json", "occurred_at"],
  knowledge_feedback: ["id", "knowledge_id", "project_id", "kind", "occurred_at"],
  session_diagrams: [
    "id",
    "session_id",
    "project_id",
    "idempotency_key",
    "title",
    "kind",
    "format_version",
    "source",
    "created_at",
  ],
  knowledge_candidate_requests: [
    "id",
    "project_id",
    "status",
    "requested_at",
    "source_session_ids_json",
    "candidate_count",
  ],
  knowledge_candidates: [
    "id",
    "request_id",
    "project_id",
    "kind",
    "title",
    "body",
    "tags_json",
    "references_json",
    "applies_to_json",
    "rationale",
    "status",
    "created_at",
  ],
  report_synthesis_requests: [
    "id",
    "idempotency_key",
    "scope_type",
    "period",
    "range_from",
    "range_to",
    "status",
    "requested_at",
    "source_session_ids_json",
  ],
  report_presentations: ["id", "summary_id", "state_json", "actor", "created_at"],
  attention_preferences: [
    "id",
    "project_id",
    "kind",
    "source_id",
    "source_revision",
    "state",
    "revision",
    "updated_at",
  ],
  report_summaries: [
    "id",
    "request_id",
    "period",
    "range_from",
    "range_to",
    "title",
    "executive_summary",
    "themes_json",
    "highlights_json",
    "verification_json",
    "comparison_json",
    "risks_json",
    "decisions_json",
    "next_steps_json",
    "source_session_ids_json",
    "generated_by_agent",
    "prompt_version",
    "created_at",
  ],
  report_summary_replacements: ["id", "replaced_id", "replaced_by_id", "period", "range_from", "range_to"],
  metadata_backfill_requests: [
    "id",
    "idempotency_key",
    "scope_type",
    "status",
    "requested_at",
    "source_session_ids_json",
  ],
  session_summary_updates: [
    "id",
    "session_id",
    "idempotency_key",
    "mode",
    "summary",
    "previous_summary",
    "resulting_summary",
    "created_at",
  ],
  session_work_summary_updates: [
    "id",
    "session_id",
    "idempotency_key",
    "mode",
    "work_summary_json",
    "previous_work_summary_json",
    "resulting_work_summary_json",
    "created_at",
  ],
  outstanding_items: [
    "id",
    "source_session_id",
    "project_id",
    "position",
    "text",
    "status",
    "created_at",
    "updated_at",
  ],
  outstanding_item_events: ["id", "item_id", "project_id", "to_status", "source", "created_at"],
  outstanding_cleanup_requests: ["id", "project_id", "idempotency_key", "status", "requested_at", "item_count"],
  outstanding_cleanup_submissions: ["id", "request_id", "project_id", "idempotency_key", "payload_hash", "created_at"],
  outstanding_cleanup_request_items: [
    "id",
    "request_id",
    "project_id",
    "item_id",
    "source_session_id",
    "position",
    "text",
    "item_updated_at",
    "source_updated_at",
    "source_fingerprint",
    "source_completed_at",
  ],
  outstanding_cleanup_proposals: [
    "id",
    "request_id",
    "project_id",
    "request_item_id",
    "submission_id",
    "target_status",
    "reason",
    "review_status",
    "created_at",
  ],
  outstanding_cleanup_proposal_evidence: [
    "id",
    "proposal_id",
    "project_id",
    "session_id",
    "session_updated_at",
    "session_fingerprint",
    "session_completed_at",
  ],
  agent_review_requests: [
    "id",
    "project_id",
    "idempotency_key",
    "status",
    "requested_at",
    "item_count",
    "omitted_count",
  ],
  agent_review_submissions: [
    "id",
    "request_id",
    "project_id",
    "idempotency_key",
    "payload_hash",
    "results_json",
    "created_at",
  ],
  agent_review_request_items: ["id", "request_id", "project_id", "item_kind", "item_id", "position", "fingerprint"],
};
const projectDataNumericColumns: Partial<Record<(typeof PROJECT_DATA_TABLES)[number], readonly string[]>> = {
  knowledge_candidate_requests: ["candidate_count"],
  report_presentations: ["revision"],
  attention_preferences: ["revision"],
  sessions: ["changed_files_confirmed", "redaction_count"],
  session_decisions: ["position"],
  outstanding_items: ["position"],
  outstanding_cleanup_requests: ["item_count"],
  outstanding_cleanup_request_items: ["position"],
  agent_review_requests: ["item_count", "omitted_count"],
  agent_review_request_items: ["position", "decision_sequence"],
  knowledge_pages: ["version"],
  knowledge_page_versions: ["version"],
  session_diagrams: ["format_version"],
  knowledge_audit: ["sequence"],
};

function omittedColumns(table: (typeof PROJECT_DATA_TABLES)[number]): Record<string, null> {
  return Object.fromEntries(projectDataExportTableColumns[table].map((column) => [column, null]));
}

/** Columns added after the portable format shipped, with the value to assume when an older export omits them. */
export const projectDataColumnDefaults: Partial<
  Record<(typeof PROJECT_DATA_TABLES)[number], Readonly<Record<string, string | number | null>>>
> = {
  sessions: {
    changed_files_confirmed: 0,
    redaction_count: 0,
    agent_client: null,
    agent_model: null,
    content_updated_at: null,
  },
  // A file from before items recorded leaving their list says nothing about it.
  outstanding_items: { retired_at: null },
  // Rows reviewed before Agent review existed carry no attribution and read as reviewed by the user.
  session_decisions: { reviewed_by: null, review_reason: null, review_request_id: null, retired_at: null },
  session_links: { removed_at: null, changed_at: null },
  // A request from before stored calendars has none: its zone is not recorded, and the import closes it if it was open.
  report_synthesis_requests: { time_zone: null, calendar_json: null, calendar_key: null },
  // Taken from the summary's request on import.
  report_summaries: { calendar_key: null },
  knowledge_feedback: { reversed_at: null, seen_json: null },
  // A format-1 audit row has no step number; 0 orders it after the numbered steps of its millisecond, then by ID.
  knowledge_audit: { sequence: 0 },
  projects: { repository_url: null },
  evidence: { state_changed_at: null },
  session_diagrams: { format_version: 1, state_changed_at: null },
  outstanding_item_events: { cleanup_request_id: null, cleanup_proposal_id: null },
  outstanding_cleanup_proposals: { kind: "resolution" },
  // Required and numeric columns still fail the row check when null, so only absent rows pass.
  agent_review_requests: omittedColumns("agent_review_requests"),
  agent_review_submissions: omittedColumns("agent_review_submissions"),
  // A file from before records has none; its versions' `is_current` flags are read into records on import.
  report_summary_replacements: omittedColumns("report_summary_replacements"),
  // A format-1 decision has no sequence; 0 orders it after the numbered decisions of its millisecond, then by ID.
  agent_review_request_items: { ...omittedColumns("agent_review_request_items"), decision_sequence: 0 },
  knowledge_page_versions: { read_from_completed_at: null, read_from_session_id: null },
  knowledge_pages: {
    checked_through_session_id: null,
    covered_through_completed_at: null,
    covered_through_session_id: null,
  },
  knowledge_candidates: { overlaps_json: null, reviewed_by: null, review_reason: null, review_request_id: null },
  knowledge: { convention_confirmed_at: null, convention_withdrawal_json: null },
};

export function projectDataColumnValue(
  table: (typeof PROJECT_DATA_TABLES)[number],
  row: Readonly<Record<string, string | number | null>>,
  column: string,
): string | number | null | undefined {
  return Object.hasOwn(row, column) ? row[column] : projectDataColumnDefaults[table]?.[column];
}

function validStoredPresentation(row: Readonly<Record<string, string | number | null>>): boolean {
  try {
    return (
      typeof row.state_json === "string" &&
      reportPresentationStateSchema.safeParse(JSON.parse(row.state_json)).success &&
      typeof row.revision === "number" &&
      Number.isSafeInteger(row.revision) &&
      row.revision > 0
    );
  } catch {
    return false;
  }
}

function validStoredSeen(value: string | number | null | undefined): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== "string") return false;
  try {
    const seen: unknown = JSON.parse(value);
    return Array.isArray(seen) && seen.every((id) => typeof id === "string");
  } catch {
    return false;
  }
}

function validStoredOverlaps(value: string | number | null | undefined): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== "string") return false;
  try {
    return storedKnowledgeCandidateOverlapsSchema.safeParse(JSON.parse(value)).success;
  } catch {
    return false;
  }
}

export interface ProjectDataBundleIssue {
  path: (string | number)[];
  message: string;
}

export type ProjectDataBundleIssueSink = (issue: ProjectDataBundleIssue) => void;

export type ProjectDataRowChecker = (
  row: Readonly<Record<string, string | number | null>>,
  index: number,
  addIssue: ProjectDataBundleIssueSink,
) => void;

/**
 * Columns an older file may carry that are no longer stored: read once on import and converted. `is_current` (1.7) is
 * the flag of the current report version; the import turns each group's flags into replacement records.
 */
export const PROJECT_DATA_LEGACY_COLUMNS: Partial<Record<(typeof PROJECT_DATA_TABLES)[number], readonly string[]>> = {
  report_summaries: ["is_current"],
  // 1.8 files before the source became this machine's own (#706 A3 r4): read, never stored.
  sessions: ["checkout"],
};

// The stored-time columns in the order of the lists that declare them; a group's place is its column's place, so the
// whole-file import (tables in `PROJECT_DATA_TABLES` order) and the streaming import (tables in the file's order) word
// one file alike.
const TIME_GROUP_POSITION = new Map(
  [...TIME_COLUMN_LIST, ...TIME_JSON_FIELDS.map(timeJsonFieldColumn)].map(
    (column, position) => [`${column.table}.${column.column}`, position] as const,
  ),
);

interface TimeGroup {
  /** The first distinct value met, which the line quotes. */
  first: StoredTimeFinding;
  distinct: number;
  rows: number;
}

/**
 * The stored times of a file's rows that import must refuse, collected over the whole file: every distinct (column,
 * value) is kept with its count, so a tool that must list them all can. The refusal is a summary, because it travels in
 * a response whose size does not follow the file's: one line per group of a column and a kind (`outside` or
 * `unreadable`), at most NAMED_KEY_LIMIT lines, the groups after them named by column (at most NAMED_KEY_LIMIT) and
 * counted. A group of one value reads as the upgrade's line for it; a group of several adds how many other values and
 * rows it holds. The quoted value is a `boundedText`. There are at most two groups per column, so the lines depend on
 * the schema, not on the file.
 */
export class ProjectDataTimeFindings extends StoredTimeFindings {
  public issue(): ProjectDataBundleIssue | undefined {
    const findings = this.list;
    if (findings.length === 0) return undefined;
    const groups = new Map<string, TimeGroup>();
    for (const finding of findings) {
      const key = `${finding.table}.${finding.column} ${finding.kind}`;
      const group = groups.get(key);
      if (group) {
        group.distinct += 1;
        group.rows += finding.count;
      } else groups.set(key, { first: finding, distinct: 1, rows: finding.count });
    }
    // A finding's column comes from the same lists as TIME_GROUP_POSITION, so it has a position.
    const place = ({ first }: TimeGroup) =>
      TIME_GROUP_POSITION.get(`${first.table}.${first.column}`)! * 2 + (first.kind === "outside" ? 0 : 1);
    const ordered = [...groups.values()].sort((a, b) => place(a) - place(b));
    const rest = ordered.slice(NAMED_KEY_LIMIT);
    const restColumns = [...new Set(rest.map(({ first }) => `${first.table}.${first.column}`))];
    return {
      path: ["tables"],
      message: [
        `${findings.reduce((total, finding) => total + finding.count, 0)} stored time value(s) in the file are not valid times for this version; nothing was imported:`,
        ...ordered
          .slice(0, NAMED_KEY_LIMIT)
          .map(({ first, distinct, rows }) =>
            storedTimeGroupLine(
              { ...first, value: typeof first.value === "string" ? boundedText(first.value) : first.value },
              distinct > 1 ? ` and ${distinct - 1} other value(s) in ${rows - first.count} row(s)` : "",
            ),
          ),
        ...(rest.length > 0
          ? [
              `  and ${rest.length} more group(s) in: ${restColumns.slice(0, NAMED_KEY_LIMIT).join(", ")}${restColumns.length > NAMED_KEY_LIMIT ? ` and ${restColumns.length - NAMED_KEY_LIMIT} more column(s)` : ""}`,
            ]
          : []),
        "Give each text its time in the database the file came from (an upgrade there lists them and takes the readings), then export again.",
      ].join("\n"),
    };
  }
}

/** A checker for one table's rows. Stored-time refusals are collected in `times`, over the whole file, not raised per row. */
export function createProjectDataRowChecker(
  table: (typeof PROJECT_DATA_TABLES)[number],
  times: ProjectDataTimeFindings,
): ProjectDataRowChecker {
  const expected = new Set<string>([
    ...projectDataExportTableColumns[table],
    ...(PROJECT_DATA_LEGACY_COLUMNS[table] ?? []),
  ]);
  const defaults = projectDataColumnDefaults[table] ?? {};
  // Built once per table: the row check runs up to 200,000 times.
  const required = new Set(projectDataRequiredColumns[table]);
  const numeric = new Set(projectDataNumericColumns[table] ?? []);
  const timeColumns = new Map(
    Object.entries(TIME_COLUMNS[table] ?? {}).map(([column, entry]) => [column, { table, column, ...entry }] as const),
  );
  const timeJsonFields = new Map(
    TIME_JSON_FIELDS.filter((field) => field.table === table).map((field) => [field.column, field] as const),
  );
  const ids = new Set<string>();
  return (row, index, addIssue) => {
    // Before any JSON.parse below: a hostile deeply nested value must be rejected by a linear scan, not parsed.
    const tooDeep = Object.entries(row).find(
      ([column, value]) => column.endsWith("_json") && typeof value === "string" && jsonTextExceedsDepth(value),
    );
    if (tooDeep) {
      addIssue({
        path: ["tables", table, index, tooDeep[0]],
        message: `${table}.${boundedText(tooDeep[0])} 的巢狀層數不可超過 ${MAX_STORED_JSON_DEPTH} 層。`,
      });
      return;
    }
    if (
      table === "session_diagrams" &&
      (projectDataColumnValue(table, row, "format_version") !== 1 ||
        (row.kind === "architecture" && (typeof row.source !== "string" || !parseArchitectureDiagram(row.source))))
    ) {
      addIssue({
        path: ["tables", table, index],
        message: "Invalid diagram version or architecture source.",
      });
    }
    if (
      table === "attention_preferences" &&
      (typeof row.revision !== "number" ||
        !Number.isSafeInteger(row.revision) ||
        row.revision < 1 ||
        typeof row.source_revision !== "string" ||
        !/^[a-f0-9]{64}$/.test(row.source_revision) ||
        (row.state === "snoozed"
          ? typeof row.snoozed_until !== "string" || readInstant(row.snoozed_until).kind !== "instant"
          : row.snoozed_until !== null))
    )
      addIssue({
        path: ["tables", table, index],
        message: "Invalid attention preference.",
      });
    if (table === "report_presentations" && !validStoredPresentation(row))
      addIssue({
        path: ["tables", table, index],
        message: "Invalid report presentation state or revision.",
      });
    if (table === "knowledge_feedback" && !validStoredSeen(row.seen_json))
      addIssue({ path: [index, "seen_json"], message: "seen_json 必須是 Session ID 的 JSON 陣列。" });
    if (table === "knowledge_candidates" && !validStoredOverlaps(row.overlaps_json))
      addIssue({
        path: ["tables", table, index, "overlaps_json"],
        message: "Invalid knowledge candidate overlap advisory.",
      });
    if (
      table === "report_synthesis_requests" &&
      row.time_zone !== undefined &&
      row.time_zone !== null &&
      (typeof row.time_zone !== "string" || !isTimeZone(row.time_zone))
    )
      addIssue({
        path: ["tables", table, index, "time_zone"],
        message: "report_synthesis_requests.time_zone must be an IANA time zone name or null.",
      });
    if (table === "report_synthesis_requests" && row.calendar_json !== undefined && row.calendar_json !== null) {
      const problem =
        typeof row.calendar_json !== "string"
          ? "is not text"
          : typeof row.time_zone !== "string"
            ? "has no zone label"
            : typeof row.period !== "string" || typeof row.range_from !== "string" || typeof row.range_to !== "string"
              ? "has no dates"
              : reportCalendarIssue(row.calendar_json, row.period as WorkReportPeriod, {
                  from: row.range_from,
                  to: row.range_to,
                });
      if (problem)
        addIssue({
          path: ["tables", table, index, "calendar_json"],
          message: `report_synthesis_requests.calendar_json ${problem}.`,
        });
    }
    if (table === "report_summaries" && row.is_current !== undefined && row.is_current !== 0 && row.is_current !== 1)
      addIssue({
        path: ["tables", table, index, "is_current"],
        message: "report_summaries.is_current must be 0 or 1.",
      });
    if (
      table === "report_summary_replacements" &&
      (typeof row.replaced_id !== "string" ||
        typeof row.replaced_by_id !== "string" ||
        row.id !== JSON.stringify([row.replaced_id, row.replaced_by_id]))
    )
      addIssue({
        path: ["tables", table, index, "id"],
        message: "report_summary_replacements.id must be the JSON array of replaced_id and replaced_by_id.",
      });
    const keys = Object.keys(row);
    const missingRequired = projectDataExportTableColumns[table].some(
      (column) => !Object.hasOwn(row, column) && !(column in defaults),
    );
    if (missingRequired || keys.some((key) => !expected.has(key))) {
      addIssue({
        path: ["tables", table, index],
        message: `Each ${table} row must contain exactly the supported columns.`,
      });
    }
    if (typeof row.id !== "string" || row.id.length === 0 || ids.has(row.id)) {
      addIssue({
        path: ["tables", table, index, "id"],
        message: "Each row id must be unique and non-empty.",
      });
    } else {
      ids.add(row.id);
    }
    for (const column of projectDataExportTableColumns[table]) {
      const value = projectDataColumnValue(table, row, column);
      if (numeric.has(column)) {
        if (
          typeof value !== "number" ||
          !Number.isInteger(value) ||
          value < 0 ||
          (column === "changed_files_confirmed" && value > 1)
        ) {
          addIssue({
            path: ["tables", table, index, column],
            message: `${table}.${column} 必須是有效的整數。`,
          });
        }
      } else if (required.has(column) ? typeof value !== "string" : value !== null && typeof value !== "string") {
        addIssue({
          path: ["tables", table, index, column],
          message: `${table}.${column} 必須是文字或允許的空值。`,
        });
      }
      const timeColumn = typeof value === "string" ? timeColumns.get(column) : undefined;
      if (timeColumn) times.add(timeColumn, value);
      const timeJsonField = typeof value === "string" ? timeJsonFields.get(column) : undefined;
      if (timeJsonField) {
        const entry = timeJsonFieldColumn(timeJsonField);
        for (const refused of readStoredJsonTimes(timeJsonField, value as string).refused) times.add(entry, refused);
      }
      if (typeof value === "string" && column.endsWith("_json")) {
        try {
          JSON.parse(value);
        } catch {
          addIssue({
            path: ["tables", table, index, column],
            message: `${table}.${column} 必須包含有效的 JSON。`,
          });
        }
      }
    }
    if (
      table === "projects" &&
      typeof row.root_path === "string" &&
      !/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(row.root_path)
    ) {
      addIssue({
        path: ["tables", table, index, "root_path"],
        message: "專案根路徑必須是絕對路徑。",
      });
    }
    for (const [column, allowed] of Object.entries(projectDataImportStatusValues[table] ?? {})) {
      const value = projectDataColumnValue(table, row, column);
      if (value === null && NULLABLE_STATUS_COLUMNS.has(column)) continue;
      if (typeof value !== "string" || !allowed.includes(value)) {
        addIssue({
          path: ["tables", table, index, column],
          message: `The ${column} value is not supported for ${table}.`,
        });
      }
    }
  };
}

export function checkProjectDataBundleSummary(
  summary: { totalRows: number; scope: { type: string; projectId?: string }; hasProject(id: string): boolean },
  addIssue: ProjectDataBundleIssueSink,
): void {
  if (summary.totalRows > MAX_PROJECT_DATA_ROWS) {
    addIssue({ path: ["tables"], message: "The export contains too many records." });
  }
  if (summary.scope.type === "project" && !summary.hasProject(summary.scope.projectId ?? "")) {
    addIssue({ path: ["scope", "projectId"], message: "The selected project is missing from the export." });
  }
}

const projectDataExportBaseSchema = z
  .object({
    format: z.literal("work-intelligence-export"),
    formatVersion: z.literal([1, 2]),
    schemaVersion: z.number().int().min(1).max(100),
    exportedAt: z.string().datetime(),
    scope: projectDataExportScopeSchema,
    tables: z.object(projectDataTablesShape).strict(),
  })
  .strict();

const projectDataExportObjectSchema = projectDataExportBaseSchema.superRefine((bundle, context) => {
  const addIssue: ProjectDataBundleIssueSink = (issue) => context.addIssue({ code: "custom", ...issue });
  let totalRows = 0;
  const times = new ProjectDataTimeFindings();
  for (const table of PROJECT_DATA_TABLES) {
    const rows = bundle.tables[table];
    totalRows += rows.length;
    const checkRow = createProjectDataRowChecker(table, times);
    rows.forEach((row, index) => checkRow(row, index, addIssue));
  }
  const timeIssue = times.issue();
  if (timeIssue) addIssue(timeIssue);
  checkProjectDataBundleSummary(
    {
      totalRows,
      scope: bundle.scope,
      hasProject: (id) => bundle.tables.projects.some((project) => project.id === id),
    },
    addIssue,
  );
});

// The storage importer separately rejects unsupported versions.
export function withLegacyProjectDataTables(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const bundle = input as Record<string, unknown>;
  const tables = bundle.tables;
  if (
    typeof bundle.schemaVersion !== "number" ||
    bundle.schemaVersion >= 23 ||
    !tables ||
    typeof tables !== "object" ||
    Array.isArray(tables)
  ) {
    return input;
  }
  const sourceTables = tables as Record<string, unknown>;
  return {
    ...bundle,
    tables: {
      ...sourceTables,
      ...(bundle.schemaVersion < 22
        ? {
            outstanding_items: sourceTables.outstanding_items ?? [],
            outstanding_item_events: sourceTables.outstanding_item_events ?? [],
          }
        : {}),
      outstanding_cleanup_requests: sourceTables.outstanding_cleanup_requests ?? [],
      outstanding_cleanup_submissions: sourceTables.outstanding_cleanup_submissions ?? [],
      outstanding_cleanup_request_items: sourceTables.outstanding_cleanup_request_items ?? [],
      outstanding_cleanup_proposals: sourceTables.outstanding_cleanup_proposals ?? [],
      outstanding_cleanup_proposal_evidence: sourceTables.outstanding_cleanup_proposal_evidence ?? [],
    },
  };
}

export const projectDataExportSchema = z.preprocess(withLegacyProjectDataTables, projectDataExportObjectSchema);

export const projectDataExportEnvelopeSchema = z.preprocess(withLegacyProjectDataTables, projectDataExportBaseSchema);

export const projectDataExportRequestSchema = z
  .object({ scope: z.enum(["all", "project"]), projectId: z.string().trim().min(1).max(200).optional() })
  .strict()
  .superRefine((value, context) => {
    if (value.scope === "project" && !value.projectId) {
      context.addIssue({
        code: "custom",
        path: ["projectId"],
        message: "projectId is required for a project export.",
      });
    }
    if (value.scope === "all" && value.projectId) {
      context.addIssue({
        code: "custom",
        path: ["projectId"],
        message: "projectId is not allowed for an all-project export.",
      });
    }
  });

export const projectPathRemapSchema = z
  .object({ from: z.string().trim().min(1).max(1_000), to: z.string().trim().min(1).max(1_000) })
  .strict()
  .refine((entry) => entry.from !== entry.to, "The source and destination paths must differ.")
  .refine(
    (entry) => /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(entry.from) && /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(entry.to),
    "The source and destination path prefixes must be absolute paths.",
  );

const projectDataImportOptionsShape = {
  projectId: z.string().trim().min(1).max(200).optional(),
  remap: z.array(projectPathRemapSchema).max(20).optional(),
  strategy: z.enum(PROJECT_DATA_IMPORT_STRATEGIES).optional(),
  expectedPlanDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
};

function refineUniqueRemapSources(input: { remap?: Array<{ from: string }> }, context: z.RefinementCtx): void {
  const seen = new Set<string>();
  for (const [index, entry] of (input.remap ?? []).entries()) {
    const key = entry.from.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        path: ["remap", index, "from"],
        message: "Each source path prefix can only be mapped once.",
      });
    }
    seen.add(key);
  }
}

export const projectDataImportOptionsSchema = z
  .object(projectDataImportOptionsShape)
  .strict()
  .superRefine(refineUniqueRemapSources);

export const projectDataImportInputSchema = z
  .object({ bundle: projectDataExportSchema, ...projectDataImportOptionsShape })
  .strict()
  .superRefine(refineUniqueRemapSources);

export const projectDataImportEnvelopeSchema = z
  .object({ bundle: projectDataExportEnvelopeSchema, ...projectDataImportOptionsShape })
  .strict();
