import {
  type Agent,
  ApiError,
  ApiProvider,
  agentsQuery,
  applyCallEvent,
  type CallJoin,
  type CallView,
  callKeys,
  createApiClient,
  formerAgentsQuery,
  type Me,
  type Member,
  membersQuery,
  type OrgSummary,
  RECORDER_STOP,
  type RecorderClient,
  RecorderRefused,
  type RecorderSession,
  rolesQuery,
} from "@agenteschat/client";
import { applyFaceEvent, FACE_IDLE } from "@agenteschat/client/lib/call-faces";
import { GONE } from "@agenteschat/client/lib/call-seat";
import { type CallMember, createCallStore, receiveCaption, useCallSnapshot } from "@agenteschat/client/lib/call-store";
import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { CallsContext, type CallsValue, useCallState } from "@/calls/CallProvider";
import { CallStage, CallTime } from "@/calls/CallStage";
import { type CallMedia, CallMediaContext, type CallMediaStatus, createVideoViews } from "@/calls/media";
import { RecordingBadge } from "@/calls/recording";
import { StageActs } from "@/calls/stage-work";
import { OrgProvider } from "@/components/org-context";
import { useAfterDrawn } from "@/hooks/useAfterDrawn";
import { type CallEvents, SocketFactoryContext } from "@/realtime/context";
import { recorderHandle } from "./handle";
import "./recording-view.css";

/**
 * Reads that never go stale: the view lives on what the session seeded and its events bring. One the server had no
 * answer for is asked again, as nobody sits there to reload: the shown file would stay out of the film. A refusal isn't.
 */
export function recorderQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: Number.POSITIVE_INFINITY,
        retry: (count, error) =>
          count < 5 && (error instanceof ApiError ? error.status >= 500 : !(error instanceof RecorderRefused)),
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
    },
  });
}

/** The session as the app's caches: the workspace's directory (its people and agents) and the call's row. */
export function seedRecorderSession(qc: QueryClient, api: ReturnType<typeof createApiClient>, s: RecorderSession) {
  const people = s.people.map(
    (p) => ({ userId: p.id, name: p.name, image: p.image, email: "", role: "member", handle: "" }) as unknown as Member,
  );
  const agents = s.agents.map((a) => ({ ...a, listed: true }) as unknown as Agent);
  qc.setQueryData(membersQuery(api, s.orgId).queryKey, people);
  qc.setQueryData(agentsQuery(api, s.orgId).queryKey, agents);
  qc.setQueryData(formerAgentsQuery(api, s.orgId).queryKey, []);
  qc.setQueryData(rolesQuery(api, s.orgId).queryKey, { roles: [] } as never);
  qc.setQueryData<CallView[]>(callKeys.live(s.orgId), [s.call]);
  qc.setQueryData(callKeys.one(s.orgId, s.call.id), s.call);
}

/** Who the view is to the app's code: in no call, so no tile is "You" and no face looks out at it. */
function recorderMembership(s: RecorderSession): { org: OrgSummary; me: Me } {
  const org: OrgSummary = { id: s.orgId, name: s.channel.title, role: "member", permissions: ["read"] };
  return {
    org,
    me: {
      user: { id: `recorder:${s.recordingId}`, name: "", email: "", image: null } as Me["user"],
      organizations: [org],
    },
  };
}

/**
 * The call as the recording view holds it: the room from media (every `CallsValue` action a no-op, nothing published,
 * the microphone never asked for), the call's row from its events. Tells the recorder when to start filming and when
 * the call is over.
 */
