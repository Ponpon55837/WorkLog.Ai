import { describeWriteRetries } from "../helpers/write-retry-contract.js";
import { DELETION_FLOWS } from "../helpers/write-retry-flows.js";

describeWriteRetries(DELETION_FLOWS);
