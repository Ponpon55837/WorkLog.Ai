import { expect, it } from "vitest";
import { REST_READS, REST_SENT_AGAIN } from "../helpers/damaged-cell-entries.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { REST_READ_OPTIONS, REST_WRITE_OPTIONS, unusedInputs } from "../helpers/damaged-cell-rest-options.js";
import { callOf, KNOWLEDGE_WRITES, REQUEST_WRITES, SESSION_WRITES } from "../helpers/rest-write-entries.js";
import { WriteWorlds } from "../helpers/write-world.js";

/** Of the schemas, and not of the routes: none of them says these, or what it says is not used. */
const WITHOUT_ENTRY: Readonly<Record<string, readonly string[]>> = {
  // A route of the web names the project by its id, and a page of an Agent's schema by its root.
  "no parameter of the route": [
    "activityQuerySchema projectRoot, not read",
    "graphPathQuerySchema projectRoot, not read",
    "hotspotQuerySchema projectRoot, not read",
    "knowledgePageCursorListQuerySchema projectId, not read",
    "knowledgePageListQuerySchema projectId, not read",
    "outstandingCleanupContextQuerySchema projectRoot, not read",
    "reportSummaryQuerySchema status, not read",
    "timelineQuerySchema projectRoot, not read",
    "webOutstandingItemIdsQuerySchema projectRoot, not read",
    "webOutstandingItemListQuerySchema projectRoot, not read",
  ],
  // The numbered pages are read by another schema; this one says that there are none here.
  "refused by the schema": ["sessionsCursorQuerySchema page", "sessionsCursorQuerySchema pageSize"],
  // An Agent's verdict, which a person's change does not carry on.
  "not read of a person": ["updateKnowledgeByPersonInputSchema review"],
};

it("has an entry for each option of each route", { timeout: 300_000 }, async () => {
  const worlds = new WriteWorlds();
  try {
    const all = {
      ...REST_READS,
      ...REST_SENT_AGAIN,
      ...SESSION_WRITES,
      ...KNOWLEDGE_WRITES,
      ...REQUEST_WRITES,
      ...REST_READ_OPTIONS,
      ...REST_WRITE_OPTIONS,
    };
    const unused = await unusedInputs(all, (entry) => worlds.open(entry));
    expect(unused.sort()).toEqual(Object.values(WITHOUT_ENTRY).flat().sort());
  } finally {
    worlds.close();
  }
}, 600_000);

tryDamagedCells(REST_WRITE_OPTIONS, callOf);
