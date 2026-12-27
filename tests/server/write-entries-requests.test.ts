import { callOf, REQUEST_WRITES } from "../helpers/rest-write-entries.js";
import { describeWriteEntries } from "../helpers/write-entry-matrix.js";

describeWriteEntries(REQUEST_WRITES, callOf);
