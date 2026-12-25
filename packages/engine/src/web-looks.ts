import type { PubSub } from "@agenteschat/adapters";
import { publishChannelEvent } from "./events";
import { replyThreadOf } from "./runs";
import { siteOf } from "./tool-detail";
import type { ToolContext } from "./tools/types";

/**
 * A site an agent looks at while it works (ADR 0109, addendum of 2026-12-24), for the people watching: its host alone,
 * since a page's path or query string may carry what isn't theirs to read. `agent.web` says a call's whole list each
 * time, so a lost event is made right by the next one.
 */
export interface WebLook {
  site: string;
  state: "open" | "done" | "failed";
}

/** The site of a page the agent opens; null for what is no web address. */
export function pageLook(url: unknown, state: WebLook["state"]): WebLook | null {
  const site = siteOf(url)?.split("/")[0];
  return site ? { site, state } : null;
}

/** A page a computer brain opens itself (Claude Code's WebFetch, Codex's search), which never goes through our tools. */
export function ownLook(
  call: { name: string; input?: unknown; result?: { isError?: boolean } | null },
  ended: boolean,
): WebLook | null {
  if (call.name !== "WebFetch" || !call.input || typeof call.input !== "object") return null;
  return pageLook((call.input as { url?: unknown }).url, !ended ? "open" : call.result?.isError ? "failed" : "done");
}

/** Tells the people of the conversation which sites one `web_fetch` call looks at, as it changes. */
export function lookTeller(pubsub: PubSub | undefined, ctx: ToolContext) {
  const { toolUseId } = ctx;
  return (looks: readonly (WebLook | null)[]) => {
    const shown = looks.filter((l) => l !== null);
    if (!pubsub || !toolUseId || ctx.background || shown.length === 0) return;
    void publishChannelEvent(pubsub, {
      type: "agent.web",
      channelId: ctx.channelId,
      threadId: replyThreadOf(ctx),
      runId: ctx.runId,
      agentId: ctx.agentId,
      toolUseId,
      looks: shown,
    }).catch(() => {});
  };
}
