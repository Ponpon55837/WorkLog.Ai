import { callOf, SESSION_WRITES } from "../helpers/mcp-write-entries.js";
import { describeWriteEntries } from "../helpers/write-entry-matrix.js";

describeWriteEntries(SESSION_WRITES, callOf);
