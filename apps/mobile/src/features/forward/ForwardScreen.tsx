import { newClientId, useChannels, useDms, useForwardMessage } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  type ForwardPlace,
  forwardAuthor,
  forwardExcerpt,
  forwardPlaces,
  MAX_FORWARD_PLACES,
  matchPlaces,
  placeName,
} from "@agenteschat/client/lib/forward";
import { formatList } from "@agenteschat/i18n/format";
import { useTrueSheetNavigation } from "@lodev09/react-native-true-sheet/navigation/expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard, ScrollView, type ScrollViewInstance, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GroupedFooter,
  GroupedList,
  GroupedRow,
  haptics,
  SearchField,
  SHEET_X,
  SheetBar,
  SheetContent,
  SheetSurface,
  SkeletonList,
  Text,
  useRouteSheetScrollable,
  useTheme,
  useToast,
} from "@/ui";
import { SheetLists } from "@/ui/Grouped";
import { router } from "@/ui/navigation";
import { sheetColors } from "@/ui/palette";
import { RADIUS } from "@/ui/radius";
import { SPACE } from "@/ui/rhythm";
import { chatHref } from "../links/logic";
import { AgentFace, Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useMeId } from "../shared/hooks";
import { ChannelTile, goBack } from "../shared/parts";
import { TextArea } from "../shared/TextArea";
import { forwardingNow } from "./draft";

const FACE = 36;
/** The conversations a sentence names one by one; past them it counts. */
const NAMED = 2;

/**
 * "Forward" (ADR 0337), the web's `ForwardDialog` on the phone: the message that goes, a line of the person's own if
 * they want, then their conversations, the latest first, and the people and agents they never wrote to. Several at
 * once; the ones it couldn't reach stay checked. Searching, the field goes to the top, under the title, and the
 * conversations take the room over the keyboard.
 */
