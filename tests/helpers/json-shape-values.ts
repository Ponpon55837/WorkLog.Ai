import { z } from "zod";

// The boundary values of a stored JSON column, enumerated from its shape: every optional key absent, null and with each
// value; every list empty and with one entry; every text empty, a JSON path and a NUL; a union by each member; and null.
// A shape is read through `z.toJSONSchema`. What that form cannot say (a `refine`) is left to the shape itself: a value
// it does not take is dropped, and a key that lost all of its values that way is an error.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

interface Node {
  type?: string | string[];
  const?: Json;
  enum?: Json[];
  anyOf?: Node[];
  oneOf?: Node[];
  items?: Node;
  minItems?: number;
  minimum?: number;
  properties?: Record<string, Node>;
  required?: string[];
  additionalProperties?: Node | boolean;
}

const INSTANT = "2026-01-01T00:00:00.000Z";
const TEXTS = ["", "$x", "\u0000", "a", INSTANT];
const ANY: Json[] = ["", "$x", "\u0000", 5, true, [], ["$x"], {}, { $x: null }, { "": [{ "\u0000": null }] }, null];

const unique = (values: Json[]): Json[] => [...new Map(values.map((value) => [JSON.stringify(value), value])).values()];

/** One object for each value of each key; a key not yet varied has its `turn`-th value, so that required texts vary too. */
function objects(node: Node): Json[] {
  const keys = Object.entries(node.properties ?? {}).map(([key, value]) => ({ key, values: valuesOf(value) }));
  const required = keys.filter(({ key }) => node.required?.includes(key));
  const bases = TEXTS.map((_text, turn) =>
    Object.fromEntries(required.map(({ key, values }) => [key, values[turn % values.length]!])),
  );
  const varied = bases.flatMap((base) =>
    keys.flatMap(({ key, values }) => values.map((value) => ({ ...base, [key]: value }))),
  );
  const further = node.additionalProperties ? bases.map((base) => ({ ...base, "": null, $x: [] })) : [];
  return [...bases, ...varied, ...further];
}

function valuesOf(node: Node): Json[] {
  if (node.const !== undefined) return [node.const];
  if (node.enum) return node.enum;
  const members = node.anyOf ?? node.oneOf;
  if (members) return unique(members.flatMap(valuesOf));
  if (Array.isArray(node.type)) return node.type.flatMap((type) => valuesOf({ ...node, type }));
  switch (node.type) {
    case "null":
      return [null];
    case "string":
      return TEXTS;
    case "boolean":
      return [true, false];
    case "integer":
    case "number":
      return [0, 1];
    case "array":
      return [[], ...valuesOf(node.items ?? {}).map((item) => [item])];
    case "object":
      return unique(objects(node));
    case undefined:
      return ANY;
    default:
      throw new Error(`No boundary values are known for the JSON type ${node.type}.`);
  }
}

function keyPaths(node: Node, path = ""): string[] {
  const own = Object.entries(node.properties ?? {}).flatMap(([key, value]) => [
    `${path}.${key}`,
    ...keyPaths(value, `${path}.${key}`),
  ]);
  const members = [...(node.anyOf ?? []), ...(node.oneOf ?? [])].flatMap((member) => keyPaths(member, path));
  return [...own, ...members, ...(node.items ? keyPaths(node.items, `${path}[]`) : [])];
}

/** What a value shows of its shape: each path with its value, down to a text, a number, null or an empty list. */
function facts(value: Json, path = ""): string[] {
  if (value === null || typeof value !== "object") return [`${path}=${JSON.stringify(value)}`];
  const children = Array.isArray(value)
    ? value.flatMap((item) => facts(item, `${path}[]`))
    : Object.entries(value).flatMap(([key, child]) => facts(child, `${path}.${key}`));
  const keys = Array.isArray(value) ? [`${path}[${value.length}]`] : [`${path}{${Object.keys(value).sort().join()}}`];
  return [...keys, ...children];
}

/** The values of the column's boundary that `schema` takes, as JSON text. Throws for a key that none of them has. */
export function boundaryValues(schema: z.ZodType): string[] {
  const node = z.toJSONSchema(schema, { io: "input", unrepresentable: "any", reused: "inline" }) as Node;
  const shown = new Set<string>();
  const taken: string[] = [];
  for (const value of unique([null, ...valuesOf(node)])) {
    const found = facts(value);
    if (found.every((fact) => shown.has(fact)) || !schema.safeParse(value).success) continue;
    found.forEach((fact) => shown.add(fact));
    taken.push(JSON.stringify(value));
  }
  const covered = [...shown];
  const uncovered = keyPaths(node).filter((path) => !covered.some((fact) => fact.startsWith(path)));
  if (uncovered.length > 0) throw new Error(`No value the schema takes has ${uncovered.join(", ")}.`);
  return taken;
}
