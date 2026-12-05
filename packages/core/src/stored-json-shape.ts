/**
 * Which strings of a stored JSON document are names: values code matches on (ids, enum values, times, section
 * headings), not text someone wrote. `props` follows an object's keys, `item` a list's items; a string the shape does
 * not reach is text. Derived from the field's zod schema (`storedShapeOf`) and kept as data, so masking reads it
 * without loading zod.
 */
export interface StoredJsonShape {
  readonly props?: Readonly<Record<string, StoredJsonShape>>;
  readonly item?: StoredJsonShape;
  readonly names?: StoredNameRule;
}

/** A value is a name only when it is one its schema accepts: one of `oneOf`, an ISO time, or a short non-blank string. */
export type StoredNameRule =
  { readonly oneOf: readonly string[] } | { readonly format: "datetime" } | { readonly maxLength: number };
