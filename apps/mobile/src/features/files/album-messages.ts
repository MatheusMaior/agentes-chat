import type { Message } from "@agenteschat/client";
import { BoundedMap } from "@agenteschat/ui/bounded-map";

/**
 * The messages albums were opened from, the latest 20, by id: an album shows its message's words and answers it while
 * that message is on a page the conversation read itself (an older one), outside the cached lists `AlbumScreen` reads
 * first. Kept as the album opens, never read for anything else.
 */
const kept = new BoundedMap<string, Message>(20);

export const keepAlbumMessage = (message: Message) => kept.set(message.id, message);

export const keptAlbumMessage = (id: string): Message | undefined => kept.get(id);
