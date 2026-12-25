import type { Dashboard } from "@agenteschat/client";
import {
  frozenBoard,
  useDashboard,
  useDashboards,
  useDeleteDashboard,
  useSetHomeDashboard,
  useUpdateDashboard,
} from "@agenteschat/client";
import { errorCode, errorText } from "@agenteschat/client/lib/errors";
import { newName } from "@agenteschat/client/lib/format";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  Icon,
  Input,
  Locked,
  MenuItem,
  MenuSeparator,
  MoreMenu,
  PageHeader,
  Textarea,
} from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDefaultDashboardAction } from "@/components/dashboards/DefaultDashboard";
import { NewWidgetDialog } from "@/components/dashboards/NewWidgetDialog";
import { ProposalBanner } from "@/components/dashboards/ProposalBanner";
import { useBoardInfo } from "@/components/dashboards/parts";
import { ShareDashboardDialog } from "@/components/dashboards/ShareDialog";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { BoardActions } from "@/components/widgets/parts";
import { WidgetBoard } from "@/components/widgets/WidgetBoard";
import { WidgetPanel } from "@/components/widgets/WidgetPanel";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";
import { useOpenParam } from "@/lib/open-param";
import { usePageTitle } from "@/lib/page-title";
import { useToast } from "@/lib/toast";
import "./dashboards.css";

/**
 * One board (ADR 0135 §14): back to Dashboards, its title with Share and "+" (Organize in its ⋯), a line with who sees it, who
 * made it, how many widgets and when it was updated, an agent's request to publish it, then its widgets (the
 * 4-column grid, Organize to drag and resize) or an empty state. `?widget=<id>` opens a widget's side panel, so a
 * notification or a link opens it. A home board belongs on Home, unless Início shows another board ("Use on Home",
 * ADR 0135 §18): then it is a page like this one, its menu bringing Início back to it.
 */
