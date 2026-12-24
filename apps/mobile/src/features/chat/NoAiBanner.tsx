import { useAiStatus } from "@agenteschat/client";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { mayConnectAi, noAiLockedLine, noAiStatusKey } from "@agenteschat/client/lib/no-ai";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native";
import { useOrg } from "@/providers/org";
import { InfoHint, Notice, Text } from "@/ui";
import { openConnectAi } from "../ai/NoAiCard";
import { useDirectory, useMeId, useOwnerRoles } from "../shared/hooks";
import { ownerNameIn } from "../shared/owner";
import type { NoAiBannerView } from "./no-ai-banner";

/**
 * Above the box, as on the web (ADR 0061): an agent's DM whose agent has no AI says so, and a conversation
 * with agents in a workspace with no AI at all says the agents don't have one yet, each with "Connect"
 * (./no-ai-banner.ts decides which, and when the agent's no-AI card right above says it already), for that agent or for
 * the team. Who may not reads who can behind the ⓘ (`noAiLockedLine`), never a notice with no way out. Above the glass
 * field, `DockNotices` backs the notice.
 */
export function NoAiBanner({ banner }: { banner: NoAiBannerView }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const { orgId, org } = useOrg();
  const status = useAiStatus(orgId);
  const meId = useMeId();
  const roles = useOwnerRoles();
  const agent = banner.kind === "agent" ? dir.agentById.get(banner.agentId) : undefined;
  const name = banner.kind === "agent" ? (agent?.name ?? t("channel.unknownAgent")) : "";
  const action = banner.kind === "agent" ? t("connectAi.title.any") : t("connectAi.title.any");
  const connect = () => openConnectAi(banner.agentId ? { agentId: banner.agentId } : {});
  const acts = banner.kind === "org" || mayConnectAi(agent, meId, org);
  const line =
    banner.kind === "agent" ? (
      <Text variant="small" tone="ink2" style={styles.strong}>
        {t(noAiStatusKey(status.data, banner.agentId), agentGrammar(name))}
      </Text>
    ) : null;
  return (
    <Notice icon="bolt" action={acts ? { label: action, onPress: connect } : undefined}>
      {banner.kind === "agent" ? (
        acts || !agent ? (
          line
        ) : (
          <InfoHint
            name={t("common.about", { label: t("connectAi.title.any") })}
            text={noAiLockedLine(t, agent, ownerNameIn(agent, dir.memberById, roles))}
            variant="small"
          >
            {line}
          </InfoHint>
        )
      ) : banner.askInChat ? (
        <InfoHint name={t("common.about", { label: action })} text={t("noAi.banner.orgHint")} variant="small">
          <Text variant="small" tone="ink2" style={styles.strong}>
            {t("noAi.banner.org")}
          </Text>
        </InfoHint>
      ) : (
        <Text variant="small" tone="ink2" style={styles.strong}>
          {t("noAi.banner.org")}
        </Text>
      )}
    </Notice>
  );
}

const styles = StyleSheet.create({
  strong: { fontWeight: "600" },
});
