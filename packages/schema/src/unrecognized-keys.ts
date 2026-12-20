import { z } from "zod";

export type StrictParseResult<T> = { success: true; data: T } | { success: false; error: z.ZodError };

export interface UnrecognizedKeys {
  path: (string | number)[];
  keys: string[];
  /** The keys the object at `path` accepts, so a caller can name the right one. */
  accepted?: string[];
}

// Bounded because an error echoes caller input: a response's size must not depend on the input's size. A caller's
// string enters an error message only through `boundedText` (at most NAMED_KEY_CHARS + 1 UTF-16 units), and one error
// names at most NAMED_KEY_LIMIT things of a kind, the rest as a count.
export const NAMED_KEY_LIMIT = 10;
const NAMED_KEY_CHARS = 64;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function publicSchema(schema: unknown): z.ZodType {
  return schema as z.ZodType;
}

// Control characters (U+0000–001F, 007F–009F) and unpaired surrogates. With the `u` flag a paired surrogate is one code
// point, so only a lone one (or one the cut left behind) matches.
const UNSAFE = /[\p{Cc}\p{Cs}]/gu;

/**
 * The only way a caller's string may enter an error message: its first 64 UTF-16 units with each control character and
 * unpaired surrogate replaced by U+FFFD, then "…" if it was longer. Cut first, then replace, so the cost is O(64)
 * whatever the input's length, and a surrogate pair cut in the middle is replaced by the same rule.
 *
 * The output holds only characters whose serialized size is known, so its size in bytes is at most `s·64 + 3` (the 64
 * units and the "…", which is 3 bytes in UTF-8): s = 3 as one JSON string (REST, MCP `structuredContent`; a BMP
 * character is 3 bytes, a quote or backslash 2) and s = 4 inside the JSON text of an MCP `content` item (a quote or
 * backslash is 4 bytes there). Applying it twice changes nothing.
 */
export function boundedText(text: string): string {
  const longer = text.length > NAMED_KEY_CHARS;
  return (longer ? text.slice(0, NAMED_KEY_CHARS) : text).replace(UNSAFE, "\uFFFD") + (longer ? "…" : "");
}

function shortName(name: string | number): string | number {
  return typeof name === "string" ? boundedText(name) : name;
}

function unwrapSchema(schema: z.ZodType): z.ZodType {
  let current = schema;
  for (;;) {
    if (current instanceof z.ZodPipe) {
      const { in: inputSchema, out: outputSchema } = current._zod.def;
      current = publicSchema(inputSchema instanceof z.ZodTransform ? outputSchema : inputSchema);
    } else if (current instanceof z.ZodOptional || current instanceof z.ZodNullable)
      current = publicSchema(current.unwrap());
    else if (current instanceof z.ZodDefault) current = publicSchema(current.unwrap());
    else if (current instanceof z.ZodCatch) current = publicSchema(current.unwrap());
    else if (current instanceof z.ZodReadonly) current = publicSchema(current._zod.def.innerType);
    else if (current instanceof z.ZodLazy) current = publicSchema(current._zod.def.getter());
    else return current;
  }
}

function acceptsShape(schema: z.ZodType, value: unknown): boolean {
  const base = unwrapSchema(schema);
  if (base instanceof z.ZodUnion || base instanceof z.ZodDiscriminatedUnion) {
    return base.options.some((option) => acceptsShape(publicSchema(option), value));
  }
  if (base instanceof z.ZodObject || base instanceof z.ZodRecord) return isPlainObject(value);
  if (base instanceof z.ZodArray) return Array.isArray(value);
  if (base instanceof z.ZodAny || base instanceof z.ZodUnknown) return true;
  return !isPlainObject(value) && !Array.isArray(value);
}

