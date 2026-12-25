import type { Mission, MissionControl, ThreadInfo } from "@agenteschat/client";
import {
  cacheMission,
  useMachines,
  useMissionAct,
  useMissionControl,
  useRequestJoin,
  useThreadTasks,
} from "@agenteschat/client";
import { autonomyName } from "@agenteschat/client/lib/agent-setup";
import { errorText } from "@agenteschat/client/lib/errors";
import { executorOnText, isOpenMission, lastLines, missionSince, missionTasks } from "@agenteschat/client/lib/missions";
import { can } from "@agenteschat/client/lib/permissions";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { Button, Icon, InfoHint, Menu, MenuItem, MenuSeparator, MoreMenu } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useConnectAi } from "@/components/connect-ai-context";
import { NavToggle } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { useThreadWhere } from "@/components/threads/ThreadView";
import { useComputerEdition, useNamesComputers } from "@/components/WorkspaceComputer";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { missionStatusKey, useMissionPanel } from "./MissionBits";
import { CloseMissionDialog, ShareMissionDialog } from "./MissionDialogs";
import { SessionsDialog } from "./MissionSessions";
import { MissionSettingsDialog } from "./MissionSettings";

/**
 * A mission's thread: the thread header IS the mission header (ADR 0029 §13), one title and one line under it: where it
 * stands (what is wrong, what waits, what runs, else its state: one of them), how much of the plan is done and where it
 * came from. Its tip has who programs, the branch and how long; when the project couldn't be prepared, an ⓘ says why. At
 * the end what waits for the reader, Arquivos and ⋯, with everything else. It is the column's header, above the
 * messages: it never covers them.
 */
