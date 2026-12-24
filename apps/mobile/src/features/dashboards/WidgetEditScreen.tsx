import {
  useUpdateWidget,
  useWidget,
  type WidgetDetail,
  widgetSettings,
  widgetSettingsPatch,
} from "@agenteschat/client";
import { useWidgetModeDraft } from "@agenteschat/client/lib/widget-mode";
import { readingLayoutsFor } from "@agenteschat/ui/widgets/look";
import { phoneSpan, sizeToLayout, WIDGET_LIMITS, WIDGET_SCHEDULES } from "@agenteschat/ui/widgets/spec";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, Segmented, useToast } from "@/ui";
import { useFailed } from "../routines/hooks";
import { Gap, SettingsPage, useUnsavedGuard } from "../settings/parts";
import { useOrgId } from "../shared/hooks";
import { goBack, successHaptic } from "../shared/parts";
import { TextArea } from "../shared/TextArea";
import { useAgentLook, useWidgetMode } from "./hooks";
import { LookPicker } from "./LookPicker";
import { usePickMenu } from "./menu";
import { MissingScreen, SizeRow } from "./parts";
import { WidgetModePicker } from "./WidgetModePicker";
import { WidgetCard } from "./WidgetView";

/** The longest alert condition the server takes (ADR 0135). */
const CONDITION_MAX = 200;

/** Keep existing title links opening the full editor. Alerts have a separate form. */
export type WidgetField = "title" | "alert";

/** A widget's field to change, pushed from its screen (`/widget-edit/<id>?field=`). */
export const widgetEditHref = (id: string, field: WidgetField) => `/widget-edit/${id}?field=${field}` as const;

/** Only the people who can edit the widget see the forms, including when a saved link opens them. */
export function WidgetEditScreen({ id, field }: { id: string; field: WidgetField }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const q = useWidget(useOrgId(), id);
  const title = field === "alert" ? t("mobile.dashboards.notice.card.alert") : t("widgets.panel.edit");
  if (!q.data?.canEdit || org?.deletion || q.data.draft)
    return (
      <MissingScreen
        title={title}
        state={q.isLoading ? "loading" : q.isError ? "failed" : "gone"}
        onRetry={() => void q.refetch()}
        gone={t(q.data ? "dashboards.errors.forbidden" : "dashboards.errors.widgetNotFound")}
      />
    );
  return field === "alert" ? (
    <AlertForm key={q.data.id} widget={q.data} title={title} />
  ) : (
    <WidgetForm key={q.data.id} widget={q.data} title={title} />
  );
}

/**
 * The screen both forms stand on: the settings' form page (the bar with "Salvar", the grouped gray, a field that clears
 * the keyboard on both systems).
 */
function FormPage({
  title,
  ready,
  busy,
  onSave,
  children,
}: {
  title: string;
  ready: boolean;
  busy: boolean;
  onSave: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <SettingsPage title={title} action={{ label: t("common.save"), disabled: !ready, onPress: onSave }} locked={busy}>
      {children}
    </SettingsPage>
  );
}

