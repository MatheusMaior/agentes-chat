import {
  type Agent,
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
  type RecorderSession,
  rolesQuery,
} from "@agenteschat/client";
import { applyFaceEvent, FACE_IDLE } from "@agenteschat/client/lib/call-faces";
import { type CallMember, createCallStore, useCallSnapshot, withCaption } from "@agenteschat/client/lib/call-store";
import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useContext, useEffect, useMemo, useRef } from "react";
import { CallsContext, type CallsValue, useCallState } from "@/calls/CallProvider";
import { CallClock, CallStage } from "@/calls/CallStage";
import { type CallMedia, CallMediaContext, type CallMediaStatus } from "@/calls/media";
import { RecordingBadge } from "@/calls/recording";
import { OrgProvider } from "@/components/org-context";
import { recorderHandle } from "./handle";
import "./recording-view.css";

/** Reads that never go stale and never retry: the view lives on what the session seeded and its events bring. */
export function recorderQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: Number.POSITIVE_INFINITY,
        retry: false,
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
  /** A member the directory doesn't know joined: the session again, for their name and face. */
  onSession: () => void;
  children: ReactNode;
}) {
  const connect = useContext(CallMediaContext);
  const qc = useQueryClient();
  const store = useMemo(() => createCallStore(), []);
  const media = useRef<CallMedia | null>(null);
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
    const stop = new AbortController();
    const listeners = new Set<(event: { type: string }) => void>();
    void client.events((event) => {
      if (event.type === RECORDER_STOP) return end();
      applyCallEvent(qc, orgId, event);
      if (event.type === "call.ended") end();
      for (const listener of listeners) listener(event);
    }, stop.signal);
    // The media options of every backend: a room's join reads only `on`, a forwarding unit's its signaling and events.
    const options = {
      callId: call.id,
      identity: `r:${recordingId}`,
      media: client.media,
      events: (listener: (event: { type: string }) => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      on: {
        members: (members: CallMember[]) => {
          store.set({ members });
          if (members.some((m) => !known.current.has(m.id))) refresh.current();
        },
        face: (identity: string, event: Parameters<typeof applyFaceEvent>[1]) =>
          store.set((s) => ({
            faces: { ...s.faces, [identity]: applyFaceEvent(s.faces[identity] ?? FACE_IDLE, event, Date.now()) },
          })),
        caption: (caption: Parameters<typeof withCaption>[1]) =>
          store.set((s) => ({ captions: withCaption(s.captions, caption) })),
        // The recorder's own drop never shows in the video: the stage stays as it was while the library brings the
        // connection back. Lost for good, or the room gone, filming ends.
        status: (status: CallMediaStatus) => {
          if (status !== "reconnecting" && status !== "connected") end();
        },
        speaking: () => {},
        micOff: () => {},
        backgroundFailed: () => {},
      },
    };
    connect(join as CallJoin, options)
      .then((m) => {
        if (stop.signal.aborted) return m.disconnect();
        media.current = m;
        store.set({ status: "connected" });
      })
      .catch(end);
    return () => {
      stop.abort();
      media.current?.disconnect();
      media.current = null;
    };
  }, [client, connect, qc, recordingId, store]);

  const value = useMemo<CallsValue>(
    () => ({
      store,
      available: true,
      start: async () => {},
      leave: () => {},
      toggleMic: () => {},
      toggleDeafen: () => {},
      setDevice: () => {},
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
      decline: () => {},
      answer: async () => {},
      attachVideo: (identity, source, el) => media.current?.attachVideo(identity, source, el) ?? (() => {}),
      level: (identity) => media.current?.level(identity) ?? { current: 0 },
      shown: { has: (channelId) => channelId === session.call.channelId, subscribe: () => () => {} },
      markShown: () => () => {},
      reconnect: () => {},
    }),
    [session.call.channelId, store],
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
  useEffect(() => {
    const handle = recorderHandle();
    if (!connected || !handle || handle.ready) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        handle.ready = true;
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [connected]);
  return null;
}

/**
 * The call as the recording films it: the conversation's name and the call's clock, then the app's own stage
 * (every tile, face, sky, camera, screen, caption and the recording mark) with no controls, at 1280 by 720. Nothing
 * else of the app is on the page: no sidebar, toasts or sounds.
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
      <RecorderCalls session={session} client={client} onSession={onSession}>
        <main className="rec-view" data-recording-view="">
          <header className="rec-view__head">
            <b>{session.channel.title}</b>
            <CallClock since={session.call.startedAt} />
            <RecordingBadge channelId={session.call.channelId} size="sm" />
          </header>
          <KeptStage channelId={session.call.channelId} />
        </main>
      </RecorderCalls>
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

/** The recorder's API client: it reaches nothing but the recorder's own routes. */
export const recorderApi = (client: RecorderClient) => createApiClient({ fetch: client.fetch });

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
        <RecordingView session={session} client={client} onSession={onSession} />
      </ApiProvider>
    </QueryClientProvider>
  );
}
