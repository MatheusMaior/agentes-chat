import type { Message } from "@agenteschat/client";
import { useSyncExternalStore } from "react";

/**
 * Text a tap hands to a conversation's composer, which takes it and the focus: "Falar com o Theo" in two agents'
 * conversation goes back to the conversation that asked with "@theo " in its field, an ask from another screen arrives
 * written ("Ask X" in Memória). Empty text only focuses the field, for a tap on the conversation already on screen
 * ("Say hi" on a channel's welcome). Merely opening a conversation (a person or agent tapped in New) asks nothing: it
 * opens with the keyboard down. One at a time; the conversation's screen in view takes it once (`takeComposerRequest`),
 * so the one the person went back to gets it.
 */
export interface ComposerRequest {
  channelId: string;
  text: string;
  /**
   * A message to answer, as "Responder" on it does (`onReply`): an album's or the picture viewer's Reply, which goes
   * back to the conversation.
   */
  reply?: Message | undefined;
  /** When it was asked: tells two requests with the same text apart. */
  at: number;
}

let pending: ComposerRequest | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

export function requestComposerText(channelId: string, text: string): void {
  pending = { channelId, text, at: Date.now() };
  changed();
}

/** Answer this message in its conversation once it is in view again: the reply's quote over the field, and the focus. */
export function requestComposerReply(message: Message): void {
  pending = { channelId: message.channelId, text: "", reply: message, at: Date.now() };
  changed();
}

/** The composer put it in its field: no other screen takes it again. */
export function takeComposerRequest(at: number): void {
  if (pending?.at !== at) return;
  pending = null;
  changed();
}

/** The request waiting, for any conversation. */
export const currentComposerRequest = (): ComposerRequest | null => pending;

/** The request waiting for this conversation, if any. */
export const composerRequestFor = (request: ComposerRequest | null, channelId: string): ComposerRequest | null =>
  request?.channelId === channelId ? request : null;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useComposerRequest = (channelId: string): ComposerRequest | null =>
  useSyncExternalStore(subscribe, () => composerRequestFor(currentComposerRequest(), channelId));