function RecorderCalls({
  session,
  client,
  onSession,
  children,
}: {
  session: RecorderSession;
  client: RecorderClient;
  /** Someone the directory doesn't know rings or joined: the session again, for their name and face. */
  onSession: () => void;
  children: ReactNode;
}) {
  const connect = useContext(CallMediaContext);
  const qc = useQueryClient();
  const store = useMemo(() => createCallStore(), []);
  const media = useRef<CallMedia | null>(null);
  const videos = useMemo(createVideoViews, []);
  const [listeners] = useState(() => new Set<(event: { type: string }) => void>());
  const events = useCallback<CallEvents>(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    [listeners],
  );
  const known = useRef(new Set([...session.people.map((p) => p.id), ...session.agents.map((a) => a.id)]));
  known.current = new Set([...session.people.map((p) => p.id), ...session.agents.map((a) => a.id)]);
  const refresh = useRef(onSession);
  refresh.current = onSession;
  // A session read again (a newcomer's face) keeps the same media: the effect reads the first one's call and join.
  const first = useRef(session);
  const { recordingId } = session;

  useEffect(() => {
    const { orgId, call, join, captions } = first.current;
    const handle = recorderHandle();
    const end = () => {
      if (handle) handle.ended = true;
      store.set({ status: "ended" });
    };
    store.set({
      status: "connecting",
      orgId,
      callId: call.id,
      channelId: call.channelId,
      kind: call.kind,
      startedAt: call.startedAt,
      captionsOn: captions,
      micOn: false,
    });
    const named = (drawn: { id: string }[]) => {
      if (drawn.some((p) => !known.current.has(p.id))) refresh.current();
    };
    const stop = new AbortController();
    void client.events((event) => {
      if (event.type === RECORDER_STOP) return end();
      applyCallEvent(qc, orgId, event);
      // Whoever is brought in has a tile from their first ring, long before the room has them.
      const seats = (event as { call?: CallView }).call?.participants ?? [];
      named(seats.filter((p) => !GONE.has(p.state)));
      if (event.type === "call.ended") end();
      for (const listener of listeners) listener(event);
    }, stop.signal);
    // The media options of every backend: a room's join reads only `on`, a forwarding unit's its signaling and events.
    const options = {
      callId: call.id,
      identity: `r:${recordingId}`,
      media: client.media,
      events,
      on: {
        members: (members: CallMember[]) => {
          store.set({ members });
          named(members);
        },
        face: (identity: string, event: Parameters<typeof applyFaceEvent>[1]) =>
          store.set((s) => ({
            faces: { ...s.faces, [identity]: applyFaceEvent(s.faces[identity] ?? FACE_IDLE, event, Date.now()) },
          })),
        caption: (caption: Parameters<typeof receiveCaption>[0]) =>
          receiveCaption(caption, (next) => store.set((s) => ({ captions: next(s.captions) }))),
        // The recorder's own drop never shows in the video: the stage stays as it was while the library brings the
        // connection back. Lost for good, or the room gone, filming ends.
        status: (status: CallMediaStatus) => {
          if (status !== "reconnecting" && status !== "connected") end();
        },
        speaking: () => {},
        micOff: () => {},
        backgroundFailed: () => {},
        mutedSpeech: () => {},
        micTrouble: () => {},
        noiseFellBack: () => {},
        videoEnded: () => {},
        link: () => {},
      },
    };
    connect(join as CallJoin, options)
      .then((m) => {
        if (stop.signal.aborted) return m.disconnect();
        media.current = m;
        videos.set(m);
        store.set({ status: "connected" });
      })
      .catch(end);
    return () => {
      stop.abort();
      videos.set(null);
      media.current?.disconnect();
      media.current = null;
    };
  }, [client, connect, events, listeners, qc, recordingId, store, videos]);

  const value = useMemo<CallsValue>(
    () => ({
      store,
      events,
      available: true,
      start: async () => {},
      leave: () => {},
      toggleMic: () => {},
      toggleDeafen: () => {},
      setDevice: () => {},
      setNoise: () => {},
      rtt: async () => null,
      toggleCamera: () => {},
      toggleScreen: () => {},
      toggleCaptions: () => {},
      toggleHand: () => {},
      silence: () => {},
      setAgentCamera: () => {},
      setBackground: async () => {},
      previewCamera: async () => () => {},
      setCameraDevice: async () => {},
      stay: () => {},
      retryMic: () => {},
      clearEnded: () => {},
      ringing: null,
      openRing: async () => false,
      silenceRing: () => {},
      decline: () => {},
      answer: async () => {},
      attachVideo: videos.attach,
      level: (identity) => media.current?.level(identity) ?? { current: 0 },
      shown: { has: (channelId) => channelId === session.call.channelId, subscribe: () => () => {} },
      markShown: () => () => {},
      reconnect: () => {},
      dismissMicTrouble: () => {},
    }),
    [session.call.channelId, events, store, videos],
  );
  return (
    <CallsContext.Provider value={value}>
      <ReadyWhenDrawn store={store} />
      {children}
    </CallsContext.Provider>
  );
}

