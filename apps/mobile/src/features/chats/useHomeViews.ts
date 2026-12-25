import { useAgentGroups, useSetChatPrefs } from "@agenteschat/client";
import { agentListOf } from "@agenteschat/client/lib/chat-look";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { readValueSync, STORED, writeValue } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import { type RowMenuItem, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { useOrgId } from "../shared/hooks";
import { type HomeView, homeViewChoiceOf, homeViewChoices, homeViewOf, listedSectors, pickHomeView } from "./logic";

/** Você › Personalizar Conversas, pushed from a part's held header or the view's menu. */
export const openArrange = () => router.push("/me/home-layout");

/** Each view's mark in the menu. */
const LOOK = {
  recent: { word: "mobile.chats.recent", icon: "clock" },
  sections: { word: "mobile.chats.view.sections", icon: "members" },
  bySector: { word: "mobile.chats.view.sectors", icon: "apps" },
} as const;

/**
 * How Conversas lists a team's conversations (`HomeView`), remembered on this phone: Recentes, or Seções, the person's
 * own sections as the web's sidebar has them (ADR 0260), and in Setores the agents apart by sector (`sectors`), the
 * person's own on every device, as the web's "Agentes na lista: Separados". `menu`: the ways to see them with the
 * system's check on the one in effect, then the way to arrange Conversas. A personal workspace has none: always
 * Recentes.
 */
export function useHomeViews() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { org } = useOrg();
  const toast = useToast();
  const personal = isPersonal(org);
  const agentsApart = agentListOf(org?.chatPrefs) === "sections";
  const groups = useAgentGroups(orgId).data;
  const hasSectors = (groups?.length ?? 0) > 0;
  const { mutate: saveChatPrefs } = useSetChatPrefs(orgId);
  const [stored, setStored] = useState<HomeView>(() => homeViewOf(readValueSync(STORED.homeView)));
  const choose = useCallback((next: HomeView) => {
    setStored(next);
    void writeValue(STORED.homeView, next === "recent" ? null : next);
  }, []);
  const menu = useMemo<RowMenuItem[]>(() => {
    if (personal) return [];
    const current = homeViewChoiceOf(stored, agentsApart, hasSectors);
    return [
      ...homeViewChoices(hasSectors).map((choice) => ({
        label: t(LOOK[choice].word),
        icon: LOOK[choice].icon,
        checked: choice === current,
        section: "view",
        onPress: () => {
          const next = pickHomeView(choice, agentsApart, hasSectors);
          choose(next.view);
          if (next.agentList)
            saveChatPrefs(
              { agentList: next.agentList },
              { onError: () => toast({ title: t("settings.account.activityFailed"), icon: "x" }) },
            );
        },
      })),
      {
        label: t("mobile.homeLayout.title"),
        icon: "filter",
        sf: "slider.horizontal.3",
        section: "arrange",
        onPress: openArrange,
      },
    ];
  }, [personal, stored, agentsApart, hasSectors, choose, saveChatPrefs, toast, t]);
  const view: HomeView = personal ? "recent" : stored;
  return { view, sectors: useMemo(() => listedSectors(agentsApart, groups), [agentsApart, groups]), menu };
}
