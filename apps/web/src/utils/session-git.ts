import type { ProjectGitSource, WorkSessionRecord } from "@work-intelligence/core";
import { t } from "../i18n";

/** What may be claimed for a Session's commit and branch: only `checkout` shows that the server saw them (rule I_src). */
export function sessionGitSource({ checkout }: Pick<WorkSessionRecord, "checkout">): string {
  if (!checkout) return t("session.gitNotObserved");
  if (checkout === "main") return t("session.gitObservedMain");
  return t("session.gitObservedLinked", { name: checkout.slice("linked:".length) });
}

/** What a project's `gitSource` says in words; a missing `state` means the project is not tracked. */
export function projectGitSourceText({ state }: Pick<ProjectGitSource, "state">): string {
  switch (state) {
    case "own":
      return t("projects.gitStateOwn");
    case "granted":
      return t("projects.gitStateGranted");
    case "invalid":
      return t("projects.gitStateInvalid");
    case "none":
      return t("projects.gitStateNone");
    case undefined:
      return t("projects.gitStateUntracked");
  }
}

export function projectGitFollowText({ followWorktrees }: Pick<ProjectGitSource, "followWorktrees">): string {
  return followWorktrees ? t("projects.gitFollowOn") : t("projects.gitFollowOff");
}
