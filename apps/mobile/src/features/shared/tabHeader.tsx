import { useMe } from "@agenteschat/client";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Pressable, StyleSheet } from "react-native";
import { type HeaderAction, PersonAvatar, useOwnFoot } from "@/ui";
import { router } from "@/ui/navigation";
import { PAGE_X } from "@/ui/page";
import { TOUCH } from "@/ui/rhythm";
import { rippleOf } from "@/ui/ripple";
import { tabCreateAction } from "../tabs/logic";
import { useColors, useDirectory, useMeId } from "./hooks";
import { usePersonPhoto } from "./photo";

const ANDROID = Platform.OS === "android";
/** Your photo at the bar's end: Material 3's bar avatar on Android (AppBarTokens.AvatarSize). */
const PHOTO = ANDROID ? 32 : 36;
/** Android's ripple around it, an icon button's. */
const RIPPLE_RADIUS = 20;
/** How far in from the screen's edge Android's bar ends what it holds. */
const BAR_END = 4;
const NOTHING: HeaderAction[] = [];

/** The tabs' "New" (start a conversation or create something): the "+" of the bar at their foot, or of the top bar. */
export const openNew = () => router.push("/new");

/**
 * Your name and photo as the directory has them (as Você shows them): `me` comes from the session, which the server
 * caches for minutes, so a new photo only reached the bar later. A personal workspace's mark (ADR 0159).
 */
export function useMyFace(): { name: string; photo: ReturnType<typeof usePersonPhoto> } {
  const me = useMe();
  const meId = useMeId();
  const dir = useDirectory();
  const mine = meId ? dir.memberById.get(meId) : undefined;
  const photo = usePersonPhoto(mine?.avatarUrl ?? mine?.image ?? me.data?.user.image);
  return { name: me.data?.user.name ?? "", photo };
}

/**
 * What ends a tab root's bar: the tab's own filter or selection first, "New", then you, whose photo opens Você. On a
 * phone "New" is in the bar at the tabs' foot (`features/tabs`), under the thumb.
 */
export function useTabHeader(): { actions: HeaderAction[]; tail: ReactNode } {
  const { t } = useTranslation();
  const atFoot = useOwnFoot();
  const create = tabCreateAction({ label: t("mobile.new.title"), onPress: openNew });
  return { actions: atFoot ? NOTHING : [create], tail: <You /> };
}

/** It ends where the bar at the tabs' foot does, on every tab: changing tabs never moves it. */
function You() {
  const { t } = useTranslation();
  const c = useColors();
  const face = useMyFace();
  return (
    <Pressable
      onPress={() => router.push("/me")}
      accessibilityRole="button"
      accessibilityLabel={t("mobile.me.title")}
      android_ripple={rippleOf(c.ripple, { borderless: true, radius: RIPPLE_RADIUS })}
      style={({ pressed }) => [styles.you, ANDROID ? styles.inBar : null, pressed && !ANDROID ? styles.pressed : null]}
    >
      <PersonAvatar name={face.name || "?"} size={PHOTO} photo={face.photo} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // The system's own target around the photo.
  you: { width: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center" },
  // The iPhone's bar has it there by itself.
  inBar: { marginEnd: PAGE_X - BAR_END - (TOUCH - PHOTO) / 2 },
  pressed: { opacity: 0.6 },
});
