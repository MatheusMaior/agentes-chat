import type { Dashboard, HomeTile } from "@agenteschat/client";
import { frozenBoard, homeDashboardPicker, useHomeBoard, useSetHomeDashboard } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Button, Icon, Select } from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useDefaultDashboardAction } from "@/components/dashboards/DefaultDashboard";
import { NewWidgetDialog } from "@/components/dashboards/NewWidgetDialog";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useOpenParam } from "@/lib/open-param";
import { useToast } from "@/lib/toast";
import { BoardActions } from "./parts";
import { type MuralTile, WidgetBoard } from "./WidgetBoard";
import { WidgetPanel } from "./WidgetPanel";
import "./widgets.css";

/** Where Home's fixed tiles start, until the person's home board has come (ADR 0135 §9). */
const DEFAULT_TILES: HomeTile[] = [
  { key: "waiting", position: 0, w: 4, h: 3 },
  { key: "working", position: 3, w: 4, h: 3 },
];

/**
 * What Início's mural shows and who may change it (ADR 0135 §9, §18): the person's home board, or the board chosen for
 * Início with the home's fixed tiles among its widgets; Organize, and the new widget's dialog. Início's page header
 * holds its actions (`HomeMuralActions`), the mural its grid (`HomeMural`): one title on the page, the greeting.
 */
export function useHomeMural(orgId: string) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const home = useHomeBoard(orgId);
  const [arrangingId, setArrangingId] = useState<string | null>(null);
  // A live change to the workspace default must not move a widget draft to a different dashboard.
  const [addingTo, setAddingTo] = useState<string | null | undefined>();
  const own = withTiles(frozenBoard(home.own ?? placeholder(orgId), org));
  const chosen = home.chosen && frozenBoard(home.chosen, org);
  const ownEditable = own.canEdit;
  return {
    home,
    own,
    chosen,
    ownEditable,
    editable: !!home.board && ownEditable,
    /** The region's name, for whoever reads it aloud: "My Home", or the chosen board's title. */
    title: home.chosenId ? (chosen?.title ?? home.chosenTitle ?? "") : t("widgets.home"),
    arranging: !!home.board && arrangingId === home.board.id,
    setArranging: (arranging: boolean) => setArrangingId(arranging ? (home.board?.id ?? null) : null),
    addingTo,
    setAddingTo,
  };
}

export type HomeMuralState = ReturnType<typeof useHomeMural>;

/** Switch in place. The full list (including New dashboard) stays reachable even on a workspace's first visit. */
export function HomeMuralActions({ orgId, mural }: { orgId: string; mural: HomeMuralState }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const choose = useSetHomeDashboard(orgId);
  const { list, chosenId } = mural.home;
  const picker = list && list.dashboards.length > 0 ? homeDashboardPicker(t, list) : null;
  const workspaceDefault = useDefaultDashboardAction(
    list?.dashboards.find((b) => b.id === chosenId),
    list,
  );
  return (
    <>
      {picker && (
        <Select
          size="sm"
          align="end"
          className="home-board-picker"
          aria-label={t("dashboards.switch")}
          disabled={choose.isPending}
          value={picker.value}
          renderValue={() => picker.title}
          options={[
            ...picker.options,
            ...(workspaceDefault
              ? [
                  {
                    value: "set-default",
                    label: workspaceDefault.label,
                    action: true,
                    leading: <Icon name="globe" size={16} />,
                  },
                ]
              : []),
            {
              value: "all",
              label: t("dashboards.seeAllBoards"),
              action: true,
              leading: <Icon name="grid" size={16} />,
            },
          ]}
          onValueChange={(value) => {
            if (value === "all") {
              void navigate({ to: "/org/$orgId/dashboards", params: { orgId } });
              return;
            }
            if (value === "set-default") return workspaceDefault?.ask();
            mural.setArranging(false);
            choose.mutate(value === "home" ? null : value, {
              onError: (error) => toast.show(errorText(t, error), "error"),
            });
          }}
        />
      )}
      {workspaceDefault?.dialog}
      {mural.editable && (
        <BoardActions
          arranging={mural.arranging}
          onArrange={() => mural.setArranging(!mural.arranging)}
          onAdd={!mural.chosen || mural.chosen.canEdit ? () => mural.setAddingTo(chosenId) : undefined}
        />
      )}
      {!picker && (
        <Button asChild size="sm">
          <Link to="/org/$orgId/dashboards" params={{ orgId }}>
            {t("dashboards.title")}
          </Link>
        </Button>
      )}
    </>
  );
}

