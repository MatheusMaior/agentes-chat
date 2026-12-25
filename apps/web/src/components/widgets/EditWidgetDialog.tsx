import {
  useUpdateWidget,
  type Widget,
  type WidgetSchedule,
  widgetLookWords,
  widgetSettings,
  widgetSettingsPatch,
  widgetSizeHint,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useWidgetModeDraft } from "@agenteschat/client/lib/widget-mode";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Disclosure,
  Field,
  Input,
  Locked,
  Segmented,
  Select,
  useElementSize,
  WidgetCard,
  WidgetLookPicker,
  WidgetSizeGlyph,
} from "@agenteschat/ui";
import { readingLayoutsFor, type WidgetBoardMode, widgetBoardGround } from "@agenteschat/ui/widgets/look";
import {
  BOARD_GAP,
  BOARD_ROW,
  layoutToSize,
  sizeText,
  sizeToLayout,
  WIDGET_HEIGHTS,
  WIDGET_LIMITS,
  WIDGET_SCHEDULES,
  WIDGET_WIDTHS,
} from "@agenteschat/ui/widgets/spec";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNow } from "@/hooks/useNow";
import { useToast } from "@/lib/toast";
import { OPEN_WIDGET_SIZE, useBoardLabels, useWidgetAgent, useWidgetCardParts, widgetTitle } from "./parts";
import { useWidgetMode, WidgetModePicker } from "./WidgetMode";
import "./widgets.css";

/** Columns change the width, rows change the height. The little grid shows the footprint on an eight-column board. */
const sizes = WIDGET_HEIGHTS.flatMap((h) => WIDGET_WIDTHS.map((w) => ({ w, h, size: layoutToSize({ w, h }) })));

/** The same editor from the card's menu and its side panel. Preview the latest data, save only the choices made here. */
export function EditWidgetDialog({ orgId, widget, onClose }: { orgId: string; widget: Widget; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const update = useUpdateWidget(orgId);
  const [initial] = useState(() => widgetSettings(widget));
  const [draft, setDraft] = useState(initial);
  const [onBoard, setOnBoard] = useState(false);
  const patch = widgetSettingsPatch(initial, draft);
  const display = useWidgetModeDraft(useWidgetMode(widget.id));
  const changed = Object.keys(patch).length > 0;
  const dirty = changed || display.dirty;
  const ready = dirty && patch.title !== "" && !update.isPending;
  const { color } = useWidgetAgent(widget.agentId);
  const save = () => {
    if (!ready) return;
    const onSuccess = () => {
      display.save();
      onClose();
      toast.show(t("common.saved"));
    };
    if (!changed) return onSuccess();
    update.mutate(
      { widgetId: widget.id, ...patch },
      {
        onSuccess,
        onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
      },
    );
  };
  return (
    <Dialog
      open
      title={t("widgets.panel.edit")}
      closeLabel={t("common.close")}
      onOpenChange={(open) => !open && !update.isPending && onClose()}
      size="lg"
      unsaved={dirty}
    >
      <DialogBody>
        <Locked when={update.isPending}>
          <div className="wd-edit">
            <div className="wd-edit__column">
              <Segmented
                size="sm"
                block
                label={t("widgets.panel.preview")}
                value={onBoard ? "board" : "expanded"}
                onValueChange={(value) => setOnBoard(value === "board")}
                options={[
                  { value: "expanded", label: t("widgets.panel.expanded") },
                  { value: "board", label: t("widgets.panel.onBoard") },
                ]}
              />
              <WidgetPreview widget={widget} draft={draft} boardMode={onBoard ? display.mode : undefined} />
              <WidgetModePicker
                ground={widgetBoardGround(widget.spec, draft.look)}
                mode={display.mode}
                setMode={(mode) => {
                  display.setMode(mode);
                  setOnBoard(true);
                }}
              />
              <Field
                group
                label={t("widgets.sizes.label")}
                labelAside={<span aria-live="polite">{widgetSizeHint(t, draft.size)}</span>}
              >
                <div className="wd-edit__sizes">
                  {sizes.map(({ w, h, size }) => (
                    <Button
                      key={size}
                      className="wd-edit__size"
                      variant={size === draft.size ? "primary" : "default"}
                      aria-pressed={size === draft.size}
                      title={widgetSizeHint(t, size)}
                      size="sm"
                      onClick={() => {
                        setDraft({ ...draft, size });
                        setOnBoard(true);
                      }}
                    >
                      <WidgetSizeGlyph w={w} h={h} />
                      {sizeText(size)}
                    </Button>
                  ))}
                </div>
              </Field>
            </div>
            <div className="wd-edit__column">
              <Field label={t("widgets.panel.titleLabel")}>
                <Input
                  value={draft.title}
                  maxLength={WIDGET_LIMITS.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </Field>
              <Field label={t("routines.form.frequency")}>
                <Select<WidgetSchedule>
                  value={draft.schedule}
                  onValueChange={(schedule) => setDraft({ ...draft, schedule })}
                  options={WIDGET_SCHEDULES.map((s) => ({ value: s, label: t(`widgets.schedules.${s}`) }))}
                />
              </Field>
              <Disclosure summary={t("widgets.look.label")}>
                <WidgetLookPicker
                  layouts={readingLayoutsFor(widget.spec)}
                  look={draft.look}
                  color={color}
                  words={widgetLookWords(t)}
                  hint={{ name: t("common.about", { label: t("widgets.look.label") }), text: t("widgets.look.hint") }}
                  onChange={(look) => {
                    setDraft({ ...draft, look });
                    if (display.mode === "clean") setOnBoard(false);
                  }}
                />
              </Disclosure>
            </div>
          </div>
        </Locked>
      </DialogBody>
      <DialogFooter>
        <Button disabled={update.isPending} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" loading={update.isPending} disabled={!ready} onClick={save}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** The dialog portal mounts after its owner. Measure from inside the portal, when the frame exists. */
function WidgetPreview({
  widget,
  draft,
  boardMode,
}: {
  widget: Widget;
  draft: ReturnType<typeof widgetSettings>;
  boardMode: WidgetBoardMode | undefined;
}) {
  const { t, i18n } = useTranslation();
  const { color, agent, status, step, working, words, when, footer, failure, custom } = useWidgetCardParts(widget, {
    now: useNow(60_000),
  });
  const [frame, width, height] = useElementSize<HTMLDivElement>();
  const board = useBoardLabels();
  const onBoard = !!boardMode;
  const layout = sizeToLayout(draft.size);
  // A square cell stands in for a desktop column. Scale the entire card, including its text and charts, to fit.
  const span = (cells: number) => cells * (BOARD_ROW + BOARD_GAP) - BOARD_GAP;
  const cardWidth = span(layout.w);
  const cardHeight = span(layout.h);
  const scale = width && height ? Math.min(1, width / cardWidth, height / cardHeight) : 1;
  return (
    <div ref={frame} className="wd-edit__preview" data-board={onBoard || undefined}>
      <WidgetCard
        inert
        boardMode={boardMode}
        {...(onBoard && {
          board,
          style: { width: cardWidth, height: cardHeight, transform: `translate(-50%, -50%) scale(${scale})` },
        })}
        title={draft.title.trim() || widgetTitle(t, widget)}
        size={onBoard ? layout : OPEN_WIDGET_SIZE}
        spec={widget.spec}
        status={status}
        agent={agent}
        color={color}
        look={draft.look}
        words={words}
        step={step}
        working={working}
        when={when}
        footer={footer}
        failure={failure}
        custom={custom && { can: custom.can, face: custom.face }}
        locale={i18n.language}
      />
    </div>
  );
}
