import { RECORD_KEY_PREFIX } from "@work-intelligence/core";

/** The key that means the row of an id and no other. No caller may choose one, so it is free wherever the id is. */
export const recordKeyOf = (id: string): string => `${RECORD_KEY_PREFIX}${id}`;

/** The id a key names, or undefined for a key a caller chose. */
export const recordNamedBy = (key: string): string | undefined =>
  key.startsWith(RECORD_KEY_PREFIX) ? key.slice(RECORD_KEY_PREFIX.length) : undefined;
