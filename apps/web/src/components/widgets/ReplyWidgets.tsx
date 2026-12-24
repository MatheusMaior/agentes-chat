import type { Widget } from "@agenteschat/client";
import { useWidget } from "@agenteschat/client";
import { type ReplyWidgetRef, replyWidgetsOf } from "@agenteschat/client/lib/reply-widgets";
import { Skeleton, SkeletonGroup, WidgetCard } from "@agenteschat/ui";
import type { WidgetHeight } from "@agenteschat/ui/widgets/spec";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useNow } from "@/hooks/useNow";
import { useBoardLabels, useWidgetCardParts, widgetTitle } from "./parts";
import { WidgetPanel } from "./WidgetPanel";

/**
 * A reply's widget is as many of a board's rows high as on its board (`.wg--reply`), its placeholder at the size it
 * was made at, so nothing moves as it loads; a narrow one is as wide as on a board.
 */
const REPLY_HEIGHTS: Record<WidgetHeight, number> = { 2: 252, 3: 384, 4: 516 };

/**
 * The widgets an agent made in its reply (ADR 0324 §6), each as it is now and in its look, for whoever sees its board:
 * one this person can't see (another's board, a widget since removed) isn't drawn. A press on one opens its panel in
 * place, as on a board, where it is pressed, changed or updated.
 */
export function ReplyWidgets({ meta }: { meta: Record<string, unknown> | null | undefined }) {
  const { org } = useOrg();
  const [open, setOpen] = useState<string | null>(null);
  const refs = replyWidgetsOf(meta);
  if (refs.length === 0) return null;
  return (
    <div className="reply-widgets">
      {refs.map((r) => (
        <ReplyWidget key={r.id} widgetRef={r} onOpen={() => setOpen(r.id)} />
      ))}
      <WidgetPanel orgId={org.id} widgetId={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function ReplyWidget({ widgetRef: ref, onOpen }: { widgetRef: ReplyWidgetRef; onOpen: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const widget = useWidget(org.id, ref.id);
  if (widget.isPending)
    return (
      <SkeletonGroup
        label={t("common.loading")}
        className={ref.w === 2 ? "reply-widgets__wait reply-widgets__wait--narrow" : "reply-widgets__wait"}
      >
        <Skeleton shape="block" width="100%" height={REPLY_HEIGHTS[ref.h]} />
      </SkeletonGroup>
    );
  return widget.data ? <ReplyWidgetCard widget={widget.data} onOpen={onOpen} /> : null;
}

function ReplyWidgetCard({ widget, onOpen }: { widget: Widget; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const now = useNow(60_000);
  const board = useBoardLabels();
  const { name: _name, color, status, ...parts } = useWidgetCardParts(widget, { now });
  return (
    <WidgetCard
      className="wg--reply"
      data-widget={widget.id}
      title={widgetTitle(t, widget)}
      spec={widget.spec}
      status={status}
      color={color}
      size={{ w: widget.layout.w, h: widget.layout.h }}
      locale={i18n.language}
      {...parts}
      board={board}
      onOpen={onOpen}
    />
  );
}
