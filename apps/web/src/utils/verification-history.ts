import type { VerificationSummary, VerificationUpdateRecord } from "@work-intelligence/core";

/** An omitted `gaps` is not the same as `[]`: only the latter says there is nothing left unverified. */
export type GapDeclaration = "undeclared" | "none" | "listed";

interface VerificationGapChange {
  before: GapDeclaration;
  after: GapDeclaration;
  added: string[];
  removed: string[];
  changed: boolean;
}

function declarationOf(verification: VerificationSummary | undefined): GapDeclaration {
  if (verification?.gaps === undefined) return "undeclared";
  return verification.gaps.length > 0 ? "listed" : "none";
}

/** Multiset difference: every copy in `from` that `other` cannot pair with one of its own. */
function gapsOnlyIn(from: readonly string[], other: readonly string[]): string[] {
  const unpaired = new Map<string, number>();
  for (const gap of other) unpaired.set(gap.trim(), (unpaired.get(gap.trim()) ?? 0) + 1);
  return from
    .map((gap) => gap.trim())
    .filter((gap) => {
      const left = unpaired.get(gap) ?? 0;
      unpaired.set(gap, left - 1);
      return left <= 0;
    });
}

export function verificationGapChange(
  entry: Pick<VerificationUpdateRecord, "previous" | "resulting" | "unreadable">,
): VerificationGapChange {
  // Beside a side nobody can read there is no telling what changed.
  if (entry.unreadable) return { before: "undeclared", after: "undeclared", added: [], removed: [], changed: false };
  const before = declarationOf(entry.previous);
  const after = declarationOf(entry.resulting);
  const previous = entry.previous?.gaps ?? [];
  const resulting = entry.resulting?.gaps ?? [];
  const added = gapsOnlyIn(resulting, previous);
  const removed = gapsOnlyIn(previous, resulting);
  return { before, after, added, removed, changed: added.length > 0 || removed.length > 0 || before !== after };
}
