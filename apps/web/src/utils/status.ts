import {
  PhArchive,
  PhBellZ,
  PhBookOpen,
  PhChatCircleText,
  PhCompass,
  PhPushPinSimple,
  PhCheck,
  PhWarningCircle,
  PhCheckCircle,
  PhCircleDashed,
  PhDesktop,
  PhEyeSlash,
  PhMinusCircle,
  PhProhibit,
  PhXCircle,
  PhClock,
  PhFileDashed,
  PhFolder,
  PhFolderMinus,
  PhGraduationCap,
  PhInfo,
  PhListNumbers,
  PhCircleNotch,
  PhSwap,
  PhScales,
  PhShapes,
  PhWarning,
  PhQuestion,
} from "@phosphor-icons/vue";
import { PhCircleHalfFill, PhXCircleFill } from "../components/ui/filledIcons";
import type {
  AgentObservationState,
  AgentReviewPageState,
  AgentReviewRequestStatus,
  DatabaseInspectionState,
  DatabaseMaintenanceStatus,
  DecisionFollowUpState,
  AgentHookInstallState,
  AgentMcpRegistrationState,
  AgentRegistrationSource,
  AgentSkillCopyState,
  KnowledgeCandidateRequestStatus,
  KnowledgeKind,
  KnowledgePageStatus,
  KnowledgePageReviewReason,
  KnowledgeStatus,
  MetadataBackfillRequest,
  NextStepStatus,
  OutstandingItemStatus,
  OutstandingCleanupRequestStatus,
  ProjectStatus,
  PutAwayRecord,
  ReportSynthesisRequest,
  ReportVerificationStatus,
  ReportWork,
  ReportWorkState,
  SessionDecisionRecord,
  SessionVerificationFilter,
  SystemAgentConnections,
  SystemStatus,
} from "@work-intelligence/core";
import type { IconComponent, Tone } from "../components/ui/types";
import { t, translatedRecord, type MessageKey } from "../i18n";
import { ownEntry } from "./own-entry";

export type StatusVisual = { tone: Tone; icon?: IconComponent; label: string };

/** The label is a message key translated on every read, so module-level maps follow the locale. */
function visual(tone: Tone, icon: IconComponent | undefined, label: MessageKey): StatusVisual {
  return {
    tone,
    ...(icon ? { icon } : {}),
    get label() {
      return t(label);
    },
  };
}

export type RequestStatus = ReportSynthesisRequest["status"] | MetadataBackfillRequest["status"];
export type MetadataGapKind =
  | "changed_files"
  | "changed_files_unreadable"
  | "verification_missing"
  | "verification_not_run"
  | "verification_unreadable";

/** What is stored cannot be read, which is not the same as nothing stored. */
export const unreadableStatus = visual("attention", PhWarningCircle, "status.unreadable");

export const databaseInspectionStatus: Record<DatabaseInspectionState, StatusVisual> = {
  ok: visual("success", PhCheckCircle, "status.healthy"),
  missing: visual("attention", PhWarningCircle, "status.missing"),
  unhealthy: visual("danger", PhXCircle, "status.unhealthy"),
  unreadable: visual("danger", PhWarningCircle, "status.unreadable"),
};

export function mcpRuntimeStatusVisual(status: SystemStatus["mcp"]): StatusVisual {
  if (status.restartRequired) return visual("attention", PhWarning, "status.reconnectNeeded");
  if (!status.monitoringAvailable) return visual("attention", PhWarningCircle, "status.cannotConfirm");
  if (status.updateAvailable) return visual("accent", PhWarningCircle, "status.updateAvailable");
  if (status.activeProcesses === 0 && status.agentObservedWithoutLease) {
    return visual("attention", PhWarningCircle, "status.agentSeenButNoConnectionRecord");
  }
  if (status.activeProcesses === 0) return visual("neutral", PhCircleDashed, "status.noConnectionsToMonitorYet");
  return visual("success", PhCheckCircle, "status.currentVersion");
}

