import type { WidgetDetail, WidgetSchedule, WidgetUpdate } from "@agenteschat/client";
import {
  useAskWidgetChange,
  useBuildOnceAi,
  useRefreshWidget,
  useUpdateWidget,
  useWidget,
  widgetCardStatus,
  widgetPressText,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { upcomingAt, whenAt } from "@agenteschat/client/lib/format";
import { plainInline } from "@agenteschat/client/lib/markdown";
import {
  Button,
  Composer,
  Dialog,
  DialogBody,
  Icon,
  InlineName,
  Input,
  Locked,
  MenuItem,
  MenuSeparator,
  MoreMenu,
  Select,
  Spinner,
  Switch,
  WidgetCard,
} from "@agenteschat/ui";
import { widgetBoardGround } from "@agenteschat/ui/widgets/look";
import { WIDGET_SCHEDULES } from "@agenteschat/ui/widgets/spec";
import type { TFunction } from "i18next";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useSent } from "@/components/EditInPlace";
import { useOrg } from "@/components/org-context";
import { useNow } from "@/hooks/useNow";
import { useToast } from "@/lib/toast";
import { AllowWidgetDialog } from "./AllowWidgetDialog";
import { EditWidgetDialog } from "./EditWidgetDialog";
import { failureText, OPEN_WIDGET_SIZE, useWidgetAgent, useWidgetCardParts, widgetTitle } from "./parts";
import { RemoveWidgetDialog } from "./RemoveWidgetDialog";
import { useWidgetMode, WidgetModePicker } from "./WidgetMode";
import "./widgets.css";

/**
 * A widget's side panel (ADR 0135): the widget big, how it updates (its schedule and next run, its alert, what its
 * agent reads), Ask for a change and its latest updates. The title bar keeps Edit and the menu in reach while
 * the history scrolls. Opened from a board (`?widget=<id>`), a notification or a push.
 */
