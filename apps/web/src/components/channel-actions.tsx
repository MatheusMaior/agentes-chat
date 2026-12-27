import type { Agent, Message as MessageType, ThreadInfo } from "@agenteschat/client";
import type { ConsultPairItem } from "@agenteschat/client/lib/consult-group";
import type { QuoteSource } from "@agenteschat/client/lib/quotes";
import { Menu, MenuItem } from "@agenteschat/ui";
import { createContext, useContext } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";

/** What rows deeper in the timeline can do with the composer ("Mencionar um agente", retry). */
export interface ChannelActions {
  insertMention: (handle: string) => void;
  retry: (local: MessageType) => void;
  /** A message the server refused for its text: it leaves the list and its text returns to the composer. */
  editUnsent: (local: MessageType) => void;
  /** Sends words nobody typed here: a ready answer, a button's request, a message that got no answer. */
  resend: (body: string) => void;
  /** "Responder" on an agent's question: type the answer in the composer. */
  focusComposer: () => void;
  /** A suggestion picked above the conversation (a first task): the composer gets its text, unsent. */
  fillComposer?: (text: string) => void;
  /** A streaming reply grew: stay at the bottom if the person is there. */
  followBottom?: () => void;
  /** A message opened in place ("Ver mais"): the list stops following its end, so the reader stays on the words. */
  letGo?: () => void;
  /** What was opened in place has taken its size: the list follows its end again if that is where it stands. */
  followAgain?: () => void;
  channelAgents: Agent[];
  /** The conversation's name ("eng"), for what its rows say about where they are (a copied link's text). */
  channelName?: string;
  /**
   * "Responder" quotes in place inside a thread or on a work card or report. Other messages open their
   * thread beside the channel. The menu can explicitly request a thread. Absent where nothing can be written.
   */
  reply?: (message: MessageType, mode?: "thread") => void;
  /**
   * A thread's line or link: the panel beside the channel (absent in a thread view: links go to its page). With
   * `focusMessageId`, it opens at that message (a pin).
   */
  openThread?: (threadId: string, focusMessageId?: string) => void;
  /** Puts a message of mine in the composer to change its words. Absent where nothing can be written. */
  edit?: (message: MessageType) => void;
  /** Deletes a message, with Undo in a toast (`mayDelete` says which). Absent where the place takes no change. */
  remove?: (message: MessageType) => void;
  /** What conversation this is, a thread's too: in a channel an administrator deletes anyone's message. */
  kind?: ThreadInfo["channelKind"];
  /** Whether this is a live, writable conversation. */
  canMoveWork?: boolean;
  /** Return to the main chat from its thread, including when opened directly. */
  openMain?: (messageId: string) => void;
  /**
   * A question an agent asked another from here ("Theo ⇄ Iris" in the reply's block): what the two said for it, in
   * the panel beside the channel, read only (absent in a thread view: the block opens it in place). `group`: the
   * questions of the row that opened it, when it stands for several agents: the dialog reaches each one's exchange.
   */
  openConsultation?: (consultationId: string, group?: readonly ConsultPairItem[]) => void;
  /** A request card here that waits on the viewer (`PendingAsk.id`): scroll to it and light it up. */
  seeRequest?: (askId: string) => void;
  /** "Pedir correção" after my 👎: my reply in the same conversation, quoting that message and mentioning its agent. */
  requestCorrection?: (message: MessageType, text: string) => void;
  /** A quote was clicked: scroll to the original and highlight it (paging back if needed). */
  jumpTo?: (messageId: string) => void;
  /**
   * "Citar" on selected words: they go into this conversation's composer as a quote at its caret, the caret on the line
   * under it (`insertQuote`). Absent where nothing can be written.
   */
  quote?: (text: string, source: QuoteSource) => void;
  /** "Mudar algo" on a mission's plan: the next message goes to its executor ("Respondendo: Plano"). */
  replyToMission?: (missionId: string, label: string) => void;
}
export const ChannelActionsContext = createContext<ChannelActions | null>(null);
export const useChannelActions = () => useContext(ChannelActionsContext);

const inlineButton = {
  background: "none",
  border: 0,
  padding: 0,
  font: "inherit",
  cursor: "pointer",
  color: "inherit",
};

/** "Mencionar um agente": inserts `@handle` into the composer. */
export function CallAgentMenu() {
  const { t } = useTranslation();
  const actions = useChannelActions();
  if (!actions || actions.channelAgents.length === 0) return null;
  return (
    <Menu
      label={t("channel.callAgentMenu")}
      trigger={
        <button type="button" className="ac-link ac-link--muted" style={inlineButton}>
          {t("channel.callAgent")}
        </button>
      }
    >
      {actions.channelAgents.map((a) => (
        <MenuItem
          key={a.id}
          leading={<AgentAvatar agentId={a.id} size="sm" name={a.name} />}
          description={`@${a.handle}`}
          onSelect={() => actions.insertMention(a.handle)}
        >
          {a.name}
        </MenuItem>
      ))}
    </Menu>
  );
}
