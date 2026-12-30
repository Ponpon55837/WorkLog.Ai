import { describeWriteRetries } from "../helpers/write-retry-contract.js";
import { REQUEST_FLOWS } from "../helpers/write-retry-flows-requests.js";

describeWriteRetries(REQUEST_FLOWS);