/** The sentence for the connections as a whole; the server's own is the one Agents read, in zh-TW. */
export function mcpRuntimeNote(status: SystemStatus["mcp"]): string {
  if (!status.monitoringAvailable) return t("systemStatus.cannotConfirmTheMcpBuildOnDisk");
  if (status.restartRequired) return t("systemStatus.theWorkIntelligenceMcpBuild");
  if (status.updateAvailable) return t("systemStatus.mcpUpdateCanWait");
  return t(status.activeProcesses > 0 ? "systemStatus.mcpBuildsAreCurrent" : "systemStatus.noMcpConnectionsYet");
}

const LEASE_CAUSE_NOTE_KEYS = {
  lease_unreported: "systemStatus.agentSeenLeaseUnreported",
  directory_unwritable: "systemStatus.agentSeenLeaseDirectoryUnwritable",
  scope_mismatch: "systemStatus.agentSeenLeaseScopeMismatch",
  agent_disconnected: "systemStatus.agentSeenLeaseAgentDisconnected",
} as const;

export function agentSeenLeaseNoteKey(
  status: SystemStatus["mcp"],
): (typeof LEASE_CAUSE_NOTE_KEYS)[keyof typeof LEASE_CAUSE_NOTE_KEYS] | "systemStatus.agentSeenWithoutLeaseNote" {
  const cause = status.leaseDiagnosis?.cause;
  return cause ? LEASE_CAUSE_NOTE_KEYS[cause] : "systemStatus.agentSeenWithoutLeaseNote";
}

export function userServiceStatusVisual(status: SystemStatus["userService"]): StatusVisual {
  if (status.state === "running" && status.enabled !== false) {
    return visual("success", PhCheckCircle, "status.running");
  }
  if (status.state === "not_installed") {
    return visual("neutral", PhCircleDashed, "status.notInstalled");
  }
  if (status.state === "unsupported") {
    return visual("neutral", PhMinusCircle, "status.notSupported");
  }
  if (status.state === "stopped" && status.enabled === false) {
    return visual("neutral", PhMinusCircle, "status.disabled");
  }
  return visual("attention", PhWarningCircle, "status.needsChecking");
}

type DesktopLoginItem = NonNullable<NonNullable<SystemStatus["desktop"]>["loginItem"]>;

/** An unsupported or unreadable login item state is never a mismatch. */
export function desktopLoginItemMismatch(item: DesktopLoginItem): boolean {
  if (!item.supported || item.system === "unknown") return false;
  return item.desired !== (item.system === "enabled");
}

export function reclaimVisual(suggested: boolean | undefined): StatusVisual {
  return suggested
    ? visual("attention", PhWarningCircle, "systemStatus.reclaimWorthIt")
    : visual("neutral", PhMinusCircle, "systemStatus.reclaimNotNeeded");
}

export function desktopLoginItemStatusVisual(item: DesktopLoginItem | undefined): StatusVisual {
  if (!item) return visual("attention", PhWarningCircle, "status.cannotConfirm");
  if (!item.supported) return visual("neutral", PhMinusCircle, "status.notSupported");
  if (item.system === "unknown") return visual("attention", PhWarningCircle, "status.cannotConfirm");
  if (desktopLoginItemMismatch(item)) return visual("attention", PhWarningCircle, "status.needsChecking");
  return item.system === "enabled"
    ? visual("success", PhCheckCircle, "systemStatus.appLoginItemOn")
    : visual("neutral", PhMinusCircle, "systemStatus.appLoginItemOff");
}

export function agentMcpRegistrationVisual(state: AgentMcpRegistrationState): StatusVisual {
  if (state === "registered") return visual("success", PhCheckCircle, "status.registered");
  if (state === "direct") return visual("attention", PhClock, "status.directRegistration");
  if (state === "other") return visual("attention", PhWarningCircle, "status.registeredOther");
  if (state === "unknown") return visual("attention", PhWarningCircle, "status.cannotConfirm");
  return visual("attention", PhCircleDashed, "status.notRegistered");
}

