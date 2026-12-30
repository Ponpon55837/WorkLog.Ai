import { computed } from "vue";
import { useRoute, type RouteLocationRaw } from "vue-router";
import { PhArticle, PhBookOpen, PhClockCounterClockwise } from "@phosphor-icons/vue";
import type { SessionDetail, SessionLinkRecord } from "@work-intelligence/core";
import type { IconComponent } from "../components/ui/types";
import { knowledgePageTitle } from "../utils/knowledge-page-words";
import { knowledgeRoute } from "../utils/knowledge-route";
import { sessionLinkDirectionLabels } from "../utils/labels";
import { useCitingPages } from "./useCitingPages";
import { t } from "../i18n";

export interface RelationNode {
  key: string;
  icon: IconComponent;
  title: string;
  /** What the thing is to the one it hangs under, e.g. the work it came from. */
  relation: string;
  to: RouteLocationRaw;
  hint?: string;
  testid?: string;
  /** What hangs under it in turn, folded until asked for. */
  nodes?: readonly RelationNode[];
}

/** What a record left behind and is tied to: its knowledge, the pages that cite it, the linked work. */
export function useSessionRelations(
  detail: () => SessionDetail | undefined,
  links: () => readonly SessionLinkRecord[] = () => detail()?.links.items ?? [],
) {
  const route = useRoute();
  const pages = useCitingPages({
    projectRoot: () => (detail()?.project.status === "tracked" ? detail()!.project.rootPath : ""),
    sessionId: () => detail()?.session.id ?? "",
  });

  return computed<RelationNode[]>(() => [
    ...(detail()?.knowledge ?? []).map((item) => ({
      key: item.id,
      icon: PhBookOpen,
      title: item.title,
      relation: t("session.leftKnowledge"),
      to: knowledgeRoute(item.projectId, item.id),
      hint: item.body,
    })),
    ...pages.value.map((page) => ({
      key: page.id,
      icon: PhArticle,
      title: knowledgePageTitle(page.title, page.slug),
      relation: t("session.citedByPage"),
      to: { name: "knowledge", params: { tab: "pages" }, query: { project: page.projectId, knowledgePage: page.id } },
    })),
    ...links().map((link) => ({
      key: link.sessionId,
      icon: PhClockCounterClockwise,
      title: link.title,
      relation: link.relation === "related" ? t("session.relatedWork") : sessionLinkDirectionLabels[link.relation],
      to: { query: { ...route.query, session: link.sessionId } },
    })),
  ]);
}
