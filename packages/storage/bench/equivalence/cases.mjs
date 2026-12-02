import { largestSessionProject } from "./selectors.mjs";

const PAGE = 100;

function walkPages(read, idOf) {
  const ids = [];
  for (let page = 1; ; page += 1) {
    const result = read(page);
    if (result.outcome !== "sessions" && result.outcome !== "knowledge" && result.outcome !== "outstanding_items")
      throw new Error("A list read did not return rows.");
    for (const item of result.items) ids.push(idOf(item));
    if (!result.pageInfo.hasNext) break;
  }
  return ids;
}

const sessionsList = (store, input) => ({
  ids: walkPages(
    (page) => store.listSessionsPage({ projectId: input.projectId, trackedOnly: true, page, pageSize: PAGE }),
    (item) => item.id,
  ),
});

export const CASES = [
  {
    name: "sessions.list",
    sincePhase: 1,
    compare: "sequence",
    select: (db) => {
      const project = largestSessionProject(db);
      return project ? { projectId: project.id } : undefined;
    },
    base: sessionsList,
    branch: sessionsList,
  },
];