export const agentSkillCopyStatus: Record<AgentSkillCopyState, StatusVisual> = {
  current: visual("success", PhCheckCircle, "common.upToDate"),
  missing: visual("attention", PhCircleDashed, "status.notInstalled"),
  stale: visual("attention", PhClock, "status.updateNeeded"),
  unreadable: visual("attention", PhWarningCircle, "status.cannotConfirm"),
};

/** @internal test-only */
export const agentHookInstallStatus: Record<AgentHookInstallState, StatusVisual> = {
  installed: visual("success", PhCheckCircle, "status.installed"),
  stale: visual("attention", PhClock, "status.updateNeeded"),
  missing: visual("attention", PhCircleDashed, "status.notInstalled"),
  disabled: visual("neutral", PhMinusCircle, "status.disabled"),
  unknown: visual("attention", PhWarningCircle, "status.cannotConfirm"),
};

export interface AgentConnectionRow {
  kind: "registration" | "guide" | "compatibilityGuide" | "reminder" | "observation";
  /** The row as one sentence: what is there, or what is missing. */
  text: string;
  title: string;
  location: string;
  status: StatusVisual;
  ok: boolean;
  note?: string;
}

export interface AgentConnectionGroup {
  agent: "Codex" | "Claude Code";
  rows: AgentConnectionRow[];
}

/** The sentence for one installable part. */
function partText(part: string, state: AgentSkillCopyState | AgentHookInstallState): string {
  if (state === "current" || state === "installed") return t("status.agentPartInstalled", { part });
  if (state === "missing") return t("status.agentPartMissing", { part });
  if (state === "stale") return t("status.agentPartStale", { part });
  if (state === "disabled") return t("status.agentPartDisabled", { part });
  return t("status.agentPartUnknown", { part });
}

function registrationText(state: AgentMcpRegistrationState): string {
  if (state === "registered") return t("status.registered");
  if (state === "direct") return t("status.agentRegisteredDirectly");
  if (state === "other") return t("status.registeredOther");
  if (state === "unknown") return t("status.agentPartUnknown", { part: t("status.mcpRegistration") });
  return t("status.agentNotRegisteredYet");
}

function mcpRow(location: string, state: AgentMcpRegistrationState): AgentConnectionRow {
  return {
    kind: "registration",
    text: registrationText(state),
    title: t("status.mcpRegistration"),
    location,
    status: agentMcpRegistrationVisual(state),
    ok: state === "registered",
  };
}

function skillRow(
  kind: "guide" | "compatibilityGuide",
  location: string,
  state: AgentSkillCopyState,
): AgentConnectionRow {
  const title = kind === "guide" ? t("status.usageGuide") : t("status.compatibilitySkill");
  return {
    kind,
    text: partText(title, state),
    title,
    location,
    status: agentSkillCopyStatus[state],
    ok: state === "current",
    ...(kind === "guide" && state === "missing" ? { note: t("status.agentGuideMissingNote") } : {}),
  };
}

const hookInstalledBySource: Record<AgentRegistrationSource, StatusVisual> = {
  app: visual("success", PhCheckCircle, "status.installedByApp"),
  checkout: visual("success", PhCheckCircle, "status.installedByCheckout"),
};

function hookRow(
  location: string,
  state: AgentHookInstallState,
  source: AgentRegistrationSource | null | undefined,
): AgentConnectionRow {
  const owned = state === "installed" && source ? hookInstalledBySource[source] : undefined;
  const title = t("status.globalHook");
  return {
    kind: "reminder",
    text: state === "installed" ? t("status.agentReminderInstalled") : partText(title, state),
    title,
    location,
    status: owned ?? agentHookInstallStatus[state],
    ok: state === "installed" || state === "disabled",
    ...(owned && source === "checkout" ? { note: t("status.checkoutHookKeepsWorking") } : {}),
  };
}

