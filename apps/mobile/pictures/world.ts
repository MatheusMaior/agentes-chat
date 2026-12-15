import type { ApiClient } from "@agenteschat/client";
import type { QueryClient } from "@tanstack/react-query";
import * as Linking from "expo-linking";
import { Platform, Settings } from "react-native";
import { englishAnswers, inEnglish } from "../../web/stories/english";
import { createFakeApi, fakeLiveOf, seedState } from "../../web/test/fake-api";
import { FakeSocket, fakeSockets } from "../../web/test/fake-socket";
import { demoGallery, drawGallery } from "./gallery";
import { DM_ADA_ID, demoAttachment, pageCards, timingDm, WORLDS, type World } from "./worlds";

/** A shot's link carries `pictures=<world>/<shot id>`. */
export function shotOf(url: string | null) {
  const found = url ? /[?&]pictures=([^&#/]+)\/([^&#]+)/.exec(url) : null;
  return found ? { world: decodeURIComponent(found[1] as string), id: decodeURIComponent(found[2] as string) } : null;
}

/**
 * The api calls in flight, when the last one ended (`performance.now()`), and the app's query client (a read waiting to
 * be tried again is in none of the calls): the settle probe reads them.
 */
export const busy = { calls: 0, last: 0, queries: null as QueryClient | null };

/** The shot whose screen is being settled (`<world>/<id>`), so that what it asks for is logged for it. */
export const showing = { key: "" };

/** The world's fixed ids (`World.made`) both ways, once known: until then a call waits for `ready`. */
export type Ids = { ready: Promise<void>; known: boolean; in: Map<string, string>; out: Map<string, string> };

type Built = {
  name: string;
  world: World;
  /** Who is signed in: the seed's owner, Walter, or nobody. */
  user: { id: string; name: string; email: string; image?: string | null } | null;
  api: ApiClient;
  sockets: ReturnType<typeof fakeSockets>;
  ids: Ids;
};

/** A fixed id the world could not find, or a world that could not make its part, is said in the log. */
function idsOf(made: Promise<Record<string, string | undefined>> | undefined): Ids {
  const ids: Ids = { ready: Promise.resolve(), known: !made, in: new Map(), out: new Map() };
  if (!made) return ids;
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

/** The world the app was started in (its launch link), built once: one world per process. */
export function current(): Built {
  if (built) return built;
  const shot = shotOf(Linking.getLinkingURL());
  const name = shot?.world ?? "team";
  const world = WORLDS[name] ?? (WORLDS.team as World);
  const seeded = inEnglish(seedState());
  const state = inEnglish(world.state?.(seeded) ?? seeded);
  const measuring = !shot && process.env.EXPO_PUBLIC_PERF_LOG === "1" && Platform.OS === "ios";
  const tour = measuring ? Settings.get("perfTour") : null;
  // A manual launch of the Simulator copy can exercise both the long DM and an attachment. Keep
  // gestures, scripted walks and the catalog's screenshots independent.
  const interactive = measuring && !tour;
  if (interactive || tour === DM_ADA_ID) timingDm(state);
  if (state.me) state.me.user = { ...state.me.user, locale: world.locale ?? "en", localeAuto: false };
  if (!world.signedIn) state.me = null;
  const api = createFakeApi(state, { seed: world.samples ?? true });
  englishAnswers(api);
  pageCards(api);
  world.prepare?.(api);
  if (interactive) {
    void demoAttachment(api);
    void demoGallery(api);
  }
  const sockets = fakeSockets({ live: fakeLiveOf.get(api)?.server });
  const made = world.gallery ? drawGallery(api, world.gallery) : world.made?.(api);
  built = { name, world, user: state.me?.user ?? null, api, sockets, ids: idsOf(made) };
  return built;
}

/** Opens each fake socket as a server would, answers the client's pings and subscriptions, and plays the world's frames. */
export function answer(socket: FakeSocket, first: boolean) {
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
  queueMicrotask(() => {
    socket.open();
    if (first) current().world.live?.(socket);
  });
}

export { FakeSocket };
