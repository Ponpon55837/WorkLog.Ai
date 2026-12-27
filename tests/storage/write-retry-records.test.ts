import { describeWriteRetries } from "../helpers/write-retry-contract.js";
import { RECORD_FLOWS } from "../helpers/write-retry-flows-records.js";

describeWriteRetries(RECORD_FLOWS);
