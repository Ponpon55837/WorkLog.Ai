import { describeWriteRetries } from "../helpers/write-retry-contract.js";
import { PROJECT_FLOWS } from "../helpers/write-retry-flows-projects.js";

describeWriteRetries(PROJECT_FLOWS);
