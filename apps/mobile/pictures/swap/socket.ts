import type { SocketFactory } from "@agenteschat/client";
import { answer, current, FakeSocket } from "../world";

/** A fixed id in the address's query (a live file's `fileId`) as the fake's own (`firstFile`). */
const fakeIdsIn = (url: string) => {
  const fixed = current().ids.in;
  return url.replace(/([?&][^=&#]+=)([^&#]*)/g, (all, key: string, value: string) => {
    const id = fixed.get(decodeURIComponent(value));
    return id ? `${key}${encodeURIComponent(id)}` : all;
  });
};

/** The made-up workspace's sockets: each opens at once and answers as the server does. */
export function createSocketFactory(_cookie?: () => string, _ctor?: unknown): SocketFactory {
  return (url) => {
    const socket = current().sockets.factory(fakeIdsIn(url));
    if (socket instanceof FakeSocket) answer(socket);
    return socket;
  };
}

type Real = typeof import("@/lib/socket");
type Mine = typeof import("./socket");
const _all: Record<Exclude<keyof Real, keyof Mine>, never> = {};
