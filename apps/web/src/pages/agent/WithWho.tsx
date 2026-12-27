import type { Routine } from "@agenteschat/client";
import { useAgentDetail, useRoutines } from "@agenteschat/client";
import { audienceSummary, editorsMode, editorsOf, editorsSummary, modeOf } from "@agenteschat/client/lib/audience";
import { upcomingAt } from "@agenteschat/client/lib/format";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { zoneOf } from "@agenteschat/client/lib/routines";
import {
  Avatar,
  Button,
  Card,
  codeAndBold,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  RoleMark,
  SettingRow,
  SettingRows,
  Switch,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { usePersonalView } from "@/hooks/usePersonalView";
import { isDoneOnce, useRoutineControls, useWhen } from "@/pages/RoutinesPage";
import { CardHead, useAgentEdit } from "./context";
import { EditDialog } from "./EditDialog";
import { AudienceEditor, ChannelsEditor, EditorsEditor, OwnerEditor } from "./SettingsTab";

type WithWhoDialog = "owner" | "audience" | "editors" | "channels" | "routines";

/**
 * Overview › Com quem: who answers for it, who talks to it, who edits how it works, its channels and its routines. A
 * row says the value and opens the same editor the Settings tab has, which edits the draft and saves with the dialog's
 * Save (or the page's save bar). Who can't change a value reads it there.
 */
export function WithWho() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const { agent, g, saved } = useAgentEdit();
  const detail = useAgentDetail(org.id, agent.id);
  const routines = useRoutines(org.id);
  const { solo } = usePersonalView();
  const [open, setOpen] = useState<WithWhoDialog | null>(null);

  const owner = agent.ownerUserId ? dir.memberById.get(agent.ownerUserId) : undefined;
  // Or the role that answers for it, whoever holds it at the time (ADR 0085, addendum of 2026-11-21).
  const ownerRole = agent.ownerRoleId ? dir.roleById.get(agent.ownerRoleId) : undefined;
  // Alone in a personal workspace, being its owner and who talks to it say nothing new while they hold what they hold
  // there (the person's, everyone or only them): Settings keeps both, and a list of people always shows (ADR 0159).
  const ownerShown = !(solo && agent.ownerUserId === me.user.id);
  const audienceShown = !solo || modeOf(agent) === "people";
  // Who edits how it works (ADR 0085 addendum of 2026-11-17), the same way: alone, only once it names someone. Nobody
  // edits how the right hand works (ADR 0137).
  const editorsShown = !isRightHand(agent) && (!solo || editorsMode(editorsOf(agent)) === "people");
  const channels = (detail.data?.channels ?? []).filter((c) => saved.channels?.includes(c.id) ?? true);
  // A one-off that already fired and finished is past: Routines keeps it under its done ones.
  const mine = (routines.data ?? []).filter((r) => r.agentId === agent.id && !isDoneOnce(r));
  const next = mine
    .flatMap((r) => (r.nextRunAt ? [{ at: r.nextRunAt, zone: zoneOf(r) }] : []))
    .sort((a, b) => a.at.localeCompare(b.at))
    .at(0);
  const nextLine = next
    ? t("agentPage.overview.nextRun", { when: upcomingAt(t, locale, next.at, undefined, next.zone) })
    : // One that waits for an event (a PR, an email) has no next time and isn't paused.
      mine.some((r) => r.active)
      ? null
      : t("agentPage.overview.paused");

  const ownerValue = ownerRole ? (
    <>
      <RoleMark color={ownerRole.color} icon={ownerRole.icon} size={18} />
      {`${ownerRole.name} · ${t("audience.roleMembers", { count: ownerRole.people })}`}
    </>
  ) : owner ? (
    <>
      <Avatar kind="person" size="xs" name={owner.name} imageUrl={owner.image} />
      {owner.userId === me.user.id ? t("newAgent.you", { name: owner.name }) : owner.name}
    </>
  ) : (
    t("newAgent.noOwnerOption")
  );

  return (
    <Card as="section" className="agp-card" aria-labelledby="ov-with">
      <CardHead id="ov-with" icon="members" title={t("agentPage.ficha.with", g)} />
      <SettingRows>
        {ownerShown && (
          <SettingRow id="agent-owner" title={t("newAgent.owner")} value={ownerValue} onOpen={() => setOpen("owner")} />
        )}
        {audienceShown && (
          <SettingRow
            id="agent-audience"
            title={t("audience.section")}
            value={audienceSummary(t, agent, (id) => dir.memberById.get(id)?.name, dir.roleName, org)}
            onOpen={() => setOpen("audience")}
          />
        )}
        {editorsShown && (
          <SettingRow
            id="agent-editors"
            title={t("editors.section")}
            value={editorsSummary(t, agent, (id) => dir.memberById.get(id)?.name, dir.roleName)}
            onOpen={() => setOpen("editors")}
          />
        )}
        <SettingRow
          id="agent-channels"
          title={t("newAgent.channels")}
          value={
            channels.length ? channels.map((c) => `#${c.name}`).join(", ") : detail.data ? t("agentPage.none") : ""
          }
          onOpen={() => setOpen("channels")}
        />
        {mine.length > 0 && (
          <SettingRow
            id="agent-routines"
            title={t("agentPage.overview.routines")}
            value={[mine.map((r) => r.name).join(", "), nextLine].filter(Boolean).join(" · ")}
            onOpen={() => setOpen("routines")}
          />
        )}
      </SettingRows>

      <EditDialog
        open={open === "owner"}
        onClose={() => setOpen(null)}
        title={t("newAgent.owner")}
        fields={["owner"]}
        // Choosing an owner who was in the lists takes them out of them (OwnerEditor): Cancel puts them all back.
        reverts={["owner", "audience", "editors"]}
      >
        <OwnerEditor />
      </EditDialog>
      <EditDialog
        open={open === "audience"}
        onClose={() => setOpen(null)}
        title={t("audience.title", g)}
        fields={["audience"]}
      >
        <AudienceEditor />
      </EditDialog>
      <EditDialog
        open={open === "editors"}
        onClose={() => setOpen(null)}
        title={t("editors.title", g)}
        fields={["editors"]}
      >
        <EditorsEditor note />
      </EditDialog>
      <EditDialog
        open={open === "channels"}
        onClose={() => setOpen(null)}
        title={t("newAgent.channels")}
        fields={["channels"]}
      >
        <ChannelsEditor />
      </EditDialog>
      <Dialog
        open={open === "routines"}
        onOpenChange={(o) => !o && setOpen(null)}
        title={t("agentPage.overview.routines")}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          <ul className="agp-list">
            {mine.map((r) => (
              <RoutineLine key={r.id} routine={r} onGo={() => setOpen(null)} />
            ))}
          </ul>
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => setOpen(null)}>{t("common.close")}</Button>
        </DialogFooter>
      </Dialog>
    </Card>
  );
}

