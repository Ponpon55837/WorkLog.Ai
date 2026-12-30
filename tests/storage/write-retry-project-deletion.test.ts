import { describeWriteRetries } from "../helpers/write-retry-contract.js";
import { PROJECT_DELETION_FLOWS } from "../helpers/write-retry-flows.js";

describeWriteRetries(PROJECT_DELETION_FLOWS);
