export { filesLeftByTransaction } from "./files-left.js";
export { findCheckoutRegistrations, type CheckoutRegistration } from "./adopt.js";
export {
  applyAgentSetupPlan,
  applyAgentSetupTransaction,
  recoverAgentSetupJournal,
  undoAgentSetupOperation,
  type AgentSetupApplyOptions,
  type AgentSetupApplyResult,
  type AgentSetupCompensationStatus,
  type AgentSetupErrorCode,
  type AgentSetupItemResult,
  type AgentSetupItemStatus,
  type AgentSetupRecoveryLocation,
  type AgentSetupRecoveryResult,
  type AgentSetupTransactionOptions,
  type AgentSetupTransactionResult,
  type AgentSetupUndoOptions,
  type AgentSetupUndoResult,
  type AgentSetupVerifyStatus,
} from "./apply.js";
export { commandForAgentHook, commandForLauncherHook, mcpRegistrationKind } from "./commands.js";
export {
  CLAUDE_PRE_TOOL_USE_MATCHER,
  CODEX_POST_TOOL_USE_MATCHER,
  CODEX_PRE_TOOL_USE_MATCHER,
  COMPACT_SESSION_START_MATCHER,
  LEGACY_CODEX_POST_TOOL_USE_MATCHER,
} from "./constants.js";
export {
  describeAgentSetupMutations,
  type AgentSetupDiffHunk,
  type AgentSetupDiffLine,
  type AgentSetupDiffLineType,
  type AgentSetupMutationDescription,
} from "./diff.js";
export {
  classifyHookCommand,
  classifyMcpRegistration,
  inspectHookInstallation,
  unknownHookInstallation,
  type HookAgent,
  type HookCommandClassification,
  type HookCommandKind,
  type HookCommandOptions,
  type HookEventInspection,
  type HookInspectionContext,
  type HookInstallation,
  type HookInstallSource,
  type HookInstallState,
  type HookStaleReason,
  type McpRegistrationClassification,
  type McpRegistrationContext,
  type McpRegistrationKind,
} from "./hook-command.js";
export {
  inspectAgentHooks,
  inspectAgentRegistrations,
  inspectMovedAgents,
  projectCodexHooksRunFinalize,
  type AgentHookInspectOptions,
  type AgentId,
  type AgentInspectOptions,
  type AgentRegistration,
  type AgentRegistrationDuplicate,
  type AgentRegistrationInspection,
  type RegistrationKind,
  type RegistrationSource,
} from "./inspect.js";
export {
  agentSetupJournalPath,
  readAgentSetupJournal,
  type AgentSetupJournal,
  type AgentSetupJournalItem,
  type AgentSetupJournalRead,
} from "./journal.js";
export {
  createAgentSetupPlan,
  inspectAgentSkillCopies,
  inspectCodexHooksFeature,
  isPlanCurrent,
  keptUnits,
} from "./plan.js";
export { agentSkillFindingText } from "./setup-text.js";
export {
  claudePluginEnabled,
  codexPluginEnabled,
  codexPluginHooksPresent,
  readClaudePluginEnabled,
  readCodexPluginEnabled,
  readCodexPluginHooksPresent,
} from "./plugins.js";
export type {
  AgentSetupAdoptedRegistration,
  AgentSetupAdoptOptions,
  AgentSetupComponentId,
  AgentSetupFileMutation,
  AgentSetupFinding,
  AgentSetupPlan,
  AgentSetupPlanOptions,
  AgentSetupTarget,
  AgentSetupUnit,
  AgentSetupUnitId,
  CodexHooksFeature,
} from "./types.js";
export { claudeLocation, targetPath } from "./paths.js";
