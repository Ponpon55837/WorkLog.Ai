/*
 * The projections this build runs (#659): what `projections rebuild` rebuilds and `doctor` reports.
 */
import { KNOWLEDGE_APPLIES } from "./knowledge-applies.js";
import type { ProjectionDefinition } from "./projector.js";
import { SEARCH } from "./search.js";
import { SESSION_PATHS } from "./session-paths.js";

export const PROJECTIONS: readonly ProjectionDefinition[] = [SESSION_PATHS, SEARCH, KNOWLEDGE_APPLIES];