/** Preview settings together. Choosing a size or a schedule opens the same picker as New widget. */
function WidgetForm({ widget: w, title }: { widget: WidgetDetail; title: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const failed = useFailed();
  const update = useUpdateWidget(useOrgId());
  const pick = usePickMenu();
  const { color } = useAgentLook(w.agentId);
  const [initial] = useState(() => widgetSettings(w));
  const [draft, setDraft] = useState(initial);
  const [onBoard, setOnBoard] = useState(false);
  const display = useWidgetModeDraft(useWidgetMode(w.id));
  const layout = sizeToLayout(draft.size);
  const patch = widgetSettingsPatch(initial, draft);
  const changed = Object.keys(patch).length > 0;
  const dirty = changed || display.dirty;
  const leave = useUnsavedGuard(dirty);
  const ready = dirty && patch.title !== "" && !update.isPending;
  const save = () => {
    if (!ready) return;
    const onSuccess = () => {
      display.save();
      successHaptic();
      toast({ title: t("common.saved") });
      leave();
      goBack();
    };
    if (!changed) return onSuccess();
    update.mutate({ widgetId: w.id, ...patch }, { onSuccess, onError: failed });
  };
  return (
    <FormPage title={title} ready={ready} busy={update.isPending} onSave={save}>
      <Gap />
      <Segmented
        wide
        value={onBoard ? "board" : "expanded"}
        onChange={(value) => setOnBoard(value === "board")}
        items={[
          { key: "expanded", label: t("widgets.panel.expanded") },
          { key: "board", label: t("widgets.panel.onBoard") },
        ]}
      />
      <Gap />
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={onBoard && phoneSpan(layout.w) === 1 ? styles.half : null}
      >
        <WidgetCard
          big={!onBoard}
          boardMode={onBoard ? display.mode : undefined}
          widget={{
            title: draft.title.trim() || w.title,
            kind: w.kind,
            spec: w.spec,
            status: w.status,
            agentId: w.agentId,
            refreshedAt: w.refreshedAt,
            schedule: draft.schedule,
            ...layout,
            wait: w.wait,
            step: w.step ?? null,
            lastRun: w.lastRun ?? null,
            look: draft.look,
          }}
        />
      </View>
      <WidgetModePicker
        mode={display.mode}
        setMode={(mode) => {
          display.setMode(mode);
          setOnBoard(true);
        }}
      />
      <GroupedHeader>{t("widgets.panel.titleLabel")}</GroupedHeader>
      <TextArea
        value={draft.title}
        onChangeText={(value) => setDraft({ ...draft, title: value })}
        placeholder={t("mobile.dashboards.widget.titlePlaceholder")}
        accessibilityLabel={t("widgets.panel.titleLabel")}
        multiline={false}
        minHeight={50}
        maxLength={WIDGET_LIMITS.title}
        returnKeyType="done"
      />
      <Gap />
      <GroupedList>
        <SizeRow
          value={draft.size}
          onChange={(size) => {
            setDraft({ ...draft, size });
            setOnBoard(true);
          }}
        />
        <GroupedRow
          label={t("routines.form.frequency")}
          value={t(`widgets.schedulesShort.${draft.schedule}`)}
          menu
          onPress={() =>
            pick(
              t("routines.form.frequency"),
              WIDGET_SCHEDULES.map((s) => ({ key: s, label: t(`widgets.schedules.${s}`) })),
              draft.schedule,
              (schedule) => setDraft({ ...draft, schedule }),
            )
          }
        />
      </GroupedList>
      <GroupedHeader>{t("widgets.look.label")}</GroupedHeader>
      <LookPicker
        layouts={readingLayoutsFor(w.spec)}
        color={color}
        look={draft.look}
        onChange={(look) => {
          setDraft({ ...draft, look });
          if (display.mode === "clean") setOnBoard(false);
        }}
      />
    </FormPage>
  );
}

/** The widget's alert: on or off, and when on, what it watches for ("algo fugir do normal" when left empty). */
function AlertForm({ widget: w, title }: { widget: WidgetDetail; title: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const failed = useFailed();
  const update = useUpdateWidget(useOrgId());
  const [on, setOn] = useState(w.alert.enabled);
  const [condition, setCondition] = useState(w.alert.condition);
  const next = { enabled: on, condition: on ? condition.trim() : "" };
  const changed = next.enabled !== w.alert.enabled || next.condition !== w.alert.condition.trim();
  const leave = useUnsavedGuard(changed);
  const ready = !update.isPending;
  const save = () => {
    if (!ready) return;
    if (!changed) {
      goBack();
      return;
    }
    update.mutate(
      { widgetId: w.id, alert: next },
      {
        onSuccess: () => {
          successHaptic();
          toast({ title: t("mobile.dashboards.widget.alertSaved") });
          leave();
          goBack();
        },
        onError: failed,
      },
    );
  };
  return (
    <FormPage title={title} ready={ready} busy={update.isPending} onSave={save}>
      <Gap />
      <GroupedList>
        <GroupedRow label={t("widgets.alert.label")} labelLines={2} toggle={on} onPress={() => setOn((v) => !v)} />
      </GroupedList>
      <GroupedFooter>{t("widgets.alert.hint")}</GroupedFooter>
      {on ? (
        <>
          <GroupedHeader>{t("widgets.alert.condition")}</GroupedHeader>
          <TextArea
            value={condition}
            onChangeText={setCondition}
            placeholder={t("widgets.alert.placeholder")}
            accessibilityLabel={t("widgets.alert.condition")}
            multiline={false}
            minHeight={50}
            maxLength={CONDITION_MAX}
            returnKeyType="done"
            onSubmitEditing={save}
          />
        </>
      ) : null}
    </FormPage>
  );
}

const styles = StyleSheet.create({ half: { width: "50%", alignSelf: "center" } });
