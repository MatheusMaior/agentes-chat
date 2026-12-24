import { useWidget, type WidgetDetail, widgetNeedsAi } from "@agenteschat/client";
import { replyWidgetsOf } from "@agenteschat/client/lib/reply-widgets";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { usePulse, useReducedMotion, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { useCardTop } from "../chat/look";
import { widgetHref } from "../links/logic";
import { useOrgId } from "../shared/hooks";
import { useCustomHandlers } from "./custom-actions";
import { WIDGET_CORNERS, WidgetCard, type WidgetCardData } from "./WidgetView";

/** A reply's widget stands at least this tall, its stand-in too, so it only grows as it loads (the web's card). */
const REPLY_MIN = 156;

/**
 * The widgets an agent made in its reply (ADR 0324 §6), as the web shows them: each as it is now and in its look, as
 * wide as the message's cards, for whoever sees its board. One this person can't see (another's board, a widget since
 * removed) isn't drawn. A tap opens its screen, where it is pressed, changed or updated; its buttons work here too.
 */
export function ReplyWidgets({ meta }: { meta: Record<string, unknown> | null | undefined }) {
  const top = useCardTop();
  const refs = replyWidgetsOf(meta);
  if (refs.length === 0) return null;
  return (
    <View style={[styles.list, top]}>
      {refs.map((r) => (
        <ReplyWidget key={r.id} widgetId={r.id} />
      ))}
    </View>
  );
}

function ReplyWidget({ widgetId }: { widgetId: string }) {
  const orgId = useOrgId();
  const widget = useWidget(orgId, widgetId);
  if (widget.isPending) return <ReplyBone />;
  return widget.data ? <ReplyWidgetCard widget={widget.data} /> : null;
}

/** While it loads: the card's shape, pulsing as the app's lists do, never a spinner. */
function ReplyBone() {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const pulse = usePulse();
  return (
    <Animated.View
      accessible
      accessibilityLabel={t("common.loading")}
      style={[styles.bone, WIDGET_CORNERS, { backgroundColor: c.plate }, pulse]}
    />
  );
}

function ReplyWidgetCard({ widget: w }: { widget: WidgetDetail }) {
  const { colors: c, shadows } = useTheme();
  const reduced = useReducedMotion();
  const custom = useCustomHandlers(w);
  const data = useMemo<WidgetCardData>(
    () => ({
      title: w.title,
      kind: w.kind,
      spec: w.spec,
      status: w.status,
      agentId: w.agentId,
      refreshedAt: w.refreshedAt,
      schedule: w.schedule,
      // The message's cards' width is a whole row's card, as high as on its board, as the web's reply draws it.
      w: 8,
      h: w.layout.h,
      needsAi: widgetNeedsAi(w),
      wait: w.wait,
      step: w.step ?? null,
      lastRun: w.lastRun ?? null,
      look: w.look ?? null,
    }),
    [w],
  );
  return (
    // Its shadow outside the card, which clips what it draws to its corners; its ring over it (the chat's cards').
    <Animated.View
      entering={reduced ? undefined : FadeIn.duration(160)}
      style={[styles.lift, WIDGET_CORNERS, { boxShadow: shadows.e1 }]}
    >
      <WidgetCard widget={data} custom={custom} onPress={() => router.push(widgetHref(w.id))} />
      {Platform.OS === "android" ? (
        <View pointerEvents="none" style={[styles.ring, WIDGET_CORNERS, { borderColor: c.line2 }]} />
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  list: { alignSelf: "stretch", gap: 12 },
  bone: { height: REPLY_MIN },
  // The card grows to it (its own `flexGrow`), its data's room taking the rest.
  lift: { minHeight: REPLY_MIN },
  ring: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, borderWidth: StyleSheet.hairlineWidth },
});
