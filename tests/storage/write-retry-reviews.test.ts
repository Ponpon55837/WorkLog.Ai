import { describeWriteRetries } from "../helpers/write-retry-contract.js";
import { REVIEW_FLOWS } from "../helpers/write-retry-flows-reviews.js";

describeWriteRetries(REVIEW_FLOWS);
