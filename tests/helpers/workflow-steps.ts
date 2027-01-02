/** The steps of a workflow job as GitHub decides them: which run, given the one that is red. Read from the parsed file. */

export interface WorkflowStep {
  id?: string;
  name?: string;
  if?: string | boolean;
  run?: string;
  uses?: string;
  "continue-on-error"?: boolean;
}

type Values = Record<string, unknown>;

interface ConditionContext {
  failed: boolean;
  matrix?: Values;
  github?: Values;
  runner?: Values;
  steps?: Record<string, { outcome: string; outputs?: Values }>;
}

/** An expression of the forms the steps use: contexts, literals, comparisons, && and ||, and the status functions. */
export function conditionHolds(condition: string, context: ConditionContext): boolean {
  const javascript = condition
    .replace(/^\s*\$\{\{|\}\}\s*$/g, "")
    .replaceAll("==", "===")
    .replaceAll("!=", "!==");
  const names = {
    matrix: context.matrix ?? {},
    github: context.github ?? {},
    runner: context.runner ?? {},
    steps: context.steps ?? {},
    success: () => !context.failed,
    failure: () => context.failed,
    cancelled: () => false,
    always: () => true,
    hashFiles: () => "",
  };
  const passes = Boolean(new Function(...Object.keys(names), `return (${javascript});`)(...Object.values(names)));
  // A condition without a status function also needs every earlier step to have passed.
  return /\b(success|failure|cancelled|always)\(\)/.test(condition) ? passes : passes && !context.failed;
}

/** The steps that run, in order, when `red` fails and every other one that runs passes. */
export function stepsThatRun(
  steps: readonly WorkflowStep[],
  context: Omit<ConditionContext, "failed" | "steps">,
  red?: WorkflowStep,
): WorkflowStep[] {
  const ran: WorkflowStep[] = [];
  const outcomes: NonNullable<ConditionContext["steps"]> = {};
  for (const step of steps) {
    const failed = red !== undefined && ran.includes(red);
    const runs = conditionHolds(String(step.if ?? "true"), { ...context, failed, steps: outcomes });
    if (runs) ran.push(step);
    // `relevant` is the one output a condition reads (desktop-runtime-spike.yml).
    if (step.id)
      outcomes[step.id] = {
        outcome: runs ? (step === red ? "failure" : "success") : "skipped",
        outputs: { relevant: "true" },
      };
  }
  return ran;
}
