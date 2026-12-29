import type { WorkPosition } from "@work-intelligence/core";
import { isConfirmedLocation, type Standing } from "./checkout-location.js";
import { headOmission } from "./git-facts.js";
import type { HeadObservation } from "./git-witness.js";
import { sessionCheckout } from "./session-record-codecs.js";

/**
 * Where a request stands, for the answer that starts work: what the receipt of a finalize sent now from the same folder
 * would store and say of it, from the same facts (`headOmission`, `isConfirmedLocation`) and the HEAD read there.
 *
 *   position(ω) = (label, root, branch, commit)   ω confirmed; no commit yet: neither; a detached HEAD: no branch
 *               = (label, root, unreadable)       ω confirmed, its HEAD not read
 *               = (unconfirmed, reason)           which checkout the Agent works in cannot be told
 *               = none                            the folder is there and Git has no checkout in it
 *
 * The root is named only when it is the request's own folder: no Agent is told the folder a project's grant names.
 */
export function positionOf({ checkout, subtree }: Standing, head: HeadObservation | undefined): WorkPosition {
  const gitOmitted = head ? undefined : headOmission(checkout);
  const label = isConfirmedLocation(checkout) ? sessionCheckout(checkout.label) : undefined;
  if (label === undefined) return gitOmitted ? { checkout: "unconfirmed", gitOmitted } : { checkout: "none" };
  return {
    checkout: label,
    ...(subtree === "" && checkout.realRoot ? { checkoutRoot: checkout.realRoot } : {}),
    ...(head?.branch ? { branch: head.branch } : {}),
    ...(head?.commitSha ? { head: head.commitSha } : {}),
    ...(gitOmitted ? { gitOmitted } : {}),
  };
}
