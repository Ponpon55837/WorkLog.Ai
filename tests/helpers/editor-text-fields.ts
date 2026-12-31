import type { z } from "zod";
import { saveSessionEditsInputSchema } from "../../packages/schema/src/index.js";

type Parts = Readonly<Record<string, unknown>>;
/** The parts of a definition this reads; which are there depends on its type. */
interface Def {
  readonly type: string;
  readonly innerType?: z.ZodType;
  readonly element?: z.ZodType;
  readonly in?: z.ZodType;
  readonly options?: readonly z.ZodType[];
}

/** What names or guards a save of the web editor, and is no text of the Session. */
const NOT_TEXT = ["sessionId", "idempotencyKey", "baseVersion", "privateBlocks"];

const defOf = (schema: z.ZodType): Def => schema.def;

/** A text field of the editor, by its path in a save, and whether it holds a list of texts. */
export interface EditorField {
  readonly path: string;
  readonly list: boolean;
}

/** The text fields under a schema; a kind of input it does not know is an error, so a new one cannot be passed over. */
function textFields(schema: z.ZodType, path: string): EditorField[] {
  const def = defOf(schema);
  switch (def.type) {
    case "optional":
    case "nullable":
    case "default":
      return textFields(def.innerType!, path);
    case "pipe":
      return textFields(def.in!, path);
    case "string":
      return [{ path, list: false }];
    case "enum":
      return [];
    case "array":
      return takesText(def.element!) ? [{ path, list: true }] : unknown(def.type, path);
    case "object":
      return Object.entries((schema as z.ZodObject).shape).flatMap(([key, part]) =>
        textFields(part as z.ZodType, path ? `${path}.${key}` : key),
      );
    default:
      return unknown(def.type, path);
  }
}

function unknown(type: string, path: string): never {
  throw new Error(`The editor saves ${path} as ${type}: say here how a person writes a text in it.`);
}

/** Whether one item of a list may be sent as plain text. */
function takesText(schema: z.ZodType): boolean {
  const def = defOf(schema);
  if (def.type === "pipe") return takesText(def.in!);
  return def.type === "string" || (def.type === "union" && def.options!.some(takesText));
}

/** Every text a person can write in the web editor of a Session, read from what a save of it takes. */
export const EDITOR_FIELDS: readonly EditorField[] = Object.entries(saveSessionEditsInputSchema.shape)
  .filter(([key]) => !NOT_TEXT.includes(key))
  .flatMap(([key, schema]) => textFields(schema as z.ZodType, key));

/** The parts of a save that put `textOf(field)` in every field. */
export function editorParts(textOf: (field: EditorField) => string): Record<string, unknown> {
  const parts: Record<string, unknown> = {};
  for (const field of EDITOR_FIELDS) {
    const value = field.list ? [textOf(field)] : textOf(field);
    const [part, key] = field.path.split(".") as [string, string | undefined];
    parts[part] = key === undefined ? value : { ...(parts[part] as Parts | undefined), [key]: value };
  }
  return parts;
}

/** What the record of a Session holds in the field now, as text to search. */
export function heldIn(session: object, { path }: EditorField): string {
  const value = path.split(".").reduce<unknown>((at, key) => (at as Parts | undefined)?.[key], session);
  return JSON.stringify(value ?? null);
}
