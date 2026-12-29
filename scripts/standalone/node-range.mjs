/**
 * The import path `packages/storage` and the standalone bin's source use. The check itself is
 * scripts/entry/node-range.mjs; the standalone build copies that file, not this one.
 */
export * from "../entry/node-range.mjs";