export function WidgetPanel({
  orgId,
  widgetId,
  onClose,
  onArrange,
}: {
  orgId: string;
  widgetId: string | null;
  onArrange?: (() => void) | undefined;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const query = useWidget(orgId, widgetId);
  const { org } = useOrg();
  const data = widgetId ? query.data : undefined;
  const widget = data?.canEdit && (org.deletion || data.draft) ? { ...data, canEdit: false } : data;
  const { name } = useWidgetAgent(widget?.agentId ?? "");
  const toast = useToast();
  const update = useUpdateWidget(orgId);
  const gone = query.isError && widgetId !== null;
  // Renaming: the field's text while it is open, then what was sent until the widget comes back with it.
  const [naming, setNaming] = useState<string | null>(null);
  const sent = useSent<string>(widget?.title ?? "");
  const shown = widget ? (sent.pending ?? widgetTitle(t, widget)) : gone ? t("dashboards.errors.widgetNotFound") : "";
  const startNaming = () => {
    if (!widget?.canEdit) return;
    // A widget its agent hasn't named yet starts empty, not with the name it shows meanwhile.
    setNaming(sent.pending ?? (widgetTitle(t, widget) === widget.title ? widget.title : ""));
  };
  const saveName = (next: string) => {
    if (!widget || next === widget.title) return;
    sent.send(next);
    update.mutate(
      { widgetId: widget.id, title: next },
      {
        onError: (e) => {
          sent.clear();
          toast.show(errorText(t, e, i18n.language), "error");
        },
      },
    );
  };
  const title: ReactNode =
    naming !== null ? (
      <InlineName
        className="wd__title-input"
        value={naming}
        maxLength={80}
        aria-label={t("widgets.panel.titleLabel")}
        onSave={saveName}
        onDone={() => setNaming(null)}
      />
    ) : widget?.canEdit ? (
      // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a pointer shortcut; the menu also offers Rename by keyboard
      <span className="wd__title" onClick={startNaming}>
        {shown}
      </span>
    ) : (
      shown
    );
  return (
    <Dialog
      open={widgetId !== null}
      onOpenChange={(open) => !open && onClose()}
      title={title}
      // Esc while renaming cancels the name, not the panel.
      onEscapeKeyDown={(e) => {
        if (naming !== null) e.preventDefault();
      }}
      description={
        widget
          ? widget.dashboard.kind === "home" || !widget.dashboard.title
            ? t("widgets.panel.caresFor", { name })
            : t("widgets.panel.caresForOn", { name, board: widget.dashboard.title })
          : undefined
      }
      closeLabel={t("common.close")}
      size="sm"
      className="wd"
      actions={
        widget?.canEdit && naming === null ? (
          <WidgetPanelActions
            key={widget.id}
            orgId={orgId}
            widget={widget}
            onRename={startNaming}
            onClose={onClose}
            onArrange={onArrange}
          />
        ) : undefined
      }
    >
      <DialogBody className="wd__body">
        {widget ? (
          <PanelBody orgId={orgId} widget={widget} />
        ) : gone ? (
          <p className="wd__none">{t("dashboards.errors.widgetNotFound")}</p>
        ) : (
          <div className="wd__loading">
            <Spinner size={16} />
          </div>
        )}
      </DialogBody>
    </Dialog>
  );
}

/** The reading needs no footer. Only a form or a confirmation has a decision to make. */
function WidgetPanelActions({
  orgId,
  widget,
  onRename,
  onClose,
  onArrange,
}: {
  orgId: string;
  widget: WidgetDetail;
  onRename: () => void;
  onClose: () => void;
  onArrange?: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const refresh = useRefreshWidget(orgId);
  const status = widgetCardStatus(widget);
  const busy = status === "building" || status === "updating" || refresh.isPending;
  const [removing, setRemoving] = useState(false);
  const [editing, setEditing] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        icon="edit"
        aria-label={t("widgets.panel.edit")}
        onClick={() => setEditing(true)}
      >
        {t("widgets.panel.editShort")}
      </Button>
      <MoreMenu label={t("widgets.menu.label")}>
        <MenuItem
          icon="refresh"
          disabled={busy}
          onSelect={() =>
            refresh.mutate(widget.id, { onError: (e) => toast.show(errorText(t, e, i18n.language), "error") })
          }
        >
          {t("widgets.menu.refresh")}
        </MenuItem>
        <MenuItem icon="edit" onSelect={onRename}>
          {t("widgets.panel.rename")}
        </MenuItem>
        {onArrange && (
          <MenuItem
            icon="grid"
            onSelect={() => {
              onClose();
              onArrange();
            }}
          >
            {t("widgets.organize.start")}
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem icon="trash" danger onSelect={() => setRemoving(true)}>
          {t(widget.dashboard.kind === "home" ? "widgets.menu.removeHome" : "widgets.menu.removeBoard")}
        </MenuItem>
      </MoreMenu>
      {editing && <EditWidgetDialog orgId={orgId} widget={widget} onClose={() => setEditing(false)} />}
      <RemoveWidgetDialog
        orgId={orgId}
        widget={removing ? widget : null}
        boardKind={widget.dashboard.kind}
        onClose={() => setRemoving(false)}
        onRemoved={onClose}
      />
    </>
  );
}

function PanelBody({ orgId, widget }: { orgId: string; widget: WidgetDetail }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const now = useNow(60_000);
  const mode = useWidgetMode(widget.id);
  const refresh = useRefreshWidget(orgId);
  useBuildOnceAi(orgId, widget, widget.canEdit);
  const say = (e: unknown) => toast.show(errorText(t, e, i18n.language), "error");
  const [allowing, setAllowing] = useState(false);
  const { name, color, status, ...parts } = useWidgetCardParts(widget, {
    now,
    resolving: refresh.isPending,
    onResolve: widget.canEdit ? () => refresh.mutate(widget.id, { onError: say }) : undefined,
    onAllow: widget.canEdit ? () => setAllowing(true) : undefined,
  });
  return (
    <>
      <AllowWidgetDialog orgId={orgId} widget={widget} open={allowing} onClose={() => setAllowing(false)} />
      <WidgetCard
        className="wd__big"
        inPanel
        title={widgetTitle(t, widget)}
        spec={widget.spec}
        status={status}
        color={color}
        size={OPEN_WIDGET_SIZE}
        locale={i18n.language}
        {...parts}
      />
      <WidgetModePicker {...mode} ground={widgetBoardGround(widget.spec, widget.look)} />
      <HowItUpdates orgId={orgId} widget={widget} name={name} now={now} />
      {widget.canEdit && <AskChange orgId={orgId} widget={widget} name={name} />}
      <section className="wd__sec" aria-label={t("widgets.panel.history")}>
        <h3>{t("widgets.panel.history")}</h3>
        {widget.history.length === 0 ? (
          <p className="wd__none">{t("widgets.panel.noHistory")}</p>
        ) : (
          <ul className="wd__rows wd__hist">
            {widget.history.map((u) => (
              <HistoryRow key={u.id} update={u} name={name} now={now} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/** "How it updates": the schedule (changed here), its alert (changed here), what the agent reads. */
function HowItUpdates({
  orgId,
  widget,
  name,
  now,
}: {
  orgId: string;
  widget: WidgetDetail;
  name: string;
  now: number;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const update = useUpdateWidget(orgId);
  const [alerting, setAlerting] = useState(false);
  const say = (e: unknown) => toast.show(errorText(t, e, i18n.language), "error");
  const next = widget.nextRunAt ? upcomingAt(t, i18n.language, widget.nextRunAt, new Date(now)) : null;
  const alert = widget.alert;
  return (
    <section className="wd__sec" aria-label={t("widgets.panel.how")}>
      <h3>{t("widgets.panel.how")}</h3>
      <ul className="wd__rows">
        <PanelRow
          icon="routines"
          title={widget.canEdit ? t("routines.form.frequency") : t(`widgets.schedules.${widget.schedule}`)}
          sub={
            widget.schedule === "manual"
              ? null
              : next
                ? t("widgets.panel.next", { name, when: next })
                : t("widgets.panel.noRoutine")
          }
          action={
            widget.canEdit ? (
              <Select<WidgetSchedule>
                size="sm"
                align="end"
                aria-label={t("widgets.menu.schedule")}
                value={widget.schedule}
                options={WIDGET_SCHEDULES.map((s) => ({ value: s, label: t(`widgets.schedulesShort.${s}`) }))}
                onValueChange={(schedule) =>
                  schedule !== widget.schedule && update.mutate({ widgetId: widget.id, schedule }, { onError: say })
                }
              />
            ) : null
          }
        />
        <PanelRow
          icon="bell"
          title={
            alert.enabled
              ? alert.condition
                ? t("widgets.alert.line", { condition: alert.condition })
                : t("widgets.alert.lineAny")
              : t("widgets.alert.none")
          }
          sub={alert.enabled ? t("widgets.alert.where") : null}
          action={
            widget.canEdit && !alerting ? (
              <Button variant="link" onClick={() => setAlerting(true)}>
                {t("widgets.panel.changeAlert")}
              </Button>
            ) : null
          }
        >
          {alerting && (
            <AlertEdit
              initial={alert}
              saving={update.isPending}
              onCancel={() => setAlerting(false)}
              onSave={(next) => {
                // The new alert shows at once; a refusal puts the old one back and says why.
                setAlerting(false);
                update.mutate({ widgetId: widget.id, alert: next }, { onError: say });
              }}
            />
          )}
        </PanelRow>
        {widget.sources.length > 0 && (
          <PanelRow icon="plug" title={widget.sources.join(" · ")} sub={t("widgets.panel.reads", { name })} />
        )}
      </ul>
    </section>
  );
}

function PanelRow({
  icon,
  title,
  sub,
  action,
  children,
}: {
  icon: "routines" | "bell" | "plug";
  title: string;
  sub?: string | null;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li>
      <div className="wd__row">
        <span className="wd__key">
          <span className="wd__mark">
            <Icon name={icon} size={16} />
          </span>
          <span className="wd__grow">{title}</span>
        </span>
        {action}
        {sub && <small className="wd__hint">{sub}</small>}
      </div>
      {children}
    </li>
  );
}

/** The alert switch and its condition ("Alert if … "), saved together. */
function AlertEdit({
  initial,
  saving,
  onCancel,
  onSave,
}: {
  initial: { enabled: boolean; condition: string };
  saving: boolean;
  onCancel: () => void;
  onSave: (alert: { enabled: boolean; condition: string }) => void;
}) {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [condition, setCondition] = useState(initial.condition);
  const id = useId();
  return (
    <div className="wd__alert">
      <Locked when={saving}>
        <div className="wd__alert-on">
          <Switch id={`${id}-on`} checked={enabled} onCheckedChange={setEnabled} />
          <label htmlFor={`${id}-on`}>{t("widgets.alert.label")}</label>
        </div>
        {enabled && (
          <div className="wd__cond">
            <label htmlFor={`${id}-cond`}>{t("widgets.alert.condition")}</label>
            <Input
              id={`${id}-cond`}
              value={condition}
              maxLength={200}
              placeholder={t("widgets.alert.placeholder")}
              onChange={(e) => setCondition(e.target.value)}
            />
          </div>
        )}
      </Locked>
      <div className="wd__alert-acts">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          loading={saving}
          onClick={() => onSave({ enabled, condition: enabled ? condition.trim() : "" })}
        >
          {t("common.save")}
        </Button>
      </div>
    </div>
  );
}

/**
 * One update in the history: when, and what it showed, alerted, changed, or why it failed; a person's press on a
 * custom widget says who pressed what (ADR 0324 §5).
 */
function HistoryRow({ update, name, now }: { update: WidgetUpdate; name: string; now: number }) {
  const { t, i18n } = useTranslation();
  const failed = update.status === "failed";
  return (
    <li>
      <div className="wd__row">
        <time dateTime={update.at}>{whenAt(t, i18n.language, update.at, new Date(now))}</time>
        <span className="wd__grow" data-tone={failed ? "warn" : undefined}>
          {failed
            ? historyFailure(t, update, name)
            : update.press
              ? widgetPressText(t, update.press)
              : plainInline(update.summary ?? "") || t("widgets.panel.updated")}
          {update.alert && <small>{t("widgets.panel.alerted", { text: update.alert })}</small>}
          {update.change && <small>{t("widgets.panel.changed", { text: update.change })}</small>}
        </span>
      </div>
    </li>
  );
}

const historyFailure = (t: TFunction, u: WidgetUpdate, name: string) =>
  u.failureCode === "agent_reported" && u.summary
    ? plainInline(u.summary)
    : failureText(t, { code: u.failureCode ?? "error", detail: u.summary || null }, name);

/**
 * "Ask for a change": the words go to the agent, who redoes the widget with them. While the workspace is being deleted
 * it says why it takes none (ADR 0088 §7).
 */
function AskChange({ orgId, widget, name }: { orgId: string; widget: WidgetDetail; name: string }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const deleting = Boolean(useOrg().org.deletion);
  const ask = useAskWidgetChange(orgId);
  const [text, setText] = useState("");
  if (deleting)
    return (
      <section className="wd__sec wd__ask" aria-label={t("widgets.panel.ask")}>
        <h3>{t("widgets.panel.ask")}</h3>
        <p className="wd__readonly ac-iconline" role="status">
          <Icon name="lock" size={16} />
          <span>{t("deleting.composer")}</span>
        </p>
      </section>
    );
  return (
    <section className="wd__sec wd__ask" aria-label={t("widgets.panel.ask")}>
      <h3>{t("widgets.panel.ask")}</h3>
      <Composer
        value={text}
        onChange={setText}
        label={t("widgets.panel.ask")}
        placeholder={t("widgets.panel.askPlaceholder")}
        sendLabel={t("widgets.panel.send")}
        sendBlocked={ask.isPending}
        onSend={(body) => {
          const words = body.trim();
          if (!words) return;
          ask.mutate(
            { widgetId: widget.id, text: words },
            {
              onSuccess: () => {
                setText("");
                toast.show(t("widgets.panel.sent", { name }));
              },
              onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
            },
          );
        }}
        pills={
          // Who the change goes to, in the field's own chip (as in a conversation), the face in its tile as on Home.
          <span className="ac-composer__pill">
            <AgentAvatar agentId={widget.agentId} name={name} size="xs" framed />
            <span className="ac-composer__pill-text">{t("widgets.panel.askTo", { name })}</span>
          </span>
        }
      />
    </section>
  );
}
