import { expect, it } from "vitest";
import {
  KNOWLEDGE_WRITES,
  operationOf,
  REGISTERED_WRITES,
  REQUEST_WRITES,
  SESSION_WRITES,
} from "../helpers/mcp-write-entries.js";

it("tries every write operation the server registers", () => {
  const tried = Object.keys({ ...SESSION_WRITES, ...KNOWLEDGE_WRITES, ...REQUEST_WRITES }).map(operationOf);
  expect([...new Set(tried)].sort()).toEqual(REGISTERED_WRITES);
});