function observationRow(state: AgentObservationState | undefined): AgentConnectionRow[] {
  if (state === undefined) return [];
  const status =
    state === "current"
      ? visual("success", PhCheckCircle, "status.agentObservedCurrent")
      : state === "stale"
        ? visual("attention", PhClock, "status.agentObservedStale")
        : visual("neutral", PhCircleDashed, "status.agentObservedNone");
  return [
    {
      kind: "observation",
      text: status.label,
      title: t("status.agentObservation"),
      location: t("status.agentObservationLocation"),
      status,
      ok: state !== "stale",
    },
  ];
}

export function agentConnectionGroups(agents: SystemAgentConnections): AgentConnectionGroup[] {
  return [
    {
      agent: "Codex",
      rows: [
        mcpRow("CODEX_HOME/config.toml", agents.codex.mcpRegistered),
        skillRow("guide", "~/.agents/skills/work-intelligence", agents.codex.canonicalSkill),
        skillRow("compatibilityGuide", t("status.codexHomeSkillsWorkIntelligence"), agents.codex.legacySkill),
        hookRow(t("status.codexHomeHooksJsonSave"), agents.codex.hook, agents.codex.hookSource),
        ...observationRow(agents.codex.observation),
      ],
    },
    {
      agent: "Claude Code",
      rows: [
        mcpRow("~/.claude.json", agents.claudeCode.mcpRegistered),
        skillRow("guide", "~/.claude/skills/work-intelligence", agents.claudeCode.skill),
        hookRow(t("status.claudeSettingsJsonSaveReminder"), agents.claudeCode.hook, agents.claudeCode.hookSource),
        ...observationRow(agents.claudeCode.observation),
      ],
    },
  ];
}

export type OnboardingStepState = "complete" | "pending" | "checking" | "unknown" | "other";

/** An entry that runs another command is `other`, not "cannot confirm", because the state is known. */
export function agentConnectionStepState(
  agents: SystemAgentConnections | null,
  loading: boolean,
  error: string,
): OnboardingStepState {
  const states = agents ? [agents.codex.mcpRegistered, agents.claudeCode.mcpRegistered] : [];
  if (states.some((state) => state === "registered" || state === "direct")) return "complete";
  if (states.length > 0 && states.every((state) => state === "missing")) return "pending";
  if (states.includes("other")) return "other";
  if (error) return "unknown";
  return loading ? "checking" : "unknown";
}

export function onboardingStepStatusVisual(state: OnboardingStepState): StatusVisual {
  if (state === "complete") return visual("success", PhCheckCircle, "common.completedStatus");
  if (state === "other") return visual("attention", PhWarningCircle, "status.registeredOther");
  if (state === "checking") return visual("accent", PhCircleNotch, "status.checking");
  if (state === "unknown") return visual("attention", PhWarningCircle, "status.cannotConfirm");
  return visual("attention", PhCircleDashed, "status.toDo");
}

export function mcpReconnectStatusVisual(status: SystemStatus["mcp"]): StatusVisual {
  if (status.restartRequired) return visual("attention", PhWarning, "status.reconnectNeeded");
  if (!status.monitoringAvailable) return visual("attention", PhWarningCircle, "status.cannotConfirm");
  if (status.updateAvailable) return visual("accent", PhWarningCircle, "status.updateAvailable");
  if (status.activeProcesses === 0) return visual("neutral", PhCircleDashed, "status.noConnectionsToConfirmYet");
  return visual("success", PhCheckCircle, "status.noReconnectNeeded");
}

export const databaseMaintenanceStatus: Record<DatabaseMaintenanceStatus, StatusVisual> = {
  running: visual("accent", PhCircleNotch, "status.running"),
  completed: visual("success", PhCheckCircle, "status.succeeded"),
  failed: visual("danger", PhXCircle, "common.failed"),
};

export const verificationStatus: Record<ReportVerificationStatus, StatusVisual> = {
  passed: visual("success", PhCheck, "common.passed"),
  failed: visual("danger", PhXCircleFill, "common.failed"),
  in_progress: visual("accent", PhClock, "common.inProgress"),
  not_run: visual("neutral", PhCircleDashed, "common.notRun"),
  not_supplied: visual("attention", PhQuestion, "common.notReported"),
};

