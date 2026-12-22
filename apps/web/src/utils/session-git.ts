import type { WorkSessionRecord } from "@work-intelligence/core";
import { t } from "../i18n";

/** What may be claimed for a Session's commit and branch: only `checkout` shows that the server saw them (rule I_src). */
export function sessionGitSource({ checkout }: Pick<WorkSessionRecord, "checkout">): string {
  if (!checkout) return t("session.gitNotObserved");
  if (checkout === "main") return t("session.gitObservedMain");
  return t("session.gitObservedLinked", { name: checkout.slice("linked:".length) });
}
