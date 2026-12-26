/*
 * The projections this build runs (#659): what `projections rebuild` rebuilds and `doctor` reports.
 */
import type { ProjectionDefinition } from "./projector.js";
import { KNOWLEDGE_PAGE_STATE } from "./knowledge-page-state.js";
import { SEARCH } from "./search.js";
import { SESSION_PATHS } from "./session-paths.js";
import { SESSION_TEXT } from "./session-text.js";

export const PROJECTIONS: readonly ProjectionDefinition[] = [SESSION_PATHS, SEARCH, SESSION_TEXT, KNOWLEDGE_PAGE_STATE];
