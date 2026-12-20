import { z } from "zod";
import { boundedMessage, boundedText } from "@work-intelligence/core";
import { isOwnUnrecognizedKeysIssue, NAMED_KEY_LIMIT, unrecognizedKeysMessage } from "./unrecognized-keys.js";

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
 * Zod's own `unrecognized_keys` message echoes every key whole, and which schemas raise it is Zod's choice, not a list
 * this package can keep in step. So every such finding is worded again by the one function that bounds them, except the
 * ones `safeParseStrict` built, which are known by their identity and keep their wording (an MCP hint, the accepted
 * keys). An issue that lost its identity on the way is worded again too: the failure is toward the bounded wording.
 */
function boundedWording(issue: z.core.$ZodIssue): z.core.$ZodIssue {
  return issue.code === UNRECOGNIZED_KEYS_ISSUE_CODE && !isOwnUnrecognizedKeysIssue(issue)
    ? { ...issue, message: unrecognizedKeysMessage(issue.path, issue.keys) }
    : issue;
}

/**
 * Which NAMED_KEY_LIMIT issues to list, as positions in `issues`: first those that are the first of their field, then
 * those that are the first of their kind (`code`) within their field, then the rest, each tier by position. A field
 * with many failures so does not hide another field's, nor its own other kinds of failure. The list is in position
 * order, so the output is deterministic. One pass: O(N) time, O(NAMED_KEY_LIMIT) per tier plus one entry per field.
 * `unlisted` names the fields (never the form level) none of whose issues is listed, in the order they were met.
 */
function selectIssues(issues: readonly z.core.$ZodIssue[]): { kept: number[]; unlisted: string[] } {
  const kindsOfField = new Map<string, Set<string>>();
  const tiers: number[][] = [[], [], []];
  issues.forEach((issue, position) => {
    const field = issue.path.length > 0 ? String(issue.path[0]) : "";
    const kinds = kindsOfField.get(field);
    const tier = kinds === undefined ? 0 : kinds.has(issue.code) ? 2 : 1;
    if (kinds === undefined) kindsOfField.set(field, new Set([issue.code]));
    else kinds.add(issue.code);
    if (tiers[tier]!.length < NAMED_KEY_LIMIT) tiers[tier]!.push(position);
  });
  const kept = tiers
    .flat()
    .slice(0, NAMED_KEY_LIMIT)
    .sort((a, b) => a - b);
  const listed = new Set(kept.map((position) => String(issues[position]!.path[0] ?? "")));
  return { kept, unlisted: [...kindsOfField.keys()].filter((field) => field !== "" && !listed.has(field)) };
}

/**
 * Field errors keep the nested path (`scope: …` under `workSummary`), so a caller can fix the exact key.
 *
 * The one exit every invalid input passes through, so its size is bounded here and does not depend on the input: at
 * most NAMED_KEY_LIMIT issues are listed, every path segment is a bounded name, an `unrecognized_keys` message is a
 * bounded one, no message is longer than `boundedMessage` allows, and the rest are a count in `formErrors` that also names the fields none of whose issues is listed (at
 * most NAMED_KEY_LIMIT, each a bounded name). That holds whatever Zod does with a failing array and whatever a schema's
 * shape allows.
 */
export function flattenInputError(error: z.ZodError): {
  formErrors: string[];
  fieldErrors: Record<string, string[] | undefined>;
} {
  const issues = error.issues.flatMap(expandUnionIssue);
  const { kept, unlisted } = selectIssues(issues);
  const flat = new z.ZodError(kept.map((position) => boundedPath(boundedWording(issues[position]!)))).flatten((issue) =>
    boundedMessage(
      issue.path.length > 1 && issue.code !== UNRECOGNIZED_KEYS_ISSUE_CODE
        ? issue.path.slice(1).join(".") + ": " + issue.message
        : issue.message,
    ),
  );
  if (issues.length > kept.length) {
    const named = unlisted.slice(0, NAMED_KEY_LIMIT).map(boundedText).join(", ");
    const more = unlisted.length > NAMED_KEY_LIMIT ? ` and ${unlisted.length - NAMED_KEY_LIMIT} more field(s)` : "";
    flat.formErrors.push(
      `${issues.length - kept.length} more issue(s) are not listed.${unlisted.length > 0 ? ` No issue is listed for: ${named}${more}.` : ""}`,
    );
  }
  return flat;
}
