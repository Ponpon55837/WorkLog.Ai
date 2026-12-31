import type { StoredJsonShape } from "@work-intelligence/core";
import { z } from "zod";

/**
 * Plain strings that are names: code matches on them, so masking leaves them as they are when a match only passes over
 * them. A private registry, so nothing here reaches a tool's JSON Schema.
 */
const storedNames = z.registry();

function storedName(schema: z.ZodString): z.ZodString {
  return schema.register(storedNames, undefined);
}

/** A Session id cited by a report block or a Knowledge page section; the same string `sessions.id` holds. */
export const sessionReferenceSchema = storedName(z.string().trim().min(1).max(200));
/** The id of a stored record, or a key a caller sent to make a write idempotent. */
export const storedRecordIdSchema = storedName(z.string().trim().min(1).max(300));
/** A Knowledge page section is found by its heading. */
export const knowledgePageHeadingSchema = storedName(z.string().trim().min(1).max(120));

const WRAPPERS = new Set(["optional", "nullable", "default", "prefault", "readonly", "nonoptional", "catch"]);

/**
 * The names of a stored JSON field's schema, as data. Enum and literal values, ISO times and the strings registered
 * above are names; every other node (a plain string, a record) is text, so a node this does not know is masked as text.
 * A union is known when it is of a list and an object, which a reader of the shape tells apart.
 */
export function storedShapeOf(schema: z.ZodType): StoredJsonShape | undefined {
  const def = schema.def as z.core.$ZodTypeDef & Record<string, unknown>;
  if (WRAPPERS.has(def.type)) return storedShapeOf(def.innerType as z.ZodType);
  if (def.type === "pipe") return storedShapeOf(def.in as z.ZodType);
  if (def.type === "union") return shapeOfUnion(def.options as z.ZodType[]);
  if (def.type === "array") {
    const item = storedShapeOf(def.element as z.ZodType);
    return item && { item };
  }
  if (def.type === "object") return shapeOfObject(def.shape as Record<string, z.ZodType>);
  if (def.type === "enum") return { names: { oneOf: Object.values(def.entries as Record<string, string>) } };
  if (def.type === "literal") {
    return { names: { oneOf: (def.values as unknown[]).filter((value) => typeof value === "string") } };
  }
  if (def.type === "string" && def.format === "datetime") return { names: { format: "datetime" } };
  if (storedNames.has(schema)) {
    const maxLength = (schema as z.ZodString).maxLength;
    if (maxLength === null) throw new Error("A stored name needs a maximum length.");
    return { names: { maxLength } };
  }
  return undefined;
}

function shapeOfObject(fields: Record<string, z.ZodType>): StoredJsonShape | undefined {
  const props: Record<string, StoredJsonShape> = {};
  for (const [key, child] of Object.entries(fields)) {
    const shape = storedShapeOf(child);
    if (shape) props[key] = shape;
  }
  return Object.keys(props).length > 0 ? { props } : undefined;
}

function shapeOfUnion(options: z.ZodType[]): StoredJsonShape | undefined {
  const [first, second, ...others] = options.map(storedShapeOf);
  const [list, object] = first?.item ? [first, second] : [second, first];
  return others.length === 0 && list?.item && object?.props ? { item: list.item, props: object.props } : undefined;
}
