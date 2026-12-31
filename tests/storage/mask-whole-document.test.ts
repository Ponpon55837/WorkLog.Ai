// A handoff the masking engine gave up on and masked whole says so where the user or the Agent looks. Synthetic data
// only; credential shapes are put together at run time.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { redactText } from "../../packages/storage/src/secret-redaction.js";
import { at, fixture } from "../helpers/repro-fixture.js";

const HANDOFF = ".openspec/handoffs/2026-12-01-long.md";
const HEAD = "# Fictional handoff\n\nStatus: complete\nRecorded date: 2026-12-01\n\n## Summary\n\nDone.\n\n";
/** Text whose masking takes so many passes that the whole of it is masked. */
const LONG = `x://u:${["AI", "za-"].join("").repeat(25_600)}`;

function recorded(handoff: string) {
  const f = fixture();
  const owner = f.project("a");
  mkdirSync(join(owner.root, ".openspec", "handoffs"), { recursive: true });
  writeFileSync(join(owner.root, HANDOFF), handoff, "utf8");
  const finalize = (idempotencyKey: string, extra: object) => {
    const result = f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey,
      title: "Fictional title",
      summary: "Fictional summary.",
      completedAt: at(1),
      ...extra,
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result;
  };
  return { ...f, owner, finalize };
}

describe("a text masked whole", () => {
  it("is told apart from one masked in places", () => {
    expect(redactText(HEAD + LONG)).toMatchObject({ maskedWhole: true });
    expect(redactText(`<private>Fictional</private> ${LONG}`)).toMatchObject({ maskedWhole: true });
    expect(redactText(`${HEAD}token=Zq9Wm4Xk7Tp2`)).not.toHaveProperty("maskedWhole");
  });

  it("is listed in the handoff preview with that as the reason, and is not imported", () => {
    const f = recorded(HEAD + LONG);
    const preview = f.store.previewHandoffImport({ projectRoot: f.owner.root });
    if (preview.outcome !== "preview") throw new Error(preview.outcome);
    expect(preview.items).toMatchObject([
      {
        decision: "excluded",
        reason: "unreadable",
        detail:
          "The content is too long and repeats what looks like credentials, so all of it was masked; the handoff was not imported.",
      },
    ]);
    const applied = f.store.importHandoffs({ projectRoot: f.owner.root, sourcePaths: [HANDOFF] });
    if (applied.outcome !== "imported") throw new Error(applied.outcome);
    expect(applied.imported).toEqual([]);
    expect(applied.skipped).toMatchObject([{ reason: "unreadable" }]);
  });

  it.each([
    ["handoffContent", { handoffContent: HEAD + LONG }],
    ["handoffPath", { handoffPath: HANDOFF }],
  ])("is warned of by the finalize that sent it as %s, and by a repeat of that call", (_name, sent) => {
    const f = recorded(HEAD + LONG);
    expect(f.finalize("key", sent).handoffMaskedWhole).toBe(true);
    expect(f.finalize("key", sent)).toMatchObject({ duplicate: true, handoffMaskedWhole: true });
    expect(f.finalize("other", { handoffContent: HEAD })).not.toHaveProperty("handoffMaskedWhole");
  });
});
