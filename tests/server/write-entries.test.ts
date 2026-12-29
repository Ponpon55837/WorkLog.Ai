import { expect, it } from "vitest";
import { apiRoutes } from "../../apps/server/src/routes/index.js";
import { KNOWLEDGE_WRITES, OUTSIDE, REQUEST_WRITES, SESSION_WRITES } from "../helpers/rest-write-entries.js";

it("tries every route that writes, and says why of each it leaves out", () => {
  const writes = apiRoutes
    .filter(({ method }) => method !== "GET")
    .map(({ method, pattern }) => `${method} ${pattern}`);
  const tried = Object.keys({ ...SESSION_WRITES, ...KNOWLEDGE_WRITES, ...REQUEST_WRITES, ...OUTSIDE });
  expect(tried.sort()).toEqual(writes.sort());
});
