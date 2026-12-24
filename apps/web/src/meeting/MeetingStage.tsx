import {
  type Agent,
  ApiProvider,
  agentsQuery,
  type CallMeetingCard,
  type createApiClient,
  formerAgentsQuery,
  isLiveFileKind,
  keys,
  MEETING_CHANGED,
  MEETING_ENDED,
  type Me,
  type MeetingAgent,
  type MeetingClient,
  type MeetingSession,
  membersQuery,
  type OrgSummary,
  rolesQuery,
  useApi,
  useArtifact,
  useDesktopStatus,
  VIEW_REFUSED,
} from "@agenteschat/client";
import { KIND_ICON } from "@agenteschat/client/lib/artifacts";
import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { Icon } from "@agenteschat/ui";
import { type QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import AgentScreen from "@/calls/AgentScreen";
import CallWorkView from "@/calls/CallWork";
import { StageActs } from "@/calls/stage-work";
import { PeerFace, peerWorking, usePeerLooks } from "@/components/live/peers";
import { OrgProvider, useOrg } from "@/components/org-context";
import { useAfterDrawn } from "@/hooks/useAfterDrawn";
import { useDirectory } from "@/hooks/useDirectory";
import { SocketFactoryContext } from "@/realtime/context";
import { recorderApi, recorderQueryClient } from "@/recorder/RecordingView";
import { tellGuest } from "./handle";
import "./meeting-view.css";

type Shown = NonNullable<CallMeetingCard["shown"]>;

/** How long the window stays shared with nothing drawn on it, while one thing gives way to the next. */
export const SWITCH_MS = 5000;
/** How soon a covered screen shows again once its agent is back at work the meeting may see. */
const SCREEN_POLL_MS = 5000;

/**
 * What people in an outside meeting are shown, the window its guest shares: one file or one agent's screen, full size,
 * with whose it is on top; an empty page while nothing is shown. The guest shares it while `showing` is true.
 */
function MeetingStage({ session, client }: { session: MeetingSession; client: MeetingClient }) {
  const qc = useQueryClient();
  const { orgId } = session;
  const [shown, setShown] = useState<Shown | null>(session.meeting.shown);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    const stop = new AbortController();
    void client.events((event) => {
      if (event.type === MEETING_CHANGED) {
        const next = (event as { meeting?: CallMeetingCard }).meeting?.shown ?? null;
        // Asked again each time it is shown: it may have been renamed, or refused while it wasn't.
        if (next?.kind === "file") void qc.invalidateQueries({ queryKey: keys.artifact(orgId, next.id) });
        setShown((was) => (was?.kind === next?.kind && was?.id === next?.id ? was : next));
      } else if (event.type === MEETING_ENDED || event.type === VIEW_REFUSED) {
        setShown(null);
        tellGuest({ ended: true });
      }
    }, stop.signal);
    return () => stop.abort();
  }, [client, qc, orgId]);

  useAfterDrawn(drawn, () => tellGuest({ showing: true }));
  useEffect(() => {
    if (drawn) return;
    if (!shown) return tellGuest({ showing: false });
    const timer = setTimeout(() => tellGuest({ showing: false }), SWITCH_MS);
    return () => clearTimeout(timer);
  }, [drawn, shown]);

  return (
    <main className="meeting-stage" data-meeting-view="stage">
      {shown && (
        <ErrorBoundary key={`${shown.kind}:${shown.id}`} resetKey={shown} fallback={() => null}>
          {shown.kind === "file" ? (
            <ShownFile client={client} fileId={shown.id} onReady={setDrawn} />
          ) : (
            <ShownScreen client={client} agentId={shown.id} onReady={setDrawn} />
          )}
        </ErrorBoundary>
      )}
    </main>
  );
}

function ShownFile({
  client,
  fileId,
  onReady,
}: {
  client: MeetingClient;
  fileId: string;
  onReady: (ready: boolean) => void;
}) {
  const { t } = useTranslation();
  const looks = usePeerLooks();
  const { org } = useOrg();
  const { anyAgent } = useDirectory(org.id);
  const kind = useArtifact(org.id, fileId).data?.kind;
  if (!kind || !isLiveFileKind(kind)) return null;
  return (
    <CallWorkView
      work={{ agentId: null, fileId, kind }}
      onReady={onReady}
      head={(title, agents) => {
        // Named once the page has its name.
        const at = agents.find((a) => anyAgent(a.user.id));
        return (
          <Strip
            client={client}
            agentIds={agents.map((a) => a.user.id)}
            face={
              at ? (
                <PeerFace
                  user={at.user}
                  name={looks(at.user).name}
                  color={looks(at.user).color}
                  working={peerWorking(at)}
                />
              ) : (
                <Icon name={KIND_ICON[kind]} size={16} />
              )
            }
          >
            <b>{title}</b>
            {at && (
              <span>
                {peerWorking(at) ? t("callMeeting.view.editing", { name: looks(at.user).name }) : looks(at.user).name}
              </span>
            )}
          </Strip>
        );
      }}
    />
  );
}

