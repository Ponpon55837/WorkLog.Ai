/*
 * The projections this build runs (#659): what `projections rebuild` rebuilds and `doctor` reports. The order is that in
 * which the sweep builds them, by what a reader misses while each is being built over the time that takes (Smith 1956):
 * the page states take a moment; search answers nothing without its index, nor does the history of a file without the
 * paths; a search of the Session list reads the texts themselves until theirs is there. None reads the tables of another.
 */
import type { ProjectionDefinition } from "./projector.js";
import { KNOWLEDGE_PAGE_STATE } from "./knowledge-page-state.js";
import { SEARCH } from "./search.js";
import { SESSION_PATHS } from "./session-paths.js";
import { SESSION_TEXT } from "./session-text.js";

export const PROJECTIONS: readonly ProjectionDefinition[] = [KNOWLEDGE_PAGE_STATE, SEARCH, SESSION_PATHS, SESSION_TEXT];
