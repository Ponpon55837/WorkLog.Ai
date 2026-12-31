import { expect, it } from "vitest";
import { apiRoutes } from "../../apps/server/src/routes/index.js";
import { REST_READS, REST_READS_OUTSIDE } from "../helpers/damaged-cell-entries.js";
import { callOf } from "../helpers/rest-write-entries.js";
import { tryDamagedCells } from "../helpers/damaged-cell-grid.js";
import { KNOWN } from "../helpers/damaged-cell-known.js";

it("asks every route that reads, and says why of each it leaves out", () => {
  const routes = apiRoutes.filter(({ method }) => method === "GET").map(({ pattern }) => `GET ${pattern}`);
  const asked = Object.keys({ ...REST_READS, ...REST_READS_OUTSIDE }).map((name) => name.split("?")[0]!);
  expect([...new Set(asked)].sort()).toEqual(routes.sort());
});

tryDamagedCells(REST_READS, callOf, KNOWN);
