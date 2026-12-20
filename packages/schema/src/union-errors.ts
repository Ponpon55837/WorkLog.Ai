import { z } from "zod";
import { boundedText, NAMED_KEY_LIMIT } from "./unrecognized-keys.js";

const INVALID_UNION_ISSUE_CODE = "invalid_union";
const UNRECOGNIZED_KEYS_ISSUE_CODE = "unrecognized_keys";

function branchDepth(branch: readonly z.core.$ZodIssue[]): number {
  return branch.reduce((deepest, issue) => Math.max(deepest, issue.path.length), 0);
}

function expandUnionIssue(issue: z.core.$ZodIssue): z.core.$ZodIssue[] {
  if (issue.code !== INVALID_UNION_ISSUE_CODE || issue.errors.length === 0) {
    return [issue];
  }
  const branch = issue.errors.reduce((best, candidate) => {
    const depth = branchDepth(candidate) - branchDepth(best);
    return depth > 0 || (depth === 0 && candidate.length < best.length) ? candidate : best;
  });
  return branch.flatMap((nested) => expandUnionIssue({ ...nested, path: [...issue.path, ...nested.path] }));
}

function boundedPath(issue: z.core.$ZodIssue): z.core.$ZodIssue {
  return {
    ...issue,
    path: issue.path.map((segment) => (typeof segment === "string" ? boundedText(segment) : segment)),
  };
}

/**
 * Field errors keep the nested path (`scope: …` under `workSummary`), so a caller can fix the exact key.
 *
 * The one exit every invalid input passes through, so its size is bounded here and does not depend on the input: at
 * most NAMED_KEY_LIMIT issues are listed, every path segment is a bounded name, and the rest are a count in
 * `formErrors`. That holds whatever Zod does with a failing array and whatever a schema's shape allows.
 */
export function flattenInputError(error: z.ZodError): {
  formErrors: string[];
  fieldErrors: Record<string, string[] | undefined>;
} {
  const issues = error.issues.flatMap(expandUnionIssue);
  const flat = new z.ZodError(issues.slice(0, NAMED_KEY_LIMIT).map(boundedPath)).flatten((issue) =>
    issue.path.length > 1 && issue.code !== UNRECOGNIZED_KEYS_ISSUE_CODE
      ? issue.path.slice(1).join(".") + ": " + issue.message
      : issue.message,
  );
  if (issues.length > NAMED_KEY_LIMIT) {
    flat.formErrors.push(`${issues.length - NAMED_KEY_LIMIT} more issue(s) are not listed.`);
  }
  return flat;
}