export function ForwardScreen() {
  const { t, i18n } = useTranslation();
  const navigation = useTrueSheetNavigation();
  const { colors, scheme } = useTheme();
  const sheet = useMemo(() => sheetColors(colors, scheme), [colors, scheme]);
  const { org, orgId } = useOrg();
  const meId = useMeId();
  const dir = useDirectory();
  const toast = useToast();
  const channels = useChannels(orgId);
  const dms = useDms(orgId);
  const send = useForwardMessage(orgId);
  const [message] = useState(forwardingNow);
  // One attempt per opening: sending again to the ones that failed never writes a message twice.
  const [attempt] = useState(newClientId);
  const [query, setQuery] = useState("");
  const [comment, setComment] = useState("");
  const [picked, setPicked] = useState<readonly ForwardPlace[]>([]);
  const [searching, setSearching] = useState(false);

  const places = useMemo(
    () =>
      message && org
        ? forwardPlaces({
            org,
            me: meId ?? "",
            from: message.channelId,
            channels: channels.data ?? [],
            dms: dms.data ?? [],
            members: [...dir.memberById.values()],
            agents: dir.agents,
          })
        : [],
    [org, meId, message, channels.data, dms.data, dir.memberById, dir.agents],
  );
  const shown = matchPlaces(places, query);
  const full = picked.length >= MAX_FORWARD_PLACES;
  const failed = [channels, dms].filter((q) => q.isError && !q.data);
  const busy = send.isPending;

  const toggle = (place: ForwardPlace) => {
    haptics.selection();
    setPicked((list) =>
      list.some((p) => p.key === place.key) ? list.filter((p) => p.key !== place.key) : [...list, place],
    );
  };
  const forward = async () => {
    if (!message || picked.length === 0 || busy) return;
    Keyboard.dismiss();
    haptics.light();
    const went = await send.mutateAsync({ message, to: [...picked], body: comment.trim(), attempt });
    const first = went.failed[0];
    const names = (list: readonly { place: ForwardPlace }[]) =>
      formatList(
        i18n.language,
        list.map((x) => placeName(x.place)),
      );
    if (first) {
      setPicked(went.failed.map((f) => f.place));
      toast({
        title: t("forward.failed", { names: names(went.failed), reason: errorText(t, first.error, i18n.language) }),
        icon: "x",
      });
      return;
    }
    const only = went.sent.length === 1 ? went.sent[0]?.message : undefined;
    goBack();
    toast({
      title:
        went.sent.length <= NAMED
          ? t("forward.sentTo", { names: names(went.sent) })
          : t("forward.sentToMany", { count: went.sent.length }),
      icon: "check",
      ...(only
        ? {
            action: {
              label: t("contextMenu.open"),
              onPress: () => router.push(chatHref(only.channelId, null, only.id)),
            },
          }
        : {}),
    });
  };

  // The button is the sheet's own footer (TrueSheet's, set on the route): over the list at its bottom edge, right over
  // the keyboard while it is up. It presses the latest `forward`.
  const forwardNow = useRef(forward);
  forwardNow.current = forward;
  const ready = picked.length > 0;
  const has = message !== null;
  useEffect(() => {
    navigation.setOptions({
      footer: has ? (
        <SheetContent>
          <View style={styles.bar}>
            <Button
              variant="primary"
              wide
              label={t("forward.action")}
              disabled={!ready}
              loading={busy}
              onPress={() => void forwardNow.current()}
            />
          </View>
        </SheetContent>
      ) : undefined,
      footerStyle: { backgroundColor: sheet.grouped },
      footerOptions: { position: "absolute" },
    });
  }, [navigation, has, ready, busy, t, sheet.grouped]);

  const scroll = useRef<ScrollViewInstance>(null);
  useRouteSheetScrollable(scroll);
  const source = message ? forwardAuthor(message) : null;
  // Where the search stands in the page, which starts under the pinned title.
  const [searchAt, setSearchAt] = useState(0);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    if (!searching) return;
    const up = () => scroll.current?.scrollTo({ y: searchAt - SPACE[2], animated: true });
    up();
    // The keyboard's own room comes after it: the system scrolls once more for the field, so this goes last.
    const shown = Keyboard.addListener("keyboardDidShow", up);
    return () => shown.remove();
  }, [searching, searchAt]);
  return (
    <SheetSurface>
      <View style={styles.fill}>
        <ScrollView
          ref={scroll}
          style={styles.fill}
          stickyHeaderIndices={[0]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          onLayout={(e) => setRoom(e.nativeEvent.layout.height)}
          // However few match, the page is tall enough to keep the search at the top.
          contentContainerStyle={[styles.scroll, searching ? { minHeight: room + searchAt } : null]}
        >
          <SheetBar title={t("forward.title")} onClose={goBack} />
          <View style={styles.content}>
            <SheetLists inset={SHEET_X}>
              {!message || !source ? (
                <EmptyState size="panel" icon="message" title={t("errors.forwardGone")} />
              ) : (
                <>
                  <View style={[styles.source, { backgroundColor: sheet.raised }]}>
                    {source.author.id ? <Face who={source.author} size={24} live={false} /> : null}
                    <View style={styles.grow}>
                      <Text variant="subhead" numberOfLines={1} style={styles.strong}>
                        {source.name || dir.nameOf(source.author) || t("mobile.chat.someone")}
                      </Text>
                      <Text variant="subhead" tone="muted" numberOfLines={2}>
                        {forwardExcerpt(t, message)}
                      </Text>
                    </View>
                  </View>
                  <TextArea
                    value={comment}
                    onChangeText={setComment}
                    placeholder={t("forward.comment")}
                    accessibilityLabel={t("forward.comment")}
                    returnKeyType="done"
                    submitBehavior="blurAndSubmit"
                    multiline={false}
                    minHeight={44}
                    editable={!busy}
                  />
                  <View onLayout={(e) => setSearchAt(e.nativeEvent.layout.y)}>
                    <SearchField
                      raised
                      value={query}
                      onChangeText={setQuery}
                      placeholder={t("forward.search")}
                      accessibilityLabel={t("forward.search")}
                      editable={!busy}
                      onFocus={() => setSearching(true)}
                      onBlur={() => setSearching(false)}
                    />
                  </View>
                  {full ? <GroupedFooter>{t("forward.most", { count: MAX_FORWARD_PLACES })}</GroupedFooter> : null}
                  {channels.isLoading || dms.isLoading || dir.loading ? (
                    <SkeletonList rows={6} />
                  ) : failed.length > 0 ? (
                    <LoadFailed size="panel" onRetry={() => void Promise.all(failed.map((q) => q.refetch()))} />
                  ) : shown.length === 0 && query.trim() ? (
                    <EmptyState size="panel" icon="search" title={t("common.noMatch", { q: query.trim() })} />
                  ) : (
                    <GroupedList>
                      {shown.map((p) => {
                        const checked = picked.some((x) => x.key === p.key);
                        return (
                          <GroupedRow
                            key={p.key}
                            leading={<PlaceFace place={p} />}
                            label={p.name}
                            {...(p.about ? { sub: p.about } : {})}
                            checked={checked}
                            many
                            disabled={busy || (full && !checked)}
                            onPress={() => toggle(p)}
                          />
                        );
                      })}
                    </GroupedList>
                  )}
                </>
              )}
            </SheetLists>
          </View>
        </ScrollView>
      </View>
    </SheetSurface>
  );
}

const PlaceFace = ({ place }: { place: ForwardPlace }) =>
  place.kind === "channel" ? (
    <ChannelTile channelId={place.id} size={FACE} />
  ) : place.kind === "agent" ? (
    <AgentFace agentId={place.id} size={FACE} live={false} />
  ) : (
    <Face who={{ type: "person", id: place.id }} size={FACE} live={false} />
  );

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  scroll: { paddingBottom: SPACE[6] },
  content: { paddingHorizontal: SHEET_X, paddingTop: SPACE[2], gap: SPACE[3] },
  // The message that goes, on a white card on the sheet's gray.
  source: { flexDirection: "row", gap: SPACE[2], padding: SPACE[3], borderRadius: RADIUS.lg },
  // The footer's own room; the sheet adds the home indicator's under it at rest.
  bar: { paddingHorizontal: SHEET_X, paddingVertical: SPACE[3] },
});
