import { type Agent, useChannels, usePressWidget, type Widget } from "@agenteschat/client";
import { mayAsk, writesDm } from "@agenteschat/client/lib/audience";
import { setDraftFor } from "@agenteschat/client/lib/drafts";
import { errorText } from "@agenteschat/client/lib/errors";
import type { CustomHandlers } from "@agenteschat/ui";
import { askHandle, type CustomAction, parseGoTarget, safeOpenUrl } from "@agenteschat/ui/widgets/custom";
import { useNavigate } from "@tanstack/react-router";
import { createElement, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";

/**
 * What a custom widget's buttons and ticks do on the web (ADR 0324 §5): a change goes to the server as a press (shown
 * at once, put back when refused), an address opens in a new tab, a place of the app opens here, and Ask opens the
 * agent's conversation with its words in the composer, ready to send. A button this person can't carry out (an agent
 * they don't talk to, a channel they don't see) isn't drawn (`can`); one that asks or opens an agent wears its face.
 * Undefined for a widget of another kind.
 */
export function useCustomHandlers(widget: Widget): CustomHandlers | undefined {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const channels = useChannels(org.id).data;
  const navigate = useNavigate();
  const toast = useToast();
  const press = usePressWidget(org.id);
  const custom = widget.spec?.kind === "custom";
  const id = widget.id;
  const pending = press.isPending;

  return useMemo(() => {
    if (!custom) return undefined;
    const talksTo = (handle: string | null): Agent | null => {
      const agent = handle ? dir.agentByHandle.get(handle) : undefined;
      return agent && mayAsk(org, agent) && writesDm(org, agent) ? agent : null;
    };
    const channelNamed = (name: string) => channels?.find((c) => c.name.toLowerCase() === name);
    const toDm = (agentId: string) =>
      void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId } });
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
      face: (action) => {
        const agent = agentOf(action);
        return agent
          ? createElement(AgentAvatar, { agentId: agent.id, name: agent.name, size: "xs", framed: true })
          : null;
      },
      press: (p) =>
        press.mutate(
          { widgetId: id, press: p },
          { onError: (e) => toast.show(errorText(t, e, i18n.language), "error") },
        ),
      go: (action) => {
        if (!can(action)) return;
        if ("open" in action) {
          const url = safeOpenUrl(action.open);
          if (url) window.open(url, "_blank", "noopener");
          return;
        }
        if ("ask" in action) {
          const agent = talksTo(askHandle(action.ask));
          if (!agent) return;
          if (action.text.trim()) setDraftFor(`agent:${agent.id}`, action.text);
          toDm(agent.id);
          return;
        }
        if (!("go" in action)) return;
        const place = parseGoTarget(action.go);
        if (!place) return;
        switch (place.kind) {
          case "agent": {
            const agent = talksTo(place.handle);
            if (agent) toDm(agent.id);
            return;
          }
          case "channel": {
            const channel = channelNamed(place.name);
            if (channel)
              void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId: channel.id } });
            return;
          }
          case "board":
            void navigate({
              to: "/org/$orgId/dashboards/$dashboardId",
              params: { orgId: org.id, dashboardId: place.id },
            });
            return;
          case "tasks":
            void navigate({ to: "/org/$orgId/task-manager", params: { orgId: org.id } });
            return;
          case "inbox":
            void navigate({ to: "/org/$orgId/notifications", params: { orgId: org.id } });
            return;
          case "home":
            void navigate({ to: "/org/$orgId/home", params: { orgId: org.id } });
            return;
        }
      },
    } satisfies CustomHandlers;
  }, [custom, id, pending, dir.agentByHandle, channels, org, navigate, press.mutate, toast, t, i18n.language]);
}
