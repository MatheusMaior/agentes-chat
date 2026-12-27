import { emailNames } from "@agenteschat/client/lib/agent-email";
import { useMemo } from "react";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "./useDirectory";

/** The names a stranger's email can't pass for here (`emailWho`): the workspace's, its people's and its agents'. */
export function useEmailNames() {
  const { org } = useOrg();
  const { agents, memberById } = useDirectory(org.id);
  return useMemo(
    () =>
      emailNames([
        { name: org.name },
        ...agents.map((agent) => ({ name: agent.name, email: agent.email?.address ?? undefined })),
        ...memberById.values(),
      ]),
    [org.name, agents, memberById],
  );
}