function collectUnrecognizedKeys(
  schema: z.ZodType,
  value: unknown,
  path: (string | number)[],
  found: UnrecognizedKeys[],
): void {
  const base = unwrapSchema(schema);

  if (base instanceof z.ZodObject) {
    if (!isPlainObject(value)) return;
    const shape = base.shape;
    const catchallSchema = base._zod.def.catchall;
    const allowsExtraKeys = catchallSchema !== undefined && !(catchallSchema instanceof z.ZodNever);
    // A key whose value is undefined carries nothing, so it is not lost (JSON input never has one).
    const unknown = allowsExtraKeys
      ? []
      : Object.keys(value).filter((key) => !Object.hasOwn(shape, key) && value[key] !== undefined);
    if (unknown.length > 0) found.push({ path, keys: unknown, accepted: Object.keys(shape) });
    for (const [key, child] of Object.entries(shape)) {
      if (Object.hasOwn(value, key)) collectUnrecognizedKeys(child, value[key], [...path, key], found);
    }
    if (allowsExtraKeys && catchallSchema) {
      for (const [key, child] of Object.entries(value)) {
        if (!Object.hasOwn(shape, key))
          collectUnrecognizedKeys(publicSchema(catchallSchema), child, [...path, key], found);
      }
    }
    return;
  }
  if (base instanceof z.ZodArray) {
    if (!Array.isArray(value)) return;
    value.forEach((item, index) => collectUnrecognizedKeys(publicSchema(base.element), item, [...path, index], found));
    return;
  }
  if (base instanceof z.ZodRecord) {
    if (!isPlainObject(value)) return;
    for (const [key, item] of Object.entries(value)) {
      collectUnrecognizedKeys(publicSchema(base.valueType), item, [...path, key], found);
    }
    return;
  }
  if (base instanceof z.ZodUnion || base instanceof z.ZodDiscriminatedUnion) {
    // Follow the branch Zod will parse, so a later union member cannot mask keys stripped by an earlier one.
    let selected: z.ZodType | undefined;
    if (base instanceof z.ZodDiscriminatedUnion) {
      if (isPlainObject(value)) {
        const discriminator = base._zod.def.discriminator;
        const selectedOption = base.options.find((option) => {
          const optionBase = unwrapSchema(publicSchema(option));
          if (!(optionBase instanceof z.ZodObject)) return false;
          const discriminatorSchema = optionBase.shape[discriminator];
          return discriminatorSchema?.safeParse(value[discriminator]).success ?? false;
        });
        selected = selectedOption ? publicSchema(selectedOption) : undefined;
      }
    } else {
      const selectedOption = base.options.find((option) => publicSchema(option).safeParse(value).success);
      selected = selectedOption ? publicSchema(selectedOption) : undefined;
    }
    if (selected) {
      collectUnrecognizedKeys(selected, value, path, found);
      return;
    }

    // If every branch fails validation, still report the smallest unknown-key finding among compatible shapes.
    let best: UnrecognizedKeys[] | undefined;
    for (const option of base.options) {
      if (!acceptsShape(publicSchema(option), value)) continue;
      const optionFound: UnrecognizedKeys[] = [];
      collectUnrecognizedKeys(publicSchema(option), value, path, optionFound);
      if (optionFound.length === 0) return;
      if (!best || optionFound.length < best.length) best = optionFound;
    }
    if (best) found.push(...best);
  }
}

/** ` in a.b: k1, k2 and 3 more` (no ` in …` for the top level): the one place unknown keys and their path are named. */
export function namedUnrecognizedKeys(path: readonly PropertyKey[], keys: readonly string[]): string {
  const named = keys.slice(0, NAMED_KEY_LIMIT).map(boundedText);
  const more = keys.length > named.length ? ` and ${keys.length - named.length} more` : "";
  const where = path.map((segment) => shortName(typeof segment === "symbol" ? String(segment) : segment)).join(".");
  return `${where ? ` in ${where}` : ""}: ${named.join(", ")}${more}`;
}

export function unrecognizedKeysMessage(path: readonly PropertyKey[], keys: readonly string[]): string {
  return `Unknown field(s)${namedUnrecognizedKeys(path, keys)}. Unknown fields are rejected, not ignored.`;
}

export function validationIssueMessage(
  issue: { code: string; message: string; path: PropertyKey[]; keys?: string[] } | undefined,
): string | undefined {
  if (!issue) return undefined;
  return issue.code === "unrecognized_keys" ? unrecognizedKeysMessage(issue.path, issue.keys ?? []) : issue.message;
}

// The issues `safeParseStrict` built: their message is bounded and may carry hints a rewrite could not rebuild. A Set of
// objects (not a flag on the issue) so an issue that is copied, or built by Zod, is not one of them.
const OWN_ISSUES = new WeakSet<object>();

/** Whether `safeParseStrict` built this very issue object (a copy is not). */
export function isOwnUnrecognizedKeysIssue(issue: object): boolean {
  return OWN_ISSUES.has(issue);
}

// Zod's default object mode drops unknown keys, turning a misspelled field into a call that silently ignored it.
export function findUnrecognizedKeys(schema: z.ZodType, value: unknown): UnrecognizedKeys[] {
  const found: UnrecognizedKeys[] = [];
  collectUnrecognizedKeys(schema, value, [], found);
  return found;
}

/**
 * Parses with unknown keys rejected. `describe` words one finding (the REST wording by default; MCP adds its hints).
 * Only the first NAMED_KEY_LIMIT findings are worded, because a worded message costs as much as the finding's accepted
 * keys and `flattenInputError` lists at most that many; the others are worded again from their keys and path if it lists
 * one.
 */
export function safeParseStrict<T extends z.ZodType>(
  schema: T,
  value: unknown,
  describe: (finding: UnrecognizedKeys) => string = ({ path, keys }) => unrecognizedKeysMessage(path, keys),
): StrictParseResult<z.output<T>> {
  const unrecognized = findUnrecognizedKeys(schema, value);
  if (unrecognized.length === 0) {
    return schema.safeParse(value);
  }
  const issues = unrecognized.map((finding, index) => ({
    code: "unrecognized_keys" as const,
    keys: finding.keys.slice(0, NAMED_KEY_LIMIT).map(boundedText),
    path: finding.path.map(shortName),
    message: index < NAMED_KEY_LIMIT ? describe(finding) : "Unknown field(s).",
  }));
  // Only these were worded here. If `flattenInputError` lists a later one, it words it again from its keys and path.
  for (const issue of issues.slice(0, NAMED_KEY_LIMIT)) OWN_ISSUES.add(issue);
  return { success: false, error: new z.ZodError(issues) };
}