export const partiallyVerifiedStatus: StatusVisual = visual("attention", PhCircleHalfFill, "common.partiallyVerified");

/** The same judgement for a record the server already sorted: its verification as the Sessions list filters by it. */
const shownVerificationStatus: Record<SessionVerificationFilter, StatusVisual> = {
  ...verificationStatus,
  partial: partiallyVerifiedStatus,
};

/** The visual of a verification status an answer holds; one that is not known reads as not reported. */
export function verificationVisual(status: string): StatusVisual {
  return ownEntry(shownVerificationStatus, status, verificationStatus.not_supplied);
}

/** The visual of a row that holds only the status of its Session; `unreadable` names what nobody can read of it. */
export function rowVerificationVisual(row: {
  verificationStatus: SessionVerificationFilter;
  partiallyVerified?: boolean;
  unreadable?: readonly string[];
}): StatusVisual {
  if (row.unreadable?.includes("verification")) return unreadableStatus;
  return verificationVisual(row.partiallyVerified ? "partial" : row.verificationStatus);
}

export const trackingStatus: Record<ProjectStatus, StatusVisual> = {
  tracked: visual("success", PhFolder, "status.tracked"),
  paused: visual("attention", PhFolder, "status.paused"),
  ignored: visual("neutral", PhFolderMinus, "status.ignored"),
  unregistered: visual("neutral", PhFolder, "status.unregistered"),
};

export const requestStatus: Record<RequestStatus, StatusVisual> = {
  pending: visual("attention", PhCircleDashed, "common.pending"),
  processing: visual("accent", PhCircleNotch, "status.processing"),
  completed: visual("done", PhCheck, "common.completedStatus"),
  failed: visual("danger", PhXCircle, "common.failed"),
  cancelled: visual("neutral", PhProhibit, "common.cancelled"),
};

const elsewhere: StatusVisual = visual("neutral", PhDesktop, "status.elsewhere");

export const candidateRequestVisual: Record<KnowledgeCandidateRequestStatus, StatusVisual> = {
  ...requestStatus,
  elsewhere,
};

export const metadataGapStatus: Record<MetadataGapKind, StatusVisual> = {
  changed_files: visual("attention", PhFileDashed, "status.fileMetadataMissing"),
  changed_files_unreadable: visual("attention", PhWarningCircle, "unreadable.files"),
  verification_missing: visual("attention", PhCircleDashed, "status.verificationNotReported"),
  verification_unreadable: visual("attention", PhWarningCircle, "unreadable.verification"),
  verification_not_run: visual("neutral", PhMinusCircle, "status.explicitlyNotRun"),
};

export const knowledgeStatusVisual: Record<KnowledgeStatus, StatusVisual> = {
  active: visual("success", undefined, "status.active"),
  archived: visual("neutral", undefined, "status.archived"),
};

export const knowledgeKindVisual: Record<KnowledgeKind, StatusVisual> = {
  decision: visual("accent", PhScales, "status.technicalDecision"),
  pattern: visual("done", PhShapes, "status.reusablePattern"),
  gotcha: visual("attention", PhWarning, "status.gotcha"),
  procedure: visual("success", PhListNumbers, "status.procedure"),
  skill: visual("neutral", PhGraduationCap, "status.skill"),
};

export const agentReviewPageStateVisual: Record<AgentReviewPageState, StatusVisual> = {
  updated: visual("success", PhCheckCircle, "status.agentReviewPageUpdated"),
  checked: visual("done", PhCheck, "status.agentReviewPageChecked"),
  pending: visual("attention", PhClock, "status.agentReviewPagePending"),
  unchanged: visual("neutral", PhMinusCircle, "status.agentReviewPageUnchanged"),
  unconfirmed: visual("neutral", PhCircleDashed, "status.agentReviewPageUnconfirmed"),
};

