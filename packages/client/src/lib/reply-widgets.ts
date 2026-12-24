/**
 * The widgets an agent made in a conversation (ADR 0324 §6), as its reply carries them (`meta.widgets`): their ids,
 * read again by the apps (`useWidget`), so a widget shows only to whoever sees its board, as it is now, and the size
 * each was made at, the room the reply holds while it loads.
 */
import { fitHeight, fitWidth, type WidgetHeight, type WidgetWidth } from "@agenteschat/ui/widgets/spec";

export interface ReplyWidgetRef {
  id: string;
  dashboardId: string;
  /** Its size on its board when it was made (a reply that says none: a row's width, two rows high). */
  w: WidgetWidth;
  h: WidgetHeight;
}

/** The most a reply draws (the engine's `REPLY_WIDGETS_MAX`). */
const MAX = 4;

export function replyWidgetsOf(meta: Record<string, unknown> | null | undefined): ReplyWidgetRef[] {
  const list = Array.isArray(meta?.widgets) ? (meta.widgets as unknown[]) : [];
  const out: ReplyWidgetRef[] = [];
  for (const w of list) {
    const ref = w as Partial<Record<keyof ReplyWidgetRef, unknown>> | null;
    if (typeof ref?.id !== "string" || typeof ref.dashboardId !== "string") continue;
    if (out.some((o) => o.id === ref.id)) continue;
    out.push({
      id: ref.id,
      dashboardId: ref.dashboardId,
      w: typeof ref.w === "number" ? fitWidth(ref.w) : 4,
      h: typeof ref.h === "number" ? fitHeight(ref.h) : 2,
    });
  }
  return out.slice(0, MAX);
}
