/*
 * The projections this build runs (#659): what `projections rebuild` rebuilds and `doctor` reports. The order is that in
 * which the sweep builds them: search first, then the shortest first. None reads the tables of another.
 */
import type { ProjectionDefinition } from "./projector.js";
import { KNOWLEDGE_PAGE_STATE } from "./knowledge-page-state.js";
import { SEARCH } from "./search.js";
import { SESSION_PATHS } from "./session-paths.js";
import { SESSION_TEXT } from "./session-text.js";

export const PROJECTIONS: readonly ProjectionDefinition[] = [SEARCH, KNOWLEDGE_PAGE_STATE, SESSION_TEXT, SESSION_PATHS];
