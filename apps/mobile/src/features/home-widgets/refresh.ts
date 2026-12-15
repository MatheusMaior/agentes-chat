import type { Widget } from "@agenteschat/client";
import { type CardSource, homeCard } from "./card";
import { type Change, type HomeStore, onWidgetError, type WidgetScope } from "./logic";

interface Reads {
  current(scope: WidgetScope): boolean;
  canRead(scope: WidgetScope): Promise<boolean>;
  widget(orgId: string, id: string): Promise<CardSource & Pick<Widget, "id" | "dashboardId" | "draft">>;
  language: string;
  say(key: string): string;
}

/** The system can wake the app without mounting its providers. Recheck membership before reading any widget. */
export async function refreshHomeCards(store: HomeStore, reads: Reads) {
  const snapshot = store.snapshot();
  if (!snapshot) return;
  const { scope, shown, apply } = snapshot;
  if (!reads.current(scope)) return;
  const allowed = await reads.canRead(scope);
  if (!reads.current(scope)) return;
  const hideAll = () => apply(shown.map(({ choice }) => ({ key: choice.key, action: "hide" })));
  if (!allowed) return hideAll();

  const changes: Change[] = [];
  // Limit simultaneous reads even if someone has enabled a whole board. One write, one native redraw.
  for (let offset = 0; offset < shown.length; offset += 3) {
    await Promise.all(
      shown.slice(offset, offset + 3).map(async ({ choice, card }) => {
        const { key, widgetId } = choice;
        try {
          const w = await reads.widget(scope.orgId, widgetId);
          if (w.id !== widgetId || w.draft) changes.push({ key, action: "forget" });
          else
            changes.push({ key, dashboardId: w.dashboardId, card: homeCard(key, w, card, reads.language, reads.say) });
        } catch (error) {
          const action = onWidgetError(error);
          if (action !== "keep") changes.push({ key, action });
        }
      }),
    );
    if (!reads.current(scope)) return;
    if (changes.some((change) => "action" in change && change.action === "hide")) return hideAll();
  }
  if (changes.length) return apply(changes);
}
