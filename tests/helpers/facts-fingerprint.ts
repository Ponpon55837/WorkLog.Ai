import type { DatabaseSync } from "node:sqlite";
import { DERIVED_TABLES } from "../../packages/storage/src/projector/derived-tables.js";
import { fingerprintConnection, type DatabaseFingerprint } from "./database-fingerprint.js";

/** Every table that is not derived. To be replaced by `factsOf` of `finalize-retry-contract` once this branch has it. */
export function factsFingerprint(db: DatabaseSync): DatabaseFingerprint {
  return fingerprintConnection(db, { excludeTables: DERIVED_TABLES });
}