export function DashboardPage({ dashboardId }: { dashboardId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const query = useDashboard(org.id, dashboardId);
  const [widgetId, setWidgetId] = useOpenParam("widget");
  const board = query.data;
  usePageTitle([board && (board.kind === "home" ? t("dashboards.home") : board.title), t("dashboards.title")]);
  const list = useDashboards(org.id);
  // A person's home board is their Home page: its widgets open there, unless Início shows another board (ADR 0135
  // §18); then "My Home" is a page like any board's.
  const homeElsewhere = Boolean(list.data?.homeDashboardId);
  const redirectHome = board?.kind === "home" && list.data !== undefined && !homeElsewhere;
  useEffect(() => {
    if (!redirectHome) return;
    void navigate({
      to: "/org/$orgId/home",
      params: { orgId: org.id },
      search: (widgetId ? { widget: widgetId } : {}) as never,
      replace: true,
    });
  }, [redirectHome, navigate, org.id, widgetId]);
  if (query.isLoading)
    return (
      <div className="page page--list dashboards">
        <LoadingCards count={3} />
      </div>
    );
  if (!board) {
    const missing = ["dashboard.not_found", "dashboard.forbidden"].includes(errorCode(query.error) ?? "");
    return (
      <div className="page page--list dashboards">
        <BackCrumb />
        {missing ? (
          <EmptyState icon="grid" size="page" title={t("dashboards.errors.notFound")} />
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        )}
      </div>
    );
  }
  if (board.kind === "home" && !homeElsewhere) return null;
  return <Board board={frozenBoard(board, org)} widgetId={widgetId} onWidget={setWidgetId} />;
}

function BackCrumb() {
  const { t } = useTranslation();
  const { org } = useOrg();
  return (
    <Link to="/org/$orgId/dashboards" params={{ orgId: org.id }} className="db-crumb">
      <Icon name="chevronLeft" size={16} />
      {t("dashboards.back")}
    </Link>
  );
}

function Board({
  board,
  widgetId,
  onWidget,
}: {
  board: Dashboard;
  widgetId: string | null;
  onWidget: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const [arranging, setArranging] = useState(false);
  const [adding, setAdding] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const update = useUpdateDashboard(org.id);
  const toast = useToast();
  const count = board.widgets.length;
  const info = useBoardInfo(board, count);
  const empty = count === 0;
  // The empty state's agent: who made the board when an agent did, else the first one.
  const artAgent = dir.anyAgent(board.owner?.kind === "agent" ? board.owner.id : (dir.agents[0]?.id ?? ""));
  const setPinned = (pinned: boolean) =>
    update.mutate({ dashboardId: board.id, pinned }, { onError: (error) => toast.show(errorText(t, error), "error") });
  // "Use on Home" (ADR 0135 §18): anyone who sees the board may show it on their own Início; on "My Home" it
  // brings Início back to it.
  const isHome = board.kind === "home";
  const title = isHome ? t("dashboards.home") : board.title;
  const list = useDashboards(org.id);
  const setHome = useSetHomeDashboard(org.id);
  const workspaceDefault = useDefaultDashboardAction(board, list.data);
  const onHome = isHome ? !list.data?.homeDashboardId : list.data?.homeDashboardId === board.id;
  const toggleHome = () =>
    setHome.mutate(onHome || isHome ? null : board.id, {
      onSuccess: () => {
        if (!onHome) toast.show(t("dashboards.onHomeDone"));
      },
      onError: (error) => toast.show(errorText(t, error), "error"),
    });
  return (
    <div className="page page--list dashboards db-page">
      <div className="db-head">
        <BackCrumb />
        <PageHeader
          title={title}
          hint={info}
          {...(board.about ? { meta: board.about } : {})}
          actions={
            <>
              {board.canManage && !isHome && (
                <Button
                  size="sm"
                  icon={board.audience === "workspace" ? "globe" : "lock"}
                  onClick={() => setSharing(true)}
                >
                  {t("dashboards.share.action")}
                </Button>
              )}
              {/* Empty, the board's own "Add widget" is the one way in. */}
              {board.canEdit && !empty && (
                <BoardActions arranging={arranging} onDone={() => setArranging(false)} onAdd={() => setAdding(true)} />
              )}
              <MoreMenu label={t("widgets.menu.label")}>
                {board.canEdit && !empty && !arranging && (
                  <MenuItem icon="grid" onSelect={() => setArranging(true)}>
                    {t("widgets.organize.start")}
                  </MenuItem>
                )}
                {!(isHome && onHome) && (
                  <MenuItem icon="home" onSelect={toggleHome}>
                    {onHome ? t("dashboards.stopOnHome") : t("dashboards.useOnHome")}
                  </MenuItem>
                )}
                {workspaceDefault && (
                  <MenuItem icon="globe" onSelect={workspaceDefault.ask}>
                    {workspaceDefault.label}
                  </MenuItem>
                )}
                {board.canEdit && !isHome && (
                  <MenuItem icon="edit" onSelect={() => setRenaming(true)}>
                    {t("dashboards.rename")}
                  </MenuItem>
                )}
                {board.canManage && !isHome && (
                  <MenuItem icon="pin" onSelect={() => setPinned(!board.pinned)}>
                    {board.pinned ? t("dashboards.unpin") : t("dashboards.pinTop")}
                  </MenuItem>
                )}
                {board.canManage && !isHome && <MenuSeparator />}
                {board.canManage && !isHome && (
                  <MenuItem icon="trash" danger onSelect={() => setDeleting(true)}>
                    {t("dashboards.delete.action")}
                  </MenuItem>
                )}
              </MoreMenu>
            </>
          }
        />
      </div>
      <ProposalBanner board={board} />
      {empty ? (
        <EmptyState
          size="page"
          agent={lookOf(artAgent) ?? true}
          title={t("dashboards.empty.title")}
          actions={
            board.canEdit && (
              <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>
                {t("widgets.add.label")}
              </Button>
            )
          }
        >
          {t(board.canEdit ? "dashboards.empty.text" : "dashboards.empty.viewer")}
        </EmptyState>
      ) : (
        <WidgetBoard
          orgId={org.id}
          board={board}
          arranging={arranging}
          onOpen={(id) => onWidget(id)}
          openId={widgetId}
        />
      )}
      <WidgetPanel
        orgId={org.id}
        widgetId={widgetId}
        onClose={() => onWidget(null)}
        onArrange={board.canEdit && board.widgets.some((w) => w.id === widgetId) ? () => setArranging(true) : undefined}
      />
      <NewWidgetDialog
        orgId={org.id}
        open={adding}
        onClose={() => setAdding(false)}
        dashboardId={isHome ? null : board.id}
      />
      <ShareDashboardDialog board={board} open={sharing} onClose={() => setSharing(false)} />
      {workspaceDefault?.dialog}
      <RenameDialog board={board} open={renaming} onClose={() => setRenaming(false)} />
      <DeleteDialog board={board} open={deleting} onClose={() => setDeleting(false)} />
    </div>
  );
}

/** Rename: the board's title and what it is for. */
function RenameDialog({ board, open, onClose }: { board: Dashboard; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("dashboards.rename")}
      closeLabel={t("common.close")}
      size="sm"
    >
      {open && <RenameBody board={board} onClose={onClose} />}
    </Dialog>
  );
}

function RenameBody({ board, onClose }: { board: Dashboard; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const update = useUpdateDashboard(org.id);
  const [title, setTitle] = useState(board.title);
  const [about, setAbout] = useState(board.about);
  const ready = title.trim() !== "" && (newName(title, board.title) !== null || about.trim() !== board.about.trim());
  return (
    <form
      className="db-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        // The new name shows at once and the dialog closes; a refusal puts the old one back and says why (the call's
        // own promise: this form is gone by then).
        void update
          .mutateAsync({ dashboardId: board.id, title: title.trim(), about: about.trim() })
          .catch((error: unknown) => toast.show(errorText(t, error), "error"));
        onClose();
      }}
    >
      <Locked when={update.isPending}>
        <DialogBody className="db-dialog__body">
          <Field label={t("dashboards.create.name")}>
            <Input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label={t("dashboards.about")}>
            <Textarea
              rows={2}
              value={about}
              maxLength={280}
              placeholder={t("dashboards.aboutPlaceholder")}
              onChange={(e) => setAbout(e.target.value)}
            />
          </Field>
        </DialogBody>
      </Locked>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={!ready} loading={update.isPending}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Delete: the board, its widgets and their routines (ADR 0135 §8: its owner and admins). */
function DeleteDialog({ board, open, onClose }: { board: Dashboard; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const toast = useToast();
  const remove = useDeleteDashboard(org.id);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("dashboards.delete.title", { title: board.title })}
      description={t("common.joinSentences", { a: t("dashboards.delete.text"), b: t("common.cantUndo") })}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button
          variant="danger"
          loading={remove.isPending}
          onClick={() => {
            // Gone from the list at once, and the page with it; a refusal puts it back there and says why (the call's
            // own promise: this page is gone by then).
            void remove.mutateAsync(board.id).then(
              () => toast.show(t("dashboards.delete.done", { title: board.title })),
              (error: unknown) => toast.show(errorText(t, error), "error"),
            );
            onClose();
            void navigate({ to: "/org/$orgId/dashboards", params: { orgId: org.id } });
          }}
        >
          {t("dashboards.delete.confirm")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
