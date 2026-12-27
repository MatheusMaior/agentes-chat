import type { Message } from "@agenteschat/client";

/** The message on its way to the "Forward" sheet: a route carries text, not a message. */
let forwarding: Message | null = null;

export const setForwarding = (message: Message) => {
  forwarding = message;
};
export const forwardingNow = (): Message | null => forwarding;
