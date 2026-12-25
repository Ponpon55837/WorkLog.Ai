import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyAgentSetupPlan,
  createAgentSetupPlan,
  isPlanCurrent,
  keptUnits,
  type AgentSetupPlan,
  type AgentSetupPlanOptions,
  type AgentSetupUnit,
} from "@work-intelligence/agent-setup";
import { processLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { AGENT_SETUP_CLI_TEXT } from "./agent-setup-text.js";

/** @internal test-only */
export interface AgentSetupCliDependencies extends AgentSetupPlanOptions {
  print: (message: string) => void;
  confirm?: (question: string) => Promise<boolean>;
}

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function printKept(kept: readonly AgentSetupUnit[], options: AgentSetupCliDependencies): void {
  const { language } = options;
  for (const { label, conflicts } of kept) {
    for (const reason of conflicts) options.print(AGENT_SETUP_CLI_TEXT.keptLine[language]({ label, reason }));
  }
}

function printPlan(plan: AgentSetupPlan, options: AgentSetupCliDependencies): void {
  const { language } = options;
  options.print(AGENT_SETUP_CLI_TEXT.previewHeading[language]({ mode: plan.mode }));
  for (const action of plan.actions) options.print(`- ${action}`);
  for (const conflict of plan.conflicts) options.print(AGENT_SETUP_CLI_TEXT.conflictLine[language]({ conflict }));
  if (plan.conflicts.length) options.print(AGENT_SETUP_CLI_TEXT.conflictsFound[language]({}));
  const kept = keptUnits(plan);
  printKept(kept, options);
  if (kept.length) options.print(AGENT_SETUP_CLI_TEXT.keptNotice[language]({ kept: kept.length }));
}

/** What a run left behind: how many units it wrote, and which it left alone and why. */
function printOutcome(plan: AgentSetupPlan, options: AgentSetupCliDependencies): void {
  const { language } = options;
  const kept = keptUnits(plan);
  const written = plan.units.filter((unit) => unit.changed).length;
  options.print(AGENT_SETUP_CLI_TEXT.completed[language]({ mode: plan.mode, written, kept: kept.length }));
  printKept(kept, options);
}

function printProjectInstructionSnippet(options: AgentSetupCliDependencies): void {
  const { language } = options;
  const snippet = ["## Work Intelligence", "", AGENT_SETUP_CLI_TEXT.snippetRules[language]({})].join("\n");
  options.print(`\n${AGENT_SETUP_CLI_TEXT.snippetHeading[language]({})}\n\`\`\`markdown\n${snippet}\n\`\`\``);
}

/**
 * Ends with 1 on failure, a conflict of the whole run or a stale preview; else 2 when units are left alone, else 0.
 * Declining and a terminal that cannot be asked are not failures.
 */
export async function runAgentSetupCli(args: string[], dependencies: AgentSetupCliDependencies): Promise<number> {
  const { language } = dependencies;
  let mode: "install" | "uninstall" = "install";
  for (const argument of args) {
    if (argument === "--uninstall") mode = "uninstall";
    else return (dependencies.print(AGENT_SETUP_CLI_TEXT.unsupportedArgument[language]({ argument })), 1);
  }
  let exitCode: number;
  try {
    const plan = createAgentSetupPlan(dependencies, mode);
    printPlan(plan, dependencies);
    const kept = keptUnits(plan).length;
    const doneCode = kept ? 2 : 0;
    if (plan.conflicts.length) {
      // Nothing is written.
      exitCode = 1;
    } else if (!plan.mutations.length) {
      if (kept) printOutcome(plan, dependencies);
      exitCode = doneCode;
    } else if (
      !dependencies.confirm ||
      !(await dependencies.confirm(AGENT_SETUP_CLI_TEXT.confirmQuestion[language]({})))
    ) {
      dependencies.print(AGENT_SETUP_CLI_TEXT.cancelled[language]({}));
      exitCode = doneCode;
    } else if (!isPlanCurrent(plan, dependencies)) {
      dependencies.print(AGENT_SETUP_CLI_TEXT.changedSincePreview[language]({}));
      exitCode = 1;
    } else {
      const result = applyAgentSetupPlan(plan);
      if (!result.applied) {
        for (const conflict of result.conflicts) {
          dependencies.print(AGENT_SETUP_CLI_TEXT.conflictLine[language]({ conflict }));
        }
        if (result.error) dependencies.print(AGENT_SETUP_CLI_TEXT.errorLine[language]({ message: result.error }));
        exitCode = 1;
      } else {
        printOutcome(plan, dependencies);
        for (const action of result.actions) dependencies.print(`- ${action}`);
        exitCode = doneCode;
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    dependencies.print(AGENT_SETUP_CLI_TEXT.errorLine[language]({ message }));
    exitCode = 1;
  }
  printProjectInstructionSnippet(dependencies);
  return exitCode;
}

export function defaultAgentSetupDependencies(
  print: (message: string) => void,
  confirm?: (question: string) => Promise<boolean>,
): AgentSetupCliDependencies {
  const homeDirectory = homedir();
  const codexHomeDirectory = process.env.CODEX_HOME?.trim();
  const claudeConfigDirectory = process.env.CLAUDE_CONFIG_DIR?.trim();
  return {
    homeDirectory,
    repositoryRoot: REPOSITORY_ROOT,
    language: processLanguage(),
    ...(codexHomeDirectory ? { codexHomeDirectory } : {}),
    ...(claudeConfigDirectory ? { claudeConfigDirectory } : {}),
    print,
    ...(confirm ? { confirm } : {}),
  };
}
