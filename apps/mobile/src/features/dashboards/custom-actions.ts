import { type Agent, useChannels, usePressWidget, type Widget } from "@agenteschat/client";
import { mayAsk, writesDm } from "@agenteschat/client/lib/audience";
import { agentsByAnyHandle } from "@agenteschat/client/lib/directory";
import { askHandle, type CustomAction, parseGoTarget, safeOpenUrl } from "@agenteschat/ui/widgets/custom";
import { useMemo } from "react";
import { useOrg } from "@/providers/org";
import { router } from "@/ui/navigation";
import { boardHref, chatHref } from "../links/logic";
import { openLink } from "../links/open-link";
import { useOpenDm } from "../new/useOpenDm";
import { useFailed } from "../routines/hooks";
import { useDirectory, useOrgId } from "../shared/hooks";
import type { CustomHandlers } from "./CustomView";

/**
 * What a custom widget's buttons and ticks do on the phone (ADR 0324 §5), as on the web: a change goes to the server as
 * a press (shown at once, put back when refused), an address opens in the in-app browser, a place of the app opens
 * over the screen it is pressed on, and Ask opens the agent's conversation with its words in the composer, ready to
 * send. A button this person can't carry out (an agent they don't talk to, a channel they don't see) isn't drawn
 * (`can`); one that asks or opens an agent wears its face (`agentOf`). Undefined for a widget of another kind.
 */
export function useCustomHandlers(widget: Pick<Widget, "id" | "spec"> | null | undefined): CustomHandlers | undefined {
  const orgId = useOrgId();
  const { org } = useOrg();
  const dir = useDirectory();
  const channels = useChannels(orgId).data;
  const press = usePressWidget(orgId);
  const openDm = useOpenDm();
  const failed = useFailed();
  const custom = widget?.spec?.kind === "custom";
  const id = widget?.id ?? null;
  const pending = press.isPending;
  const byHandle = useMemo(() => agentsByAnyHandle(dir.agents), [dir.agents]);

  return useMemo(() => {
    if (!custom || !id) return undefined;
    const talksTo = (handle: string | null): Agent | null => {
      const agent = handle ? byHandle.get(handle) : undefined;
      return agent && mayAsk(org, agent) && writesDm(org, agent) ? agent : null;
    };
    const channelNamed = (name: string) => channels?.find((c) => c.name.toLowerCase() === name);
    const agentOf = (action: CustomAction): Agent | null => {
      if ("ask" in action) return talksTo(askHandle(action.ask));
      const place = "go" in action ? parseGoTarget(action.go) : null;
      return place?.kind === "agent" ? talksTo(place.handle) : null;
    };
    const can = (action: CustomAction): boolean => {
      if ("open" in action) return safeOpenUrl(action.open) !== null;
      if ("ask" in action) return talksTo(askHandle(action.ask)) !== null;
      if (!("go" in action)) return true;
      const place = parseGoTarget(action.go);
      if (!place) return false;
      if (place.kind === "agent") return talksTo(place.handle) !== null;
      if (place.kind === "channel") return channelNamed(place.name) !== undefined;
      return true;
    };
    return {
      pending,
      can,
      agentOf: (action) => agentOf(action)?.id ?? null,
      press: (p) => press.mutate({ widgetId: id, press: p }, { onError: failed }),
      go: (action) => {
        if (!can(action)) return;
        if ("open" in action) {
          const url = safeOpenUrl(action.open);
          if (url) openLink(url);
          return;
        }
        if ("ask" in action) {
          const agent = talksTo(askHandle(action.ask));
          if (agent) openDm({ agentId: agent.id }, { compose: true, text: action.text.trim(), push: true });
          return;
        }
        if (!("go" in action)) return;
        const place = parseGoTarget(action.go);
        if (!place) return;
        switch (place.kind) {
          case "agent": {
            const agent = talksTo(place.handle);
            if (agent) openDm({ agentId: agent.id }, { push: true });
            return;
          }
          case "channel": {
            const channel = channelNamed(place.name);
            if (channel) router.push(chatHref(channel.id));
            return;
          }
          case "board":
            router.push(boardHref(place.id));
            return;
          case "tasks":
            router.push("/task-manager");
            return;
          case "inbox":
            router.navigate("/activity");
            return;
          case "home":
            router.navigate("/");
            return;
        }
      },
    } satisfies CustomHandlers;
  }, [custom, id, pending, byHandle, channels, org, press.mutate, openDm, failed]);
}
