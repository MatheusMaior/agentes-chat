import { useAgentAccess, useConnections } from "@agenteschat/client";
import { useTranslation } from "react-i18next";
import { AppStoreLink } from "@/components/app-store-context";
import { AgentAccessNote } from "@/components/EmailTrigger";
import { SurfaceMark } from "@/components/SurfaceLink";

export const TELEGRAM_APP = "telegram";

/**
 * What a routine that waits on a Telegram message still lacks: a bot (the team's or its creator's own), or its agent's
 * access to one. Null: nothing, or not known yet. On someone else's routine (`theirs`) only the team's bots count: the
 * viewer's own never starts it, and the creator's own isn't listed to the viewer.
 */
export function useTelegramLacks(
  orgId: string,
  agentId: string,
  { picked, theirs }: { picked: boolean; theirs: boolean },
): "bot" | "access" | null {
  const connections = useConnections(orgId);
  const bots = connections.data?.filter((c) => c.connector === TELEGRAM_APP && !(theirs && c.ownerUserId));
  const access = useAgentAccess(orgId, agentId, picked && Boolean(agentId && bots?.length));
  if (!bots) return null;
  if (bots.length === 0) return "bot";
  if (!access.data) return null;
  const reads = access.data.connectors.some(
    (c) =>
      bots.some((bot) => bot.id === c.connectionId) &&
      c.scopes.some((s) =>
        s.tools.some((tool) => tool.name.endsWith("_read_messages") && ["granted", "inherited"].includes(tool.state)),
      ),
  );
  return reads ? null : "access";
}

export function TelegramTriggerNote({ lacks, agentId }: { lacks: "bot" | "access"; agentId: string }) {
  const { t } = useTranslation();
  if (lacks === "access")
    return (
      <AgentAccessNote agentId={agentId} words="mail.routine.connectorReadsNone" values={{ connector: "Telegram" }} />
    );
  return (
    <p className="newag__note ac-iconline">
      <SurfaceMark id={TELEGRAM_APP} />
      <span>
        {t("routines.form.noTelegram")}{" "}
        <AppStoreLink className="ac-link" app={TELEGRAM_APP}>
          {t("mail.routine.openConnectors")}
        </AppStoreLink>
      </span>
    </p>
  );
}
