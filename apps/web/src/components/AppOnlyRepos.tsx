import { useCatalog, useConnections } from "@agenteschat/client";
import { GITHUB_APP_AUTH } from "@agenteschat/client/lib/connected";
import { can } from "@agenteschat/client/lib/permissions";
import { Button } from "@agenteschat/ui";
import { useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { appStoreReturn } from "@/components/app-store-context";
import { ConnectFlow, type FlowState } from "@/components/ConnectFlow";
import { useOrg } from "@/components/org-context";

/**
 * In a list of repositories, why one the person only collaborates on is missing: GitHub is connected through the
 * agentes.chat app alone, which reaches just where it is installed. Who manages apps connects an account from here and
 * comes back to the same page, anyone else reads whom to ask. Nothing while an account is connected.
 */
export function AppOnlyRepos() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const connections = useConnections(org.id);
  const catalog = useCatalog();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [flow, setFlow] = useState<FlowState | null>(null);
  const github = connections.data?.find((c) => c.connector === "github" && !c.revokedAt && !c.ownerUserId);
  const def = catalog.data?.connectors.find((c) => c.id === "github");
  if (github?.authType !== GITHUB_APP_AUTH) return null;
  const connects = can(org, "manage_connectors");
  return (
    <span className="repos-app-only small muted">
      {t(connects ? "repos.appOnly" : "repos.appOnlyAsk")}{" "}
      {def && connects && (
        <Button type="button" variant="link" onClick={() => setFlow({ step: 0, def, account: true })}>
          {t("githubApp.connectAccount")}
        </Button>
      )}
      <ConnectFlow flow={flow} onChange={setFlow} onClose={() => setFlow(null)} returnTo={appStoreReturn(pathname)} />
    </span>
  );
}