export function MissionThreadHeader({ thread, mission: m }: { thread: ThreadInfo; mission: Mission }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const navigate = useNavigate();
  const panel = useMissionPanel();
  const where = useThreadWhere(thread);
  const tasks = useThreadTasks(org.id, m.threadId);
  const names = useNamesComputers(org.id);
  const control = useMissionControl(org.id);
  const api = useApi();
  const approveAll = useMissionAct(org.id, m.id, () => api.missions.approveProvisional(org.id, m.id));
  const [dialog, setDialog] = useState<"share" | "close" | "sessions" | "settings" | null>(null);
  const open = isOpenMission(m);
  const offline = Boolean(m.machine && !m.machine.online);
  const sessions = missionTasks(tasks.data ?? [], m.id);
  const waiting =
    m.pending.decisions + m.pending.reviews + m.pending.provisional + m.pending.commands + (m.pending.deliveries ?? 0);
  // Running: the live session rows when loaded (`machine.task` updates them at once), else the mission's count.
  const running = offline ? 0 : tasks.data ? sessions.filter((x) => x.status === "running").length : m.runningTasks;
  // ADR 0044: the mission's own copy of the project is prepared first ("Preparando o projeto…").
  const preparing = open && !offline && m.worktreeState === "preparing";
  const setupFailed = open && m.worktreeState === "failed";
  const agentName = dir.agentById.get(m.agentId)?.name ?? "";
  const act = (action: MissionControl) =>
    control.mutate(
      { missionId: m.id, action },
      {
        onSuccess: (out) => {
          if (action === "stop") {
            toast.show(t("missions.toast.stopped", { count: out.canceledTasks ?? 0 }), "info", {
              label: t("missions.actions.resume"),
              run: () => act("resume"),
            });
          } else toast.show(t(`missions.toast.${action}`));
        },
        onError: (error) => toast.show(errorText(t, error), "error"),
      },
    );
  const menu = open && (m.canAct || m.canManage);
  const state = setupFailed
    ? t("missions.setup.failedShort")
    : open && offline
      ? t("missions.computerOffline")
      : waiting > 0
        ? t("missions.pinned.waiting", { count: waiting })
        : preparing
          ? t("missions.setup.preparing")
          : running > 0
            ? t("missions.pinned.running", { count: running })
            : t(`missions.status.${missionStatusKey(m)}`);
  const facts = [
    m.machine && executorOnText(t, m.executor, agentName, names ? m.machine.name : null),
    m.branch && [m.branch, m.baseBranch && t("missions.header.base", { base: m.baseBranch })].filter(Boolean).join(" "),
    open && missionSince(t, (Date.now() - Date.parse(m.startedAt ?? m.createdAt)) / 1000),
  ];
  const about = facts.filter(Boolean).join(" · ");
  const why = setupFailed && lastLines(m.worktreeError);
  const back = () =>
    void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId: thread.channelId } });
  return (
    <header className="channel__header thread-head mh" data-mission={m.id}>
      <div className="mh__row">
        <div className="mh__lead">
          <NavToggle />
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="chevronLeft"
            aria-label={t("threads.view.backTo", { where })}
            title={t("threads.view.backTo", { where })}
            onClick={back}
          />
          {/* At work (its tasks, or its workspace getting ready), in its aura (ADR 0084 §26). */}
          <AgentAvatar agentId={m.agentId} name={agentName} size="sm" running={running > 0 || preparing} />
        </div>
        {/* The title and the header's buttons: the buttons go under a title that can't keep its line beside them. */}
        <div className="mh__main ac-actline">
          <div className="mh__text">
            <h1 className="channel__title mh__title">{m.title}</h1>
            <span className="channel__topic mh__meta" title={why ? undefined : about || undefined}>
              <span className="ac-hintline">
                <span>
                  <b data-need={setupFailed || (waiting > 0 && m.canAct) || undefined}>{state}</b>
                  {m.plan.total > 0 && ` · ${t("missions.items", { done: m.plan.done, count: m.plan.total })}`}
                  {` · ${where}`}
                </span>
                {why && (
                  <InfoHint name={t("common.about", { label: m.title })}>
                    <span className="ac-hint__para">{why}</span>
                    {about && <span className="ac-hint__para">{about}</span>}
                  </InfoHint>
                )}
              </span>
            </span>
          </div>
          <div className="ac-acts">
            {open && m.canAct && m.pending.joinRequests > 0 && (
              <Button size="sm" onClick={() => setDialog("share")}>
                {t("missions.join.pendingCount", { count: m.pending.joinRequests })}
              </Button>
            )}
            {open && m.canAct && m.pending.provisional > 0 && (
              <Button
                size="sm"
                loading={approveAll.isPending}
                onClick={() =>
                  approveAll.mutate(undefined, {
                    onSuccess: (out) => toast.show(t("missions.decision.approvedAll", { count: out.length })),
                    onError: (error) => toast.show(errorText(t, error), "error"),
                  })
                }
              >
                {t("missions.decision.approveAll", { count: m.pending.provisional })}
              </Button>
            )}
            {panel && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="document"
                aria-label={t("missions.pinned.files")}
                title={t("missions.pinned.files")}
                onClick={() => panel.openFiles(m.id, "mission.md")}
              />
            )}
            <MoreMenu label={t("missions.pinned.more")}>
              {/* Actions only, their names enough but Stop now's, which says what it cuts; the settings are in their own
                  dialog. */}
              {menu && m.canAct && (m.status === "active" || m.status === "awaiting_close") && (
                <MenuItem icon="pause" onSelect={() => act("pause")}>
                  {t("missions.menu.pause")}
                </MenuItem>
              )}
              {menu && m.canAct && m.status === "paused" && (
                <MenuItem icon="play" onSelect={() => act("resume")}>
                  {t("missions.menu.resume")}
                </MenuItem>
              )}
              {menu && m.canAct && m.status !== "proposed" && (
                <MenuItem icon="stop" description={t("missions.menu.stopHint")} onSelect={() => act("stop")}>
                  {t("missions.menu.stop")}
                </MenuItem>
              )}
              {sessions.length > 0 && (
                <MenuItem icon="code" hint={String(sessions.length)} onSelect={() => setDialog("sessions")}>
                  {t("missions.sessions.title")}
                </MenuItem>
              )}
              <MenuItem icon="members" onSelect={() => setDialog("share")}>
                {t("missions.menu.share")}
              </MenuItem>
              {open && m.canManage && (
                <MenuItem icon="check" onSelect={() => setDialog("close")}>
                  {t("missions.menu.close")}
                </MenuItem>
              )}
              {open && (
                <>
                  <MenuSeparator />
                  <MenuItem
                    icon="settings"
                    hint={autonomyName(t, m.commandApproval)}
                    onSelect={() => setDialog("settings")}
                  >
                    {t("missions.menu.settings")}
                  </MenuItem>
                </>
              )}
            </MoreMenu>
          </div>
        </div>
      </div>
      {m.needsComputer && (
        <div className="mh__note">
          <span className="ac-iconline">
            <Icon name="computer" size={14} />
            <span>{m.role === "owner" ? t("missions.pinned.pickComputer") : t("missions.pinned.waitsComputer")}</span>
          </span>
          {m.role === "owner" && <PickComputer mission={m} />}
        </div>
      )}
      <ShareMissionDialog mission={m} open={dialog === "share"} onOpenChange={(o) => setDialog(o ? "share" : null)} />
      {m.canManage && (
        <CloseMissionDialog mission={m} open={dialog === "close"} onOpenChange={(o) => setDialog(o ? "close" : null)} />
      )}
      {dialog === "sessions" && <SessionsDialog mission={m} tasks={sessions} onClose={() => setDialog(null)} />}
      <MissionSettingsDialog
        mission={m}
        open={dialog === "settings"}
        onOpenChange={(o) => setDialog(o ? "settings" : null)}
      />
    </header>
  );
}

