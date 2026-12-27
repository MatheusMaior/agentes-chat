import type { ApiClient } from "@agenteschat/client";
import { Platform, Settings } from "react-native";
import { englishAnswers, inEnglish } from "../../web/stories/english";
import { createFakeApi, fakeLiveOf, seedState } from "../../web/test/fake-api";
import { FakeSocket, fakeSockets } from "../../web/test/fake-socket";
import { demoGallery } from "./gallery";
import { DM_ADA_ID, demoAttachment, firstFile, northwind, pageCards, team, teamApi, timingDm } from "./worlds";

/** The workspace's fixed ids (`firstFile`) both ways, once known: until then a call waits for `ready`. */
type Ids = { ready: Promise<void>; known: boolean; in: Map<string, string>; out: Map<string, string> };

type Built = {
  /** Who is signed in: the seed's owner, Walter. */
  user: { id: string; name: string; email: string; image?: string | null } | null;
  api: ApiClient;
  sockets: ReturnType<typeof fakeSockets>;
  ids: Ids;
};

/** A fixed id the workspace could not find, or one it could not make its part for, is said in the log. */
function idsOf(made: Promise<Record<string, string | undefined>>): Ids {
  const ids: Ids = { ready: Promise.resolve(), known: false, in: new Map(), out: new Map() };
  ids.ready = made
    .then(
      (found) => {
        for (const [fixed, id] of Object.entries(found)) {
          if (!id) console.log(`[pictures] made-missing ${fixed}`);
          else {
            ids.in.set(fixed, id);
            ids.out.set(id, fixed);
          }
        }
      },
      (error) => console.log(`[pictures] made-failed ${error instanceof Error ? error.message : String(error)}`),
    )
    .finally(() => {
      ids.known = true;
    });
  return ids;
}

let built: Built | null = null;

/** The made-up workspace, built once per process. */
export function current(): Built {
  if (built) return built;
  const seeded = inEnglish(seedState());
  const state = inEnglish(team(seeded));
  const measuring = process.env.EXPO_PUBLIC_PERF_LOG === "1" && Platform.OS === "ios";
  const tour = measuring ? Settings.get("perfTour") : null;
  // A manual launch of the Simulator copy can exercise both the long DM and an attachment. Keep
  // gestures and scripted walks independent.
  const interactive = measuring && !tour;
  if (interactive || tour === DM_ADA_ID) timingDm(state);
  if (state.me) state.me.user = { ...state.me.user, locale: "en", localeAuto: false };
  const api = createFakeApi(state);
  englishAnswers(api);
  pageCards(api);
  teamApi(api);
  // The timing walks' home stays as it was measured before: one workspace.
  if (!measuring) northwind(state, api);
  if (interactive) {
    void demoAttachment(api);
    void demoGallery(api);
  }
  const sockets = fakeSockets({ live: fakeLiveOf.get(api)?.server });
  built = { user: state.me?.user ?? null, api, sockets, ids: idsOf(firstFile(api)) };
  return built;
}

/** Opens each fake socket as a server would and answers the client's pings and subscriptions. */
export function answer(socket: FakeSocket) {
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    send(data);
    if (typeof data !== "string") return;
    let frame: { type?: string; channelId?: string };
    try {
      frame = JSON.parse(data);
    } catch {
      return;
    }
    if (frame.type === "ping") queueMicrotask(() => socket.push({ type: "pong" }));
    if (frame.type === "subscribe")
      queueMicrotask(() => socket.push({ type: "subscribed", channelId: frame.channelId }));
  };
  queueMicrotask(() => socket.open());
}

export { FakeSocket };
