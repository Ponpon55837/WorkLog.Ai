import { z } from "zod";

export type StrictParseResult<T> = { success: true; data: T } | { success: false; error: z.ZodError };

export interface UnrecognizedKeys {
  path: (string | number)[];
  keys: string[];
  /** The keys the object at `path` accepts, so a caller can name the right one. */
  accepted?: string[];
}

// Bounded because the error echoes caller input.
const NAMED_KEY_LIMIT = 10;
const NAMED_KEY_CHARS = 64;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function publicSchema(schema: unknown): z.ZodType {
  return schema as z.ZodType;
}

function shortName(name: string | number): string | number {
  return typeof name === "string" && name.length > NAMED_KEY_CHARS ? `${name.slice(0, NAMED_KEY_CHARS)}…` : name;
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

export function unrecognizedKeysMessage(path: readonly PropertyKey[], keys: readonly string[]): string {
  const named = keys.slice(0, NAMED_KEY_LIMIT).map((key) => shortName(key));
  const more = keys.length > named.length ? ` and ${keys.length - named.length} more` : "";
  const where = path.map((segment) => shortName(typeof segment === "symbol" ? String(segment) : segment)).join(".");
  return `Unknown field(s)${where ? ` in ${where}` : ""}: ${named.join(", ")}${more}. Unknown fields are rejected, not ignored.`;
}

export function validationIssueMessage(
  issue: { code: string; message: string; path: PropertyKey[]; keys?: string[] } | undefined,
): string | undefined {
  if (!issue) return undefined;
  return issue.code === "unrecognized_keys" ? unrecognizedKeysMessage(issue.path, issue.keys ?? []) : issue.message;
}

// Zod's default object mode drops unknown keys, turning a misspelled field into a call that silently ignored it.
export function findUnrecognizedKeys(schema: z.ZodType, value: unknown): UnrecognizedKeys[] {
  const found: UnrecognizedKeys[] = [];
  collectUnrecognizedKeys(schema, value, [], found);
  return found;
}

export function safeParseStrict<T extends z.ZodType>(schema: T, value: unknown): StrictParseResult<z.output<T>> {
  const unrecognized = findUnrecognizedKeys(schema, value);
  if (unrecognized.length === 0) {
    return schema.safeParse(value);
  }
  return {
    success: false,
    error: new z.ZodError(
      unrecognized.slice(0, NAMED_KEY_LIMIT).map(({ path, keys }) => ({
        code: "unrecognized_keys" as const,
        keys: keys.slice(0, NAMED_KEY_LIMIT).map((key) => String(shortName(key))),
        path: path.map(shortName),
        message: unrecognizedKeysMessage(path, keys),
      })),
    ),
  };
}
