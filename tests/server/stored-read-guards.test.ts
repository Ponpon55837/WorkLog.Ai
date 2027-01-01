import { expect, it } from "vitest";
import { DELETIONS, OTHER_SESSION_WRITES, REST_READS, REST_SENT_AGAIN } from "../helpers/damaged-cell-entries.js";
import { REST_READ_OPTIONS, REST_WRITE_OPTIONS } from "../helpers/damaged-cell-rest-options.js";
import { KNOWLEDGE_WRITES, REQUEST_WRITES, SESSION_WRITES } from "../helpers/rest-write-entries.js";
import { unknownEntries } from "../helpers/stored-reads.js";

it("has every entry the register of stored reads names as a guard", () => {
  const entries = [REST_READS, REST_READ_OPTIONS, REST_WRITE_OPTIONS, REST_SENT_AGAIN, DELETIONS];
  const writes = [SESSION_WRITES, OTHER_SESSION_WRITES, KNOWLEDGE_WRITES, REQUEST_WRITES];
  expect(unknownEntries("server", [...entries, ...writes])).toEqual([]);
});
