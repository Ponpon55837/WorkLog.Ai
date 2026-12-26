export interface RelatedWorkResult {
  outcome: "related_work";
  sessionId: string;
  state: "ready" | "unavailable";
  reason?: "source_unavailable" | "files_unconfirmed" | "no_files" | "too_many_files";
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
