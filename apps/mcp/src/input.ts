import { z } from "zod";
import { findUnrecognizedKeys } from "@work-intelligence/schema";

/** @internal test-only */
export const MAX_INPUT_PAYLOAD_BYTES = 1_500_000;

const CUSTOM_ISSUE_CODE = "custom";
const UNRECOGNIZED_KEYS_ISSUE_CODE = "unrecognized_keys";

/** Keys that agents tend to send in place of the one an operation uses; the first accepted candidate is named. */
const CONFUSED_KEY_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  projectId: ["projectRoot"],
  sessionId: ["projectRoot"],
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

  const unrecognized = findUnrecognizedKeys(schema, input);
  if (unrecognized.length > 0) {
    return {
      success: false as const,
      error: new z.ZodError(
        unrecognized.map(({ path, keys, accepted = [] }) => ({
          code: UNRECOGNIZED_KEYS_ISSUE_CODE,
          keys,
          path,
          message: [
            "Unknown argument(s)" +
              (path.length ? " in " + path.join(".") : "") +
              ": " +
              keys.join(", ") +
              ". Unknown keys are rejected, not ignored.",
            ...confusedKeyHints(keys, accepted),
            ...(accepted.length ? ["Accepted keys: " + accepted.join(", ") + "."] : []),
          ].join(" "),
        })),
      ),
    };
  }

  return schema.safeParse(input);
}