export const outstandingCleanupRequestVisual: Record<OutstandingCleanupRequestStatus, StatusVisual> = {
  pending: visual("attention", PhCircleDashed, "status.awaitingAgent"),
  awaiting_review: visual("done", PhWarningCircle, "status.awaitingReview"),
  completed: visual("done", PhCheck, "status.cleanupFinished"),
  cancelled: visual("neutral", PhProhibit, "common.cancelled"),
  elsewhere,
};

export const agentReviewRequestVisual: Record<AgentReviewRequestStatus, StatusVisual> = {
  pending: visual("attention", PhCircleDashed, "status.agentReviewPending"),
  processing: visual("accent", PhCircleNotch, "status.processing"),
  completed: visual("success", PhCheck, "status.agentReviewCompleted"),
  failed: visual("danger", PhXCircle, "common.failed"),
  cancelled: visual("neutral", PhProhibit, "common.cancelled"),
  elsewhere,
};

/** `overturned` is a decision that was rejected; `rejected` stays for a Knowledge candidate. */
export type AgentVerdictKind =
  "confirmed" | "rejected" | "overturned" | "promoted" | "accepted" | "confirm" | "archive" | "supersede";

export const agentVerdictVisual: Record<AgentVerdictKind, StatusVisual> = {
  confirmed: visual("success", PhCheck, "common.confirmed"),
  rejected: visual("neutral", PhProhibit, "common.rejected"),
  overturned: visual("neutral", PhProhibit, "status.decisionOverturned"),
  promoted: visual("success", PhBookOpen, "status.promotedToKnowledge"),
  accepted: visual("success", PhCheck, "status.accepted"),
  confirm: visual("success", PhCheck, "common.confirmed"),
  archive: visual("neutral", PhArchive, "status.archived"),
  supersede: visual("accent", PhSwap, "status.supersededByAgent"),
};

/** The mark of a decision an Agent has dealt with: a rejected one reads as overturned, as everywhere else. */
export function decisionVerdictKind(status: SessionDecisionRecord["reviewStatus"]): AgentVerdictKind {
  if (status === "pending") return "confirmed";
  return status === "rejected" ? "overturned" : status;
}

/** The mark of a listed record whose reminder is put away. */
export const putAwayVisual: Record<PutAwayRecord["state"], StatusVisual> = {
  snoozed: visual("neutral", PhBellZ, "status.snoozed"),
  hidden: visual("neutral", PhEyeSlash, "status.hidden"),
};

export const outstandingItemStatusVisual: Record<OutstandingItemStatus, StatusVisual> = {
  pending: visual("attention", PhCircleDashed, "outstanding.notDone"),
  completed: visual("success", PhCheckCircle, "common.completedStatus"),
  not_needed: visual("neutral", PhMinusCircle, "common.noLongerNeeded"),
};

export const nextStepStatusVisual: Record<NextStepStatus["status"], StatusVisual> = {
  ...outstandingItemStatusVisual,
  unknown: visual("neutral", PhQuestion, "session.nextStepStatusUnknown"),
};

export const decisionFollowUpVisual: Record<DecisionFollowUpState, StatusVisual> = {
  open: visual("attention", PhCircleDashed, "followUp.open"),
  unknown: visual("neutral", PhQuestion, "followUp.unknown"),
  done: visual("success", PhCheckCircle, "followUp.done"),
  not_needed: visual("neutral", PhMinusCircle, "followUp.notNeeded"),
  rule: visual("neutral", PhCompass, "followUp.rule"),
};

/** Done by the word of its own work alone: told apart by its icon and its words, not only by a colour. */
export const decisionSaidDoneVisual: StatusVisual = visual("neutral", PhChatCircleText, "followUp.saidDone");

/** A decision whose maker nobody recorded has no state. */
export const decisionUnmarkedVisual: StatusVisual = visual("neutral", PhQuestion, "session.sourceNotMarked");

