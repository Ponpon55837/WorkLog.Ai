import type { Unreadable } from "./stored-cell.js";

/** `unreadable` beside a ready answer: the Session's list names more files than anyone can read. */
export interface RelatedWorkResult extends Unreadable<"changedFiles"> {
  outcome: "related_work";
  sessionId: string;
  state: "ready" | "unavailable";
  reason?: "source_unavailable" | "files_unconfirmed" | "no_files" | "files_unreadable" | "too_many_files";
  /** `partial`: the path index is still taking in changes of the project, so an answer may be missing.
   *  `examined`: the Sessions the index names as possibly sharing a file, all of them considered. */
  coverage: { partial: boolean; examined: number };
  items: Array<{
    id: string;
    title: string;
    completedAt: string;
    sharedCount: number;
    sharedPaths: string[];
    pathsOmitted: number;
  }>;
}
