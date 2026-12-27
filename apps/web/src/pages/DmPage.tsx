import type { DmTarget } from "@agenteschat/client";
import { addDm } from "@agenteschat/client";
import {
  audienceNotice,
  canTalk,
  othersPrivateAgent,
  planKeepsOut,
  seesDetails,
  writesDm,
} from "@agenteschat/client/lib/audience";
import { greetingSuggestions } from "@agenteschat/client/lib/chat";
import { errorCode, isGone } from "@agenteschat/client/lib/errors";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { Avatar, Button, EmptyState } from "@agenteschat/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { CallButton } from "@/calls/CallButton";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AgentSetupIntro, useSetupSettled, useSetupSteps } from "@/components/AgentSetup";
import { useAgentPanelShown, useOpenAgentPanel } from "@/components/agent-panel-context";
import { ModelPickerButton, type ModelPickerForm } from "@/components/ai/ModelPicker";
import { DmMoreMenu, type HeaderOpeners } from "@/components/ConversationMenu";
import { ComputerButton } from "@/components/computer/ComputerDialog";
import { ErrorState } from "@/components/Loading";
import { COMPACT_QUERY, NavToggle, useMediaQuery } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { PlanOwnerOnlyNote } from "@/components/PlanOwnerOnly";
import { ProfileTrigger } from "@/components/ProfileCard";
import { LetMeTalkButton, NoDmNote, WorksForNote } from "@/components/ReachLines";
import { RightHandIntro } from "@/components/RightHandIntro";
import { RightHandMinePicker } from "@/components/RightHandSettings";
import { HeaderSearch } from "@/components/search/HeaderSearch";
import { AgentTasksPill } from "@/components/tasks/AgentTasksPanel";
import { useDirectory } from "@/hooks/useDirectory";
import { useLineFit } from "@/hooks/useLineFit";
import { useAgentPresence } from "@/hooks/usePresence";
import { usePageTitle } from "@/lib/page-title";
import { prefetchConversation } from "@/lib/prefetch";
import { ChannelPage, ChannelSkeleton, type DmSideControl } from "./ChannelPage";