/** One of its routines: when it runs next, a switch for who may pause it, a link to its page. */
function RoutineLine({ routine: r, onGo }: { routine: Routine; onGo: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const controls = useRoutineControls(r);
  const when = useWhen();
  return (
    <li className="agp-li ac-faceline">
      <span className="agp-ib">
        <Icon name="routines" size={14} />
      </span>
      <span className="agp-li__t">
        <Link
          className="ac-captop agp-li__link"
          to="/org/$orgId/routines"
          params={{ orgId: org.id }}
          search={{ open: r.id }}
          onClick={onGo}
        >
          {r.name}
        </Link>
        <span>
          {r.nextRunAt
            ? t("agentPage.overview.nextRun", {
                when: upcomingAt(t, i18n.language, r.nextRunAt, undefined, zoneOf(r)),
              })
            : // On and waiting for its event (a PR, an email): what starts it, never "paused".
              r.active
              ? codeAndBold(when(r))
              : t("agentPage.overview.paused")}
        </span>
      </span>
      {r.canManage && (
        <span className="agp-li__tail ac-captop">
          <Switch
            checked={r.active}
            onCheckedChange={(on) => controls.setActive(on)}
            aria-label={t(r.active ? "routines.pause" : "routines.resume")}
          />
        </span>
      )}
      {controls.pauseDialog}
    </li>
  );
}
