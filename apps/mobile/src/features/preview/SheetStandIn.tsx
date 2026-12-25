import { ApiProvider, type OrgSummary } from "@agenteschat/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { PREVIEW_ORG_ID, PreviewOrg } from "@/providers/org";
import { meStandInCache, silentApi } from "./me-stand-in";

/** A team workspace whose reader may start everything "New" offers (an owner's permissions). */
const TEAM: OrgSummary = {
  id: PREVIEW_ORG_ID,
  name: "Equipe Exemplo",
  role: "owner",
  mode: "team",
  permissions: ["read", "post", "create_channels", "create_agents", "edit_wiki", "upload_files", "invite_people"],
};

/**
 * Measuring builds only (`app/preview/(app)`): a sheet of the app's drawn on stand-in data, its agents and people
 * (`me-stand-in`) in a team workspace, with a cache of its own and an API that never answers: nothing reaches a server.
 */
export function SheetStandIn({ children }: { children: ReactNode }) {
  const [cache] = useState(meStandInCache);
  const [api] = useState(silentApi);
  useEffect(() => () => cache.clear(), [cache]);
  return (
    <QueryClientProvider client={cache}>
      <ApiProvider client={api}>
        <PreviewOrg org={TEAM}>{children}</PreviewOrg>
      </ApiProvider>
    </QueryClientProvider>
  );
}