/** A direct message with an agent or a person: the channel layout with its own header and empty state. */
export function DmPage({ target, focusMessageId }: { target: DmTarget; focusMessageId?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const dir = useDirectory(org.id);
  const kind = "agentId" in target ? "agent" : "person";
  const id = "agentId" in target ? target.agentId : target.userId;
  const dm = useQuery({
    queryKey: ["org", org.id, "dm", kind, id],
    queryFn: async () => {
      const res = await api.dms.open(org.id, target);
      // A DM opened for the first time is in the DM list from its own answer: its search holds to it.
      if (res.dm) addDm(qc, org.id, res.dm);
      // Its messages now, not once the page has everyone's names too.
      prefetchConversation(qc, api, org.id, res.channelId);
      return res;
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

  const agent = "agentId" in target ? dir.agentById.get(target.agentId) : undefined;
  const person = "userId" in target ? dir.memberById.get(target.userId) : undefined;
  const name = agent?.name ?? person?.name ?? "";
  // "Lodi · Acme": who it is with names the tab.
  usePageTitle([name]);
  const rightHand = isRightHand(agent);
  // At work anywhere, its face here wears its aura (ADR 0084 §26).
  const working = useAgentPresence(agent?.id)?.presence === "working";
  // A new agent's setup checklist (ADR 0155 §2) for whoever sets it up: its greeting and the checklist on top.
  const setup = useSetupSteps(agent).length > 0;
  const setupSettled = useSetupSettled(agent);
  // An agent's DM waits for its agent, then for its checklist's data when it has one: its rows show once, under the
  // intro they keep, never before an intro that pushes them away.
  const introPending = "agentId" in target && (agent ? setup && !setupSettled : dir.loading);

  if (dm.isError) {
    // An old link to an archived agent, or to someone who left: gone, said as the agent's and channel's pages say it.
    const toAgent = "agentId" in target;
    return (
      <main className="shell__main">
        <div className="page page--mid">
          {/* A new DM my roles don't write in (`audience.no_dm`): why, and the agent's channel. */}
          {agent && errorCode(dm.error) === "audience.no_dm" ? (
            <NoDmNote agent={agent} />
          ) : isGone(dm.error) ? (
            <EmptyState
              icon={toAgent ? "agent" : "person"}
              size="page"
              actions={
                <Button asChild>
                  <Link to="/">{t("empty.goHome")}</Link>
                </Button>
              }
            >
              {toAgent ? t("agent.notFound") : t("errors.said.notInWorkspace")}
            </EmptyState>
          ) : (
            <ErrorState error={dm.error} onRetry={() => void dm.refetch()} />
          )}
        </div>
      </main>
    );
  }
  if (!dm.data || dir.loading) return <ChannelSkeleton dm={kind} />;

  // A person's name or, when a role answers for it, the role's (ADR 0085, addendum of 2026-11-21).
  const owner = agent ? dir.ownerName(agent) : undefined;
  // A teammate's private agent, here because it wrote me: the way to its owner in place of the composer.
  const ownerToReach =
    agent && othersPrivateAgent(agent) && !agent.ownerRoleId && agent.ownerUserId
      ? dir.memberById.get(agent.ownerUserId)
      : undefined;
  const role = agent ? agent.role || `@${agent.handle}` : "";
  // My roles don't write to agents in DMs (ADR 0085 addendum of 2026-12-02): the history stays, the composer gives way.
  const noDm = Boolean(agent) && !writesDm(org, agent);
  // The right hand (ADR 0137) says what it is in place of an owner; its first message says how it works.
  const agentLine = agent
    ? rightHand
      ? t("rightHand.label")
      : owner
        ? t("dm.subtitle", { role, owner })
        : t("dm.subtitleNoOwner", { role })
    : undefined;
  // A phone's line says only what it is, as the phone app's bar does (`.channel__topic-tail` goes there): whose stays
  // in the tip and on its page. Every language starts the line with what it is; one that doesn't shows it whole.
  const lineHead = rightHand ? t("rightHand.label") : role;
  const lineTail =
    agentLine?.startsWith(lineHead) && agentLine !== lineHead ? agentLine.slice(lineHead.length) : undefined;
  const header = ({
    onSearch,
    side,
    searching,
  }: {
    onSearch: () => void;
    side: DmSideControl | null;
    searching: boolean;
  }) => (
    <header className="channel__header">
      <NavToggle />
      {/* Who it is with and the header's glyphs, on one row while the glyphs' words can give way (`DmHeadLine`). */}
      <DmHeadLine
        fit={Boolean(agent)}
        fitKey={`${name}|${agentLine ?? ""}`}
        who={
          <DmWho agentId={agent?.id} userId={person?.userId} label={t("profile.of", { name })} tip={agentLine}>
            <div className="dm-who__text">
              {agent ? (
                <AgentAvatar agentId={agent.id} name={agent.name} running={working} />
              ) : (
                <Avatar name={name} imageUrl={person?.image} />
              )}
              <h1 className={agent || person ? "channel__title ac-captop" : "channel__title"}>
                <span className="channel__name">{name}</span>
              </h1>
              {agent && (
                <span className="channel__topic channel__topic--line" data-right-hand={rightHand || undefined}>
                  {lineTail === undefined ? (
                    agentLine
                  ) : (
                    <>
                      {lineHead}
                      <span className="channel__topic-tail">{lineTail}</span>
                    </>
                  )}
                </span>
              )}
              {person && <span className="channel__topic">{person.email}</span>}
            </div>
          </DmWho>
        }
        acts={(form) => (
          <>
            {/* Its tasks (ADR 0128), while it has any: they open in the side panel. */}
            {agent && <AgentTasksPill counts={form.counts} />}
            {agent &&
              (rightHand ? (
                <RightHandMinePicker agent={agent} header form={form.brain} opener={form.menu?.model} />
              ) : (
                <ModelPickerButton
                  agent={agent}
                  className="channel__brain"
                  saysNoAi
                  form={form.brain}
                  opener={form.menu?.model}
                />
              ))}
            {/* The sidebar has the computer: only a line of turns waiting for it still shows here. A viewer of its
                public card gets the sidebar's head alone, so the way in stays for one who may still watch it. */}
            {agent && (
              <ComputerButton
                agent={agent}
                queueOnly={side?.docked && seesDetails(agent)}
                opener={form.menu?.computer}
              />
            )}
            {!noDm && canTalk(agent) && <CallButton channelId={dm.data.channelId} name={name} agentId={agent?.id} />}
            {/* The same field as a channel's, held to this DM. */}
            <HeaderSearch
              channelId={dm.data.channelId}
              onOpen={onSearch}
              searching={searching}
              dm
              inMenu={Boolean(agent && form.menu)}
            />
            {/* Its own list, as its right click elsewhere, with this conversation's background. */}
            <DmMoreMenu
              channelId={dm.data.channelId}
              name={name}
              agent={agent}
              person={person}
              header={agent ? form.menu : undefined}
              side={side}
            />
            {side && !(agent && form.menu) && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="sidebar"
                className="channel__icon dm-side-toggle"
                aria-label={t("agentSide.label")}
                aria-pressed={side.open}
                title={t(side.open ? "agentSide.hide" : "agentSide.show")}
                onClick={side.toggle}
              />
            )}
          </>
        )}
      />
    </header>
  );
  return (
    <ChannelPage
      channelId={dm.data.channelId}
      focusMessageId={focusMessageId}
      fallback={{
        id: dm.data.channelId,
        name,
        topic: "",
        visibility: "private",
        isMember: true,
        createdAt: "",
      }}
      chrome={{
        header,
        composerTarget: name,
        ...(rightHand && agent
          ? {
              composerLabel: t("channel.composerDm", { name }),
              intro: <RightHandIntro agent={agent} channelId={dm.data.channelId} />,
            }
          : setup && agent
            ? { intro: <AgentSetupIntro agent={agent} /> }
            : {}),
        introPending,
        dmAgentId: agent?.id,
        dmPersonId: person?.userId,
        locked:
          agent && !canTalk(agent)
            ? audienceNotice(t, agent, (uid) => dir.memberById.get(uid)?.name, dir.roleName)
            : undefined,
        lockedAction: agent ? <LetMeTalkButton agent={agent} /> : undefined,
        composerReplacement:
          agent && ownerToReach ? (
            <WorksForNote agent={agent} owner={ownerToReach} />
          ) : agent && noDm ? (
            <NoDmNote agent={agent} />
          ) : agent && planKeepsOut(agent) ? (
            // Its audience takes me, but its plan answers only its owner: why, and the way out, before I write.
            <PlanOwnerOnlyNote agent={agent} />
          ) : undefined,
        emptyText: agent ? (
          <>
            {t("dm.emptyAgent", agentGrammar(agent.name))}
            <br />
            {t("dm.onlyYou")}
          </>
        ) : undefined,
        emptyTitle: agent ? t("chat.sayHiAgent", agentGrammar(agent.name)) : t("chat.sayHiPerson", { name }),
        suggestions: agent && !noDm ? greetingSuggestions(t, agent.role) : [],
      }}
    />
  );
}

/**
 * What gives way, in turn, so a DM's header keeps one row with the name and its line whole: the AI's plan (its model
 * alone, "Opus 5.5"), then its model (its maker's mark alone, as one of the header's glyphs), then the tasks' words
 * (their counts).
 */
const HEAD_FORMS: readonly HeadForm[] = [
  { brain: "full", counts: false },
  { brain: "model", counts: false },
  { brain: "mark", counts: false },
  { brain: "mark", counts: true },
];

interface HeadForm {
  brain: ModelPickerForm;
  counts: boolean;
  /** On a phone an agent's header keeps its tasks, the call and the ⋯, which holds the rest. */
  menu?: HeaderOpeners;
}

/**
 * The glyphs share the face's row, and the line under the name isn't cut. A line not laid out (a page kept hidden)
 * has nothing to measure: it fits, and is measured once it shows.
 */
function headFits(line: HTMLElement) {
  const who = line.firstElementChild;
  const acts = line.lastElementChild;
  if (!who || !acts || who === acts) return true;
  const face = who.getBoundingClientRect();
  if (face.height === 0) return true;
  if (acts.getBoundingClientRect().top >= face.bottom - 1) return false;
  const topic = who.querySelector<HTMLElement>(".channel__topic");
  return !topic || topic.scrollWidth <= topic.clientWidth + 0.5;
}

/**
 * A DM's header line (an `.ac-actline`): who it is with, then the header's glyphs in the longest form of `HEAD_FORMS`
 * that keeps them on its row with the name and its line whole (`useLineFit`, an agent's DM only). Where even the
 * shortest can't, the glyphs go under the name, in that form. On a phone the tasks say only their counts, as the
 * phone app's badge does.
 */
function DmHeadLine({
  fit,
  fitKey,
  who,
  acts,
}: {
  fit: boolean;
  /** The words beside the glyphs: new ones start the forms over. */
  fitKey: string;
  who: ReactNode;
  acts: (form: HeadForm) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const phone = useMediaQuery(COMPACT_QUERY);
  const step = useLineFit(ref, fit ? HEAD_FORMS.length : 1, fitKey, headFits);
  const form = HEAD_FORMS[step] ?? { brain: "full", counts: false };
  const model = useRef<(() => void) | null>(null);
  const computer = useRef<(() => void) | null>(null);
  return (
    <div ref={ref} className="ac-actline channel__line">
      {who}
      <div className="channel__acts">
        {acts({
          brain: form.brain,
          counts: phone || form.counts,
          ...(phone ? { menu: { model, computer } } : {}),
        })}
      </div>
    </div>
  );
}

/**
 * Who the DM is with, as one button: an agent's page in the panel beside the conversation, a person's profile card
 * (as their name in a message opens). The button lies over the face and lines so the name stays the page's heading.
 */
function DmWho({
  agentId,
  userId,
  label,
  tip,
  children,
}: {
  agentId?: string;
  userId?: string;
  label: string;
  /** The agent's line whole: under the name it keeps one line and may end in "…". */
  tip?: string;
  children: ReactNode;
}) {
  const openPanel = useOpenAgentPanel();
  const shown = useAgentPanelShown();
  return (
    <div className="dm-who">
      {children}
      {agentId ? (
        <button
          type="button"
          className="profile-trigger dm-who__hit"
          aria-label={label}
          aria-expanded={shown === agentId}
          title={tip}
          onClick={() => openPanel?.(agentId)}
        />
      ) : userId ? (
        <ProfileTrigger actor={{ type: "person", id: userId }} label={label} className="dm-who__hit">
          {null}
        </ProfileTrigger>
      ) : null}
    </div>
  );
}