/** Handed over without a computer: its new owner points it at one they paired. */
function PickComputer({ mission }: { mission: Mission }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const cloud = useComputerEdition(org.id) === "cloud";
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const machines = useMachines(org.id);
  const connect = useConnectAi();
  const mine = (machines.data ?? []).filter((x) => x.pairedBy?.id === me.user.id && x.execAllowed);
  if (!machines.data) return null;
  if (mine.length === 0) {
    if (!cloud && connect && can(org, "pair_computers"))
      return (
        <Button size="sm" icon="plus" onClick={connect.pairComputer}>
          {t("missions.new.connect")}
        </Button>
      );
    return (
      <span>
        {cloud
          ? t("missions.waitingCloud", {
              computer: t(modeKey(org, "computerSetup.titleInSentence"), { org: org.name }),
            })
          : t("missions.pinned.noComputers")}
      </span>
    );
  }
  return (
    <Menu
      align="end"
      label={t("missions.pinned.chooseComputer")}
      trigger={
        <Button size="sm" icon="computer">
          {t("missions.pinned.chooseComputer")}
        </Button>
      }
    >
      {mine.map((x) => (
        <MenuItem
          key={x.id}
          icon="computer"
          description={x.online ? t("missions.online") : t("missions.offline")}
          onSelect={() =>
            void api.missions
              .setMachine(org.id, mission.id, x.id)
              .then((out) => {
                cacheMission(qc, org.id, out);
                toast.show(t("missions.toast.computer", { name: x.name }));
              })
              .catch((error) => toast.show(errorText(t, error), "error"))
          }
        >
          {x.name}
        </MenuItem>
      ))}
    </Menu>
  );
}

/**
 * The composer's note for someone who sees a mission and takes no part: they
 * can read, and ask its owner to join ("Pedir para participar"; then
 * "Pedido enviado" until someone answers). Nothing is posted in the thread.
 */
export function MissionJoinNote({ mission }: { mission: Mission }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const ask = useRequestJoin(org.id, mission.id);
  const sent = mission.joinRequested || ask.isSuccess;
  return (
    <span className="mi-join">
      <span>{t("missions.readOnlyNote")}</span>
      {sent ? (
        <span className="mi-pill">
          <Icon name="check" size={14} />
          {t("missions.join.sent")}
        </span>
      ) : (
        <Button
          size="sm"
          icon="members"
          loading={ask.isPending}
          onClick={() =>
            ask.mutate(undefined, {
              onSuccess: () => toast.show(t("missions.join.sentToast")),
              onError: (error) => toast.show(errorText(t, error), "error"),
            })
          }
        >
          {t("missions.join.ask")}
        </Button>
      )}
    </span>
  );
}