function ShownScreen({
  client,
  agentId,
  onReady,
}: {
  client: MeetingClient;
  agentId: string;
  onReady: (ready: boolean) => void;
}) {
  const { t } = useTranslation();
  const user = { kind: "agent" as const, id: agentId };
  const { name, color } = usePeerLooks()(user);
  const { org } = useOrg();
  // The screen closes by itself as its agent turns to what strangers may not see: asked again, it comes back after.
  const status = useDesktopStatus(org.id, agentId, { poll: SCREEN_POLL_MS, wake: true }).data;
  const busy = status?.reason === "busy_elsewhere";
  useEffect(() => {
    if (busy) onReady(true);
    return () => onReady(false);
  }, [busy, onReady]);
  // Closed for something that ended before the page could hear why: the view gave up for good, so a new one opens.
  const [opened, setOpened] = useState(0);
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (!closed || busy) return;
    const timer = setTimeout(() => {
      setClosed(false);
      setOpened((n) => n + 1);
    }, SCREEN_POLL_MS);
    return () => clearTimeout(timer);
  }, [closed, busy]);
  const [shape, setShape] = useState<number>();
  return (
    <section className="call-work" aria-label={t("callMeeting.screenOf", { name })}>
      <Strip client={client} agentIds={[agentId]} face={<PeerFace user={user} name={name} color={color} />}>
        <b>{t("callMeeting.screenOf", { name })}</b>
      </Strip>
      <div className="call-work__file meeting-stage__screen" style={{ "--screen-shape": shape } as CSSProperties}>
        {busy ? (
          <p className="meeting-stage__busy">{t("callMeeting.view.busy", { name })}</p>
        ) : (
          status && (
            <AgentScreen
              key={opened}
              forgets
              agentId={agentId}
              name={name}
              onShape={setShape}
              onView={(state) => {
                onReady(state === "live");
                setClosed(state === "forbidden" || state === "hidden");
              }}
            />
          )
        )}
      </div>
    </section>
  );
}

/** Whose it is and what: strangers read it at a glance, on top of what they are shown. */
function Strip({
  client,
  agentIds,
  face,
  children,
}: {
  client: MeetingClient;
  /** The agents named here or by their cursors: the page asks for each one's name and look once. */
  agentIds: string[];
  face: ReactNode;
  children: ReactNode;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const orgId = useOrg().org.id;
  const asked = agentIds.join(",");
  useEffect(() => {
    const { queryKey } = agentsQuery(api, orgId);
    for (const id of asked.split(",").filter(Boolean)) {
      if (qc.getQueryData<Agent[]>(queryKey)?.some((a) => a.id === id)) continue;
      void client.agent(id).then(
        (a) => qc.setQueryData<Agent[]>(queryKey, (all = []) => [...all.filter((x) => x.id !== a.id), listed(a)]),
        () => {},
      );
    }
  }, [api, client, qc, orgId, asked]);
  return (
    <header className="meeting-stage__strip ac-iconline">
      {face}
      {children}
    </header>
  );
}

const listed = (a: MeetingAgent) => ({ ...a, handle: "", listed: true }) as unknown as Agent;

/**
 * The providers the stage needs, and nothing that reaches the server but the meeting's own client. The workspace is
 * its agent alone until what is shown names another: no person of it is known here.
 */
export function MeetingStageRoot({ session, client }: { session: MeetingSession; client: MeetingClient }) {
  const [{ queryClient, api, org, me }] = useState(() => {
    const queryClient = recorderQueryClient();
    const api = recorderApi(client);
    seed(queryClient, api, session);
    const org: OrgSummary = { id: session.orgId, name: "", role: "member", permissions: ["read"] };
    const user = { id: session.identity, name: "", email: "", image: null } as Me["user"];
    return { queryClient, api, org, me: { user, organizations: [org] } as Me };
  });
  return (
    <QueryClientProvider client={queryClient}>
      <ApiProvider client={api}>
        <SocketFactoryContext.Provider value={client.socket}>
          <OrgProvider org={org} me={me}>
            <StageActs.Provider value={false}>
              <MeetingStage session={session} client={client} />
            </StageActs.Provider>
          </OrgProvider>
        </SocketFactoryContext.Provider>
      </ApiProvider>
    </QueryClientProvider>
  );
}

function seed(qc: QueryClient, api: ReturnType<typeof createApiClient>, { orgId, agent }: MeetingSession) {
  qc.setQueryData(membersQuery(api, orgId).queryKey, []);
  qc.setQueryData(agentsQuery(api, orgId).queryKey, [listed(agent)]);
  qc.setQueryData(formerAgentsQuery(api, orgId).queryKey, []);
  qc.setQueryData(rolesQuery(api, orgId).queryKey, { roles: [] } as never);
}
