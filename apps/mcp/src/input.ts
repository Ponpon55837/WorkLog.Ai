import { z } from "zod";
import {
  namedUnrecognizedKeys,
  objectFieldSchema,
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

/** Operations that change one finalized Session: a key sent to one is often meant for another. */
const SESSION_UPDATE_PREFIX = "work_update_session_";

/** What the key hints read of an operation: its name and the keys it declares. */
export interface OperationShape {
  name: string;
  title: string;
  inputShape: z.ZodObject["shape"];
}

/** Keys that agents tend to send in place of the one an operation uses; the first accepted candidate is named. */
const CONFUSED_KEY_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  projectId: ["projectRoot"],
  sessionId: ["linkedSessionIds", "projectRoot"],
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
  task: ["q"],
  path: ["paths"],
  mode: ["changedFilesMode"],
};

/** A candidate that, where it is accepted, is the only one named: the others it shares a key with do not take its value. */
const SOLE_CANDIDATE = "linkedSessionIds";

/** How to fill a key named in a hint, when its value comes from an earlier answer. */
const CANDIDATE_SOURCE: Readonly<Record<string, string>> = {
  cursor: "the previous page's `completeness.nextCursor`; read again until there is none",
  linkedSessionIds: "to read one Session use work_get_session",
};

/**
 * Where a key this operation does not declare does go, looked up in the schemas: inside its own object fields, and for a
 * Session update also the one other update that declares it. A key several others declare steers the call (a retry key,
 * a mode), so it points nowhere. With both, each is told apart by the field's description, else the operation's title.
 */
export function placeOfKey(key: string, own: OperationShape, operations: Iterable<OperationShape>): string | undefined {
  const fields = Object.entries(own.inputShape).flatMap(([name, field]) => {
    const inner = objectFieldSchema(field as z.ZodType, key);
    return inner ? [{ path: `\`${name}.${key}\``, about: inner.description ?? own.title }] : [];
  });
  const takers = own.name.startsWith(SESSION_UPDATE_PREFIX)
    ? [...operations].filter(
        ({ name, inputShape }) =>
          name !== own.name && name.startsWith(SESSION_UPDATE_PREFIX) && Object.hasOwn(inputShape, key),
      )
    : [];
  const other = takers.length === 1 ? takers[0] : undefined;
  const lead = `\`${key}\` is not a key here: `;
  if (fields.length === 0) return other && `${lead}${other.name} takes it.`;
  if (!other) return `${lead}use ${fields.map(({ path }) => path).join(" or ")}.`;
  const inside = fields.map(({ path, about }) => `${path} (${about})`).join(" or ");
  return `${lead}use ${inside} here, or call ${other.name} (${other.title}).`;
}

function confusedKeyHints(
  keys: readonly string[],
  accepted: readonly string[],
  placeOf: (key: string) => string | undefined,
): string[] {
  return keys.flatMap((key) => {
    const place = placeOf(key);
    if (place !== undefined) return [place];
    const intended = (Object.hasOwn(CONFUSED_KEY_CANDIDATES, key) ? CONFUSED_KEY_CANDIDATES[key] : undefined)?.filter(
      (candidate) => accepted.includes(candidate),
    );
    const named = intended?.includes(SOLE_CANDIDATE) ? [SOLE_CANDIDATE] : intended;
    return named?.length
      ? [
          `\`${key}\` is not a key here: use ${named
            .map((name) => `\`${name}\`${Object.hasOwn(CANDIDATE_SOURCE, name) ? ` (${CANDIDATE_SOURCE[name]})` : ""}`)
            .join(" or ")}.`,
        ]
      : [];
  });
}

function inputError(message: string): z.ZodError {
  return new z.ZodError([{ code: CUSTOM_ISSUE_CODE, path: [], message }]);
}

export function parseMcpInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
  describe: (finding: UnrecognizedKeys) => string = describeUnknownArguments,
) {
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

  return safeParseStrict(schema, input, describe);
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
  describe?: (finding: UnrecognizedKeys) => string,
):
  | { success: true; data: z.infer<T>; pending?: { key: ProjectKey; given: Partial<Record<ProjectKey, string>> } }
  | { success: false; error: z.ZodError } {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return parseMcpInput(schema, input, describe);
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
  const parsed = parseMcpInput(schema, args, describe);
  return parsed.success && pending ? { ...parsed, pending } : parsed;
}

/**
 * The MCP wording of one unknown-key finding. Names and path come from the schema package's one bounded naming
 * function; the hints look at every key and the accepted keys come from the schema. A hint comes from `placeOf`, which
 * speaks for the top level only, else from the table of confused keys.
 */
export function describeUnknownArguments(
  { path, keys, accepted = [] }: UnrecognizedKeys,
  placeOf: (key: string) => string | undefined = () => undefined,
): string {
  // A search word sent to a read that takes a task: the hint says which key, so the key list is left out.
  const taskForQuery = accepted.includes("task") && keys.every((key) => key === "q" || key === "query");
  return [
    "Unknown argument(s)" + namedUnrecognizedKeys(path, keys) + ". Unknown keys are rejected, not ignored.",
    ...confusedKeyHints(keys, accepted, path.length === 0 ? placeOf : () => undefined),
    ...(accepted.length && !taskForQuery ? ["Accepted keys: " + accepted.join(", ") + "."] : []),
  ].join(" ");
}