/**
 * Home as a mural (ADR 0135, on ADR 0108): "Waiting on you" and "Working now" are fixed tiles of the person's home
 * board, among their widgets, in its 4 columns, under no title of its own (the page's greeting is Início's one).
 * "Organize" (in the page header) drags and resizes; "+ Widget" asks an agent for a widget or pins a chart from the
 * chat; a widget opens in its side panel (`?widget=<id>`). With a board chosen for Início ("Use on Home", ADR 0135
 * §18) its widgets follow the fixed tiles; "+" and Organize change that board, when the person edits it.
 */
export function HomeMural({
  orgId,
  mural,
  waiting,
  working,
}: {
  orgId: string;
  mural: HomeMuralState;
  waiting: MuralTile;
  working: MuralTile;
}) {
  const { home, own, chosen, ownEditable, title, arranging, addingTo, setAddingTo } = mural;
  const [widgetId, setWidgetId] = useOpenParam("widget");
  // While a chosen board loads, only the own home's fixed tiles; its widgets stay in "My Home".
  const tilesBoard = !home.board ? { ...own, widgets: [] } : own;
  const tiles = { waiting, working };
  return (
    <section className="home-sec home-mural" aria-label={title}>
      {home.error ? (
        <ErrorState error={home.error} onRetry={() => void home.refetch()} />
      ) : (
        home.loading && <LoadingCards count={1} />
      )}
      {/* One grid: the fixed tiles among the widgets of what Início shows, so either moves anywhere in it. */}
      {chosen ? (
        <WidgetBoard
          key={chosen.id}
          orgId={orgId}
          board={chosen}
          arranging={arranging && (chosen.canEdit || ownEditable)}
          tiles={tiles}
          homeTiles={{ boardId: own.id, tiles: own.tiles }}
          onOpen={(id) => setWidgetId(id)}
          openId={widgetId}
        />
      ) : (
        <WidgetBoard
          orgId={orgId}
          board={tilesBoard}
          arranging={arranging && ownEditable}
          tiles={tiles}
          onOpen={(id) => setWidgetId(id)}
          openId={widgetId}
        />
      )}
      <WidgetPanel
        orgId={orgId}
        widgetId={widgetId}
        onClose={() => setWidgetId(null)}
        onArrange={(chosen ?? own).widgets.some((w) => w.id === widgetId) ? () => mural.setArranging(true) : undefined}
      />
      <NewWidgetDialog
        orgId={orgId}
        open={addingTo !== undefined}
        onClose={() => setAddingTo(undefined)}
        dashboardId={addingTo ?? null}
      />
    </section>
  );
}

/** A home board always has both fixed tiles: one it lacks takes its default place. */
function withTiles(board: Dashboard): Dashboard {
  const missing = DEFAULT_TILES.filter((d) => !board.tiles.some((x) => x.key === d.key));
  return missing.length ? { ...board, tiles: [...board.tiles, ...missing] } : board;
}

/** The home board before it has come: only its fixed tiles, nothing to edit yet. */
function placeholder(orgId: string): Dashboard {
  const at = new Date(0).toISOString();
  return {
    id: `home:${orgId}`,
    kind: "home",
    title: "",
    about: "",
    audience: "private",
    roleIds: [],
    editPolicy: "owner",
    pinned: false,
    position: 0,
    owner: null,
    ownerUserId: null,
    mine: true,
    widgetCount: 0,
    thumbs: [],
    viewerCount: 1,
    canEdit: false,
    canManage: false,
    proposal: null,
    createdAt: at,
    updatedAt: at,
    widgets: [],
    tiles: DEFAULT_TILES,
  };
}
