import { z } from "zod";
import {
  namedUnrecognizedKeys,
  projectScopeValueSchemas,
  safeParseStrict,
  type UnrecognizedKeys,
} from "@work-intelligence/schema";

/** @internal test-only */
export const MAX_INPUT_PAYLOAD_BYTES = 1_500_000;

const CUSTOM_ISSUE_CODE = "custom";

/**
 * The pairs of keys that mean one thing to a read. An operation declares one of a pair (or both project keys); the other
 * is its alias, which is not advertised.
 */
const PARAMETER_ALIASES = [
  ["projectRoot", "projectId"],
  ["q", "query"],
] as const;

/** Stands in for a converted project value while the other arguments are validated. */
const PENDING_PROJECT = "-";

type ProjectKey = keyof typeof projectScopeValueSchemas;

/** Keys that agents tend to send in place of the one an operation uses; the first accepted candidate is named. */
const CONFUSED_KEY_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  projectId: ["projectRoot"],
  sessionId: ["projectRoot"],
  q: ["task"],
  query: ["task"],
  id: ["itemId", "requestId", "knowledgeId", "sessionId", "evidenceId", "pageId"],
  kind: ["itemKind", "status"],
  verdict: ["status"],
  page: ["cursor"],
  itemPage: ["cursor"],
  pageSize: ["limit"],
  sessionPage: ["cursor"],
  evidencePage: ["cursor"],
  maxSessions: ["limit"],
};

/** How to fill a key named in a hint, when its value comes from an earlier answer. */
const CANDIDATE_SOURCE: Readonly<Record<string, string>> = {
  cursor: "the previous page's `completeness.nextCursor`; read again until `completeness.state` is complete",
};

function confusedKeyHints(keys: readonly string[], accepted: readonly string[]): string[] {
  return keys.flatMap((key) => {
    const intended = (Object.hasOwn(CONFUSED_KEY_CANDIDATES, key) ? CONFUSED_KEY_CANDIDATES[key] : undefined)?.filter(
      (candidate) => accepted.includes(candidate),
    );
    return intended?.length
      ? [
          `\`${key}\` is not a key here: use ${intended
            .map((name) => `\`${name}\`${Object.hasOwn(CANDIDATE_SOURCE, name) ? ` (${CANDIDATE_SOURCE[name]})` : ""}`)
            .join(" or ")}.`,
        ]
      : [];
  });
}

function inputError(message: string): z.ZodError {
  return new z.ZodError([{ code: CUSTOM_ISSUE_CODE, path: [], message }]);
}

export function parseMcpInput<T extends z.ZodType>(schema: T, input: unknown) {
  let serialized: string;
  try {
    serialized = JSON.stringify(input) ?? "";
  } catch {
    return { success: false as const, error: inputError("MCP request payload must be JSON serializable.") };
  }

  if (Buffer.byteLength(serialized, "utf8") > MAX_INPUT_PAYLOAD_BYTES) {
    return {
      success: false as const,
      error: inputError("MCP request payload must not exceed " + MAX_INPUT_PAYLOAD_BYTES + " bytes."),
    };
  }

  return safeParseStrict(schema, input, describeUnknownArguments);
}

function aliasError(path: string, message: string): z.ZodError {
  return new z.ZodError([{ code: CUSTOM_ISSUE_CODE, path: [path], message }]);
}

/**
 * Parses a read's arguments with the aliases of `shape`'s keys taken: both keys of a pair are refused, a `q`/`query`
 * alias is renamed, and a project given by the other key comes back as `pending` for the caller to resolve into
 * `data[pending.key]`, because only the registry turns one into the other. It runs before the unknown-key check.
 */
export function parseReadInput<T extends z.ZodType>(
  schema: T,
  shape: z.ZodObject["shape"],
  input: unknown,
):
  | { success: true; data: z.infer<T>; pending?: { key: ProjectKey; given: Partial<Record<ProjectKey, string>> } }
  | { success: false; error: z.ZodError } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return parseMcpInput(schema, input);
  const args: Record<string, unknown> = { ...input };
  let pending: { key: ProjectKey; given: Partial<Record<ProjectKey, string>> } | undefined;
  for (const pair of PARAMETER_ALIASES) {
    if (!pair.some((key) => Object.hasOwn(shape, key))) continue;
    if (pair.every((key) => args[key] !== undefined)) {
      return { success: false, error: inputError(`Provide ${pair[0]} or ${pair[1]}, not both.`) };
    }
    const alias = pair.find((key) => args[key] !== undefined && !Object.hasOwn(shape, key));
    if (alias === undefined) continue;
    const key = pair[alias === pair[0] ? 1 : 0];
    if (alias === "q" || alias === "query") {
      args[key] = args[alias];
    } else {
      const value = projectScopeValueSchemas[alias].safeParse(args[alias]);
      if (!value.success) return { success: false, error: aliasError(alias, value.error.issues[0]!.message) };
      pending = { key: key as ProjectKey, given: { [alias]: value.data } };
      args[key] = PENDING_PROJECT;
    }
    delete args[alias];
  }
  const parsed = parseMcpInput(schema, args);
  return parsed.success && pending ? { ...parsed, pending } : parsed;
}

/**
 * The MCP wording of one unknown-key finding. Names and path come from the schema package's one bounded naming
 * function; the hints look at every key (a table decides their text) and the accepted keys come from the schema.
 */
export function describeUnknownArguments({ path, keys, accepted = [] }: UnrecognizedKeys): string {
  // A search word sent to a read that takes a task: the hint says which key, so the key list is left out.
  const taskForQuery = accepted.includes("task") && keys.every((key) => key === "q" || key === "query");
  return [
    "Unknown argument(s)" + namedUnrecognizedKeys(path, keys) + ". Unknown keys are rejected, not ignored.",
    ...confusedKeyHints(keys, accepted),
    ...(accepted.length && !taskForQuery ? ["Accepted keys: " + accepted.join(", ") + "."] : []),
  ].join(" ");
}