const reportWorkStateVisual: Record<Exclude<ReportWorkState, "done">, StatusVisual> = {
  in_progress: verificationStatus.in_progress,
  failed: verificationStatus.failed,
  failure_left: visual("attention", PhWarning, "status.earlierFailure"),
  open: outstandingItemStatusVisual.pending,
  unknown: visual("neutral", PhQuestion, "status.cannotConfirm"),
};

/** Finished work is marked by what its records verified, so one nobody checked does not read as passed. */
export function reportWorkVisual({ state, verification }: Pick<ReportWork, "state" | "verification">): StatusVisual {
  return state === "done" ? verificationVisual(verification ?? "not_supplied") : reportWorkStateVisual[state];
}

export const outstandingCleanupVerdictVisual: Record<"completed" | "not_needed" | "acknowledged", StatusVisual> = {
  completed: outstandingItemStatusVisual.completed,
  not_needed: outstandingItemStatusVisual.not_needed,
  acknowledged: visual("neutral", PhInfo, "status.acknowledgedLimitation"),
};

export const knowledgePageStatusVisual: Record<KnowledgePageStatus | "missing", StatusVisual> = {
  missing: visual("neutral", PhCircleDashed, "common.notCreatedYet"),
  empty: visual("accent", PhCircleNotch, "common.waitingForTheAgentTo"),
  fresh: visual("success", PhCheckCircle, "common.upToDate"),
  has_new_data: visual("accent", PhClock, "common.newDataAvailable"),
};

export const knowledgePageReviewReasonLabels: Record<KnowledgePageReviewReason, string> = translatedRecord({
  source_updated_after_save: "status.theSourceSessionChangedAfter",
  source_voided_after_save: "status.theSourceSessionWasVoided",
  source_restored_after_save: "status.theSourceSessionWasRestored",
  source_missing: "status.theSourceSessionNoLonger",
  source_state_unknown: "status.cannotConfirmTheSourceStatus",
});

export const knowledgeConventionVisual = visual("accent", PhPushPinSimple, "knowledge.convention");

export const knowledgeTrustVisual = {
  possiblyStale: visual("attention", PhClock, "status.possiblyStale"),
  needsReview: visual("danger", PhWarningCircle, "status.needsReview"),
} satisfies Record<string, StatusVisual>;

export const executionStatusVisual: StatusVisual = visual("neutral", undefined, "common.completedStatus");

export function hasVerificationGaps(session: { verification?: { status: string; gaps?: readonly string[] } }): boolean {
  return session.verification?.status === "passed" && (session.verification.gaps?.length ?? 0) > 0;
}

/** Partial verification is a display judgement on passed plus gaps; it is never stored as a status. */
export function sessionVerificationVisual(session: {
  verification?: { status: ReportVerificationStatus; gaps?: readonly string[] };
  unreadable?: readonly string[];
}): StatusVisual {
  if (session.unreadable?.includes("verification")) return unreadableStatus;
  return hasVerificationGaps(session) ? partiallyVerifiedStatus : verificationStatus[verificationOf(session)];
}

/**
 * Missing verification is historical `not_supplied`, never `not_run`.
 * @internal test-only
 */
export function verificationOf(session: {
  verification?: { status: ReportVerificationStatus };
}): ReportVerificationStatus {
  const status = session.verification?.status ?? "not_supplied";
  return Object.hasOwn(verificationStatus, status) ? status : "not_supplied";
}

export function metadataGapsOf(item: {
  gaps: readonly ("changed_files" | "verification")[];
  verificationStatus: ReportVerificationStatus;
  unreadable?: readonly string[];
}): MetadataGapKind[] {
  return item.gaps.map((gap) => {
    if (gap === "changed_files") {
      return item.unreadable?.includes("changedFiles") ? "changed_files_unreadable" : "changed_files";
    }
    if (item.unreadable?.includes("verification")) return "verification_unreadable";
    return item.verificationStatus === "not_run" ? "verification_not_run" : "verification_missing";
  });
}
