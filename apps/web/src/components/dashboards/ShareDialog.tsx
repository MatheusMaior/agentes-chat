import type { AccessLevel, BoardShare, DashboardSummary } from "@agenteschat/client";
import {
  boardAudienceOf,
  boardShareOf,
  roleShareLevel,
  useRoles,
  useShareDashboard,
  withRoleShare,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  type AccessBase,
  AccessDialog,
  type AccessLevel as AccessOption,
  type AccessSubject,
  Button,
  HintLine,
  Icon,
  RoleMark,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { copyText } from "@/lib/context-menu";
import { publicOrigin } from "@/lib/public-origin";
import { useToast } from "@/lib/toast";
import { roleNames, useCustomRoles } from "./parts";

/** A board's own address, for "Copy link". */
export const dashboardUrl = (orgId: string, dashboardId: string) =>
  `${publicOrigin()}/org/${orgId}/dashboards/${dashboardId}`;

/**
 * Share (ADR 0135 §8, §12), as a file's: one list with a level for each row. Always there: its owner, who always
 * edits, and the whole workspace; added: roles, each to view or edit. Only the board's owner and admins open it
 * (`canManage`). Showing a board to others needs `post`: without it only the levels it already has can be picked.
 */
export function ShareDashboardDialog({
  board,
  open,
  onClose,
}: {
  board: DashboardSummary;
  open: boolean;
  onClose: () => void;
}) {
  return open ? <ShareBody board={board} onClose={onClose} /> : null;
}

function ShareBody({ board, onClose }: { board: DashboardSummary; onClose: () => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const roles = useCustomRoles(org.id);
  const rolesLoaded = useRoles(org.id).isSuccess;
  const share = useShareDashboard(org.id);
  const [draft, setDraft] = useState<BoardShare>(() => boardShareOf(board));
  const mayPublish = can(org, "post");
  const level = (value: AccessLevel): AccessOption<AccessLevel> => ({ value, label: t(`share.level.${value}`) });
  const owner = board.owner;
  const mine = board.ownerUserId === me.user.id;
  const ownerName = owner?.name ?? me.user.name;
  const base: AccessBase<AccessLevel>[] = [
    ...(owner || mine
      ? [
          {
            id: "owner",
            name: mine && owner?.kind !== "agent" ? t("share.you", { name: ownerName }) : ownerName,
            lead:
              owner?.kind === "agent" ? (
                <AgentAvatar agentId={owner.id} name={ownerName} size="sm" />
              ) : (
                <PersonAvatar id={owner?.id ?? me.user.id} name={ownerName} size="sm" />
              ),
            level: "edit" as const,
            levels: [level("edit")],
            onChange: () => {},
          },
        ]
      : []),
    {
      id: "workspace",
      name: t(modeKey(org, "share.everyone")),
      detail: t(modeKey(org, "share.everyoneText")),
      lead: <Icon name="audienceEveryone" size={20} />,
      level: draft.everyone,
      levels:
        mayPublish || board.audience === "workspace" ? [level("none"), level("view"), level("edit")] : [level("none")],
      onChange: (everyone) => setDraft((d) => ({ ...d, everyone })),
    },
  ];
  const subjects: AccessSubject[] = roles.map((r) => ({
    id: r.id,
    name: r.name,
    detail: t("dashboards.audience.people", { count: r.people }),
    lead: <RoleMark color={r.color} icon={r.icon} size={24} />,
  }));
  const save = () => {
    // Who sees it changes at once and the dialog closes; the answer is said in a toast, a refusal puts it back (the
    // call's own promise: this dialog is gone by then).
    void share
      .mutateAsync({
        dashboardId: board.id,
        ...boardAudienceOf(draft, rolesLoaded ? roles.map((r) => r.id) : undefined),
      })
      .then(
        (saved) =>
          toast.show(
            saved.audience === "workspace"
              ? t("dashboards.share.nowWorkspace", { title: saved.title })
              : saved.audience === "private"
                ? t("dashboards.share.nowPrivate", { title: saved.title })
                : t("dashboards.share.nowRoles", { title: saved.title, roles: roleNames(roles, saved.roleIds) }),
          ),
        (error: unknown) => toast.show(errorText(t, error), "error"),
      );
    onClose();
  };
  return (
    <AccessDialog<AccessLevel>
      title={t("share.title", { name: board.title })}
      note={
        <HintLine name={t("common.about", { label: t("dashboards.audience.label") })} hint={t("widgets.exposure")}>
          {t("widgets.exposureShort")}
        </HintLine>
      }
      base={base}
      subjects={subjects}
      levelsFor={() =>
        !mayPublish && board.audience === "private"
          ? []
          : draft.everyone === "view"
            ? [level("edit")]
            : [level("view"), level("edit")]
      }
      levelOf={({ id }) => roleShareLevel(draft, id)}
      onLevelChange={({ id }, value) => setDraft((d) => withRoleShare(d, id, value ?? "none"))}
      labels={{
        add: t("dashboards.share.addRole"),
        addList: t("dashboards.share.addRole"),
        addSearch: t("aiHub.detail.searchRoles"),
        removeOf: (name) => t("share.remove", { name }),
        levelOf: (name) => t("share.levelOf", { name }),
        close: t("common.close"),
        cancel: t("common.cancel"),
        save: t("common.save"),
      }}
      footerStart={
        <Button
          icon="link"
          onClick={() => void copyText(dashboardUrl(org.id, board.id), () => toast.show(t("share.copied")))}
        >
          {t("share.copyLink")}
        </Button>
      }
      afterList={
        // The rows say it all but this: admins edit whatever board they see, every one that isn't its owner's alone.
        draft.everyone !== "edit" && boardAudienceOf(draft).audience !== "private" ? (
          <p className="ac-access__note">{t("dashboards.share.admins")}</p>
        ) : undefined
      }
      saving={share.isPending}
      onSave={save}
      onClose={onClose}
    />
  );
}