/**
 * Once media is connected (its first members came with it) and they are on screen, two frames later: the recorder may
 * film.
 */
function ReadyWhenDrawn({ store }: { store: CallsValue["store"] }) {
  const connected = useCallSnapshot(store, (s) => s.status === "connected");
  useAfterDrawn(connected, () => {
    const handle = recorderHandle();
    if (handle) handle.ready = true;
  });
  return null;
}

/**
 * The call as the recording films it: the conversation's name and the call's clock, then the app's own stage
 * (every tile, face, sky, camera, screen, caption and the recording mark) with no controls, at 1280 by 720. An agent's
 * computer it shows is watched through the recording's own socket, as the person who started the recording may watch
 * it. Nothing else of the app is on the page: no sidebar, toasts or sounds.
 */
export function RecordingView({
  session,
  client,
  onSession,
}: {
  session: RecorderSession;
  client: RecorderClient;
  onSession: () => void;
}) {
  const { org, me } = useMemo(() => recorderMembership(session), [session]);
  return (
    <OrgProvider org={org} me={me}>
      <StageActs.Provider value={false}>
        <RecorderCalls session={session} client={client} onSession={onSession}>
          <main className="rec-view" data-recording-view="">
            <KeptStage channelId={session.call.channelId} />
            {/* Over the stage, and beside a shared screen: after it here, for the stylesheet to tell which. */}
            <header className="rec-view__head">
              <b>{session.channel.title}</b>
              <CallTime channelId={session.call.channelId} since={session.call.startedAt} />
              <RecordingBadge channelId={session.call.channelId} size="sm" />
            </header>
          </main>
        </RecorderCalls>
      </StageActs.Provider>
    </OrgProvider>
  );
}

/**
 * The stage, where a tile that fails to draw blanks only the stage until the room changes: the media above it stays
 * connected, so the film keeps the call's sound, name and clock instead of going black and silent.
 */
function KeptStage({ channelId }: { channelId: string }) {
  const members = useCallState((s) => s.members);
  return (
    <ErrorBoundary resetKey={members} fallback={() => null}>
      <CallStage channelId={channelId} controls={false} />
    </ErrorBoundary>
  );
}

/** A hidden view's API client: it reaches nothing but the view's own routes. */
export function recorderApi(client: Pick<RecorderClient, "fetch" | "assetUrl">) {
  const api = createApiClient({ fetch: client.fetch });
  return { ...api, live: { ...api.live, assetUrl: client.assetUrl } };
}

/**
 * The providers the view needs, and nothing that reaches the server but the recorder's own client. Seed the session
 * into `queryClient` (`seedRecorderSession`) before each render: a seeding hook here would be a side effect in render,
 * which the build's compiler is free to drop.
 */
export function RecordingViewRoot({
  session,
  client,
  api,
  queryClient,
  onSession,
}: {
  session: RecorderSession;
  client: RecorderClient;
  api: ReturnType<typeof createApiClient>;
  queryClient: QueryClient;
  onSession: () => void;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <ApiProvider client={api}>
        <SocketFactoryContext.Provider value={client.socket}>
          <RecordingView session={session} client={client} onSession={onSession} />
        </SocketFactoryContext.Provider>
      </ApiProvider>
    </QueryClientProvider>
  );
}
