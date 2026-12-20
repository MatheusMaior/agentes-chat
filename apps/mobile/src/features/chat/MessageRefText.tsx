import { useMessageCard } from "@agenteschat/client";
import { type MessageLink, messageRefLabel } from "@agenteschat/client/lib/message-links";
import type { Href } from "expo-router";
import { serverUrl } from "@/lib/server";
import { useOrg } from "@/providers/org";
import { type ChipLine, Icon, InlineChip } from "@/ui";
import { router } from "@/ui/navigation";
import { messageRefHref } from "../links/app-links";
import { useColors } from "../shared/hooks";
import { messageRefWords, refLook } from "./logic";
import { useChipLine } from "./look";
import { useRowEnv } from "./row-env";
import { UnreachableRef } from "./UnreachableRef";

/**
 * A message's link in a message (the web's `MessageRef`): "#general › 💬", "@Ana › 💬" in a DM, "#general › Thread ›
 * 💬" for a reply; a tap opens the conversation at that message. One the viewer can't see is a plain "Mensagem sem
 * acesso" that names nothing of its place (`UnreachableRef`). `ink`: over a solid bubble of mine (`refLook`).
 */
export function MessageRefText({
  link,
  line,
  ink,
}: {
  link: MessageLink;
  line?: ChipLine | undefined;
  ink?: string | undefined;
}) {
  const { t } = useRowEnv();
  const c = useColors();
  const { orgId } = useOrg();
  const card = useMessageCard(link.orgId, link.messageId);
  const chipLine = useChipLine(line);
  const look = refLook(c, ink);
  const icon = <Icon name="chat" size={14} color={look.color} />;
  if (card.isPending) {
    return (
      <InlineChip
        line={chipLine}
        color={look.color}
        plate={look.backgroundColor}
        accessibilityLabel={t("messageRefs.message")}
      >
        {icon}
      </InlineChip>
    );
  }
  const m = card.data;
  if (!m) return <UnreachableRef label={messageRefLabel(t, null)} ink={ink} />;
  return (
    <InlineChip
      line={chipLine}
      color={look.color}
      plate={look.backgroundColor}
      words={messageRefWords(t, m).trimEnd()}
      accessibilityLabel={messageRefLabel(t, m)}
      onPress={() => router.push(messageRefHref(link.orgId, m, orgId, serverUrl()) as Href)}
    >
      {icon}
    </InlineChip>
  );
}
