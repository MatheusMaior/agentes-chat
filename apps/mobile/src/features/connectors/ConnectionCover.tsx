import { brandLook } from "@agenteschat/client/lib/brand-look";
import { type ConnectedItem, itemName } from "@agenteschat/client/lib/connected";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type HeaderAction, Text, useTheme } from "@/ui";
import { CoverBarBackdrop, CoverParallax, FadingHeaderTitle, useCoverScroll } from "@/ui/cover";
import { NavBarScrim } from "@/ui/navigation";
import { PushedHeader } from "../shared/parts";
import { BrandArt } from "./BrandArt";
import { ConnectorIcon } from "./ConnectorIcon";
import { connectionBrand, MCP_MARK } from "./logic";
import { MARK_SHADOW } from "./ServicePage";

/** The connection's art behind the bar and its mark, going into the page under it. */
const SKY = 300;
/** The connection's mark over its art, as a service's on its page. */
const MARK = 100;

/**
 * A connection's head, the same on its screen and on the screens pushed from it ("Who uses it"): its service's art
 * under a clear bar (a plug's for a server by address) moving with the page as every cover does, its mark, the page's
 * title under it and what `head` puts under the title, then the page itself (`children`). The bar's own title comes in
 * only as the page's scrolls away under it, never the same words twice on screen; once the art has gone from under the
 * bar, the bar becomes its own (the system draws that on iOS 26, `CoverBarBackdrop` elsewhere).
 */
export function ConnectionCover({
  item,
  title,
  head,
  actions,
  children,
}: {
  /** The connection, while it loads `undefined`: its mark then waits in its place. */
  item: ConnectedItem | undefined;
  title: string;
  /** Under the title: the connection's state, its account or its name, a button. */
  head?: ReactNode;
  /** The bar's buttons (the connection's "…"). */
  actions?: HeaderAction[];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const { y, onScroll } = useCoverScroll();
  // Where the title sits under the clear bar, for the bar's own title to come in as it leaves.
  const [titleBox, setTitleBox] = useState({ top: 0, bottom: 0 });
  const name = item ? itemName(t, item) : "";
  const brand = item ? connectionBrand(item) : null;
  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader
        title={
          <FadingHeaderTitle
            y={y}
            from={titleBox.top - headerHeight}
            to={titleBox.bottom - headerHeight}
            text={title}
          />
        }
        plate
        solid={false}
        grouped
        {...(actions && actions.length > 0 ? { actions } : {})}
      />
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentInsetAdjustmentBehavior="never"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        <View>
          <CoverParallax y={y} style={styles.sky}>
            <BrandArt
              look={brandLook(brand?.iconUrl ?? MCP_MARK, brand?.brandColor ?? null)}
              template="pattern"
              surface={c.grouped}
              dark={scheme === "dark"}
              words="down"
            />
          </CoverParallax>
          {/* Under the clear bar: on Android as tall as the navigator says it is (Material 3's 64 under the clock). */}
          <View style={[styles.hero, { paddingTop: Platform.OS === "android" ? headerHeight : insets.top + 56 }]}>
            <View style={[styles.mark, { boxShadow: MARK_SHADOW }]}>
              <ConnectorIcon def={brand} image={item?.image} label={name || "·"} size={MARK} />
            </View>
            <Text
              variant="display2"
              numberOfLines={2}
              style={styles.center}
              onLayout={(e) => {
                const { y: top, height } = e.nativeEvent.layout;
                setTitleBox({ top, bottom: top + height });
              }}
            >
              {title}
            </Text>
            {head}
          </View>
        </View>
        <View style={styles.body}>{children}</View>
      </Animated.ScrollView>
      {/* What the clear bar becomes once the page scrolls under it, as on a service's page. */}
      <CoverBarBackdrop y={y} from={SKY - headerHeight - 24} to={SKY - headerHeight} height={headerHeight} />
      <NavBarScrim color={c.grouped} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  sky: { position: "absolute", top: 0, left: 0, right: 0, height: SKY },
  hero: { alignItems: "center", gap: 4, paddingHorizontal: 16, paddingBottom: 16 },
  mark: { marginBottom: 8, borderRadius: Math.round(MARK * 0.3) },
  center: { textAlign: "center" },
  // The pushed screens' 16-point margin (the connectors list and the settings screens use it too).
  body: { paddingHorizontal: 16 },
});
