/**
 * The key a row takes where the one it was made under is taken: `record:<id>`. No caller may choose such a key, so it is
 * free wherever the id is.
 */
const RECORD_KEY_PREFIX = "record:";

export const recordKeyOf = (id: string): string => `${RECORD_KEY_PREFIX}${id}`;
