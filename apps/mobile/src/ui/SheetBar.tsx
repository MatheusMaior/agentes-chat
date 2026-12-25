import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { BAR_BUTTON } from "./bar-button";
import { IconButton } from "./IconButton";
import { SHEET_BAR, SHEET_X } from "./rhythm";
import { SHEET_TOP } from "./Sheet";
import { Text } from "./Text";
import { useTheme } from "./theme";
import { CHROME_MAX_SCALE, weights } from "./type-scale";

export interface SheetBarProps {
  /**
   * Centered between the two sides (Android: after the close, at the start). Left out, the bar holds only its buttons
   * (a long title on a row under it).
   */
  title?: string;
  /**
   * The close (iOS: the system's bar button, `IconButton`'s `bar`; Android: a plain icon button): × closes the sheet, ‹
   * (`icon="back"`) goes back to the page before inside it. Left out, no button: a short choice's sheet goes with a
   * pull down or a tap outside, as the system's do.
   */
  onClose?: () => void;
  icon?: "x" | "back";
  /** An action at the right end (copy); the title stays centered while it is no wider than the close. */
  trailing?: ReactNode;
  /**
   * Inside a sheet's padded body (`SheetScreen`, a sheet's steps): the body brings the sides and the room under the
   * grabber, and the bar draws only its row (on iOS drawn up into that room, to where the system's bar puts its
   * buttons). By default the bar sits at the sheet's top edge with that room and those sides of its own, on the sheet's
   * color, so a list pinned under it passes under it and never shows above it.
   */
  inset?: boolean;
}

const ANDROID = Platform.OS === "android";

/**
 * Android's bar is a Material 3 top app bar's row: a button's 48 target (the minimum interactive size), 4 from the
 * sheet's edge (the app bar's horizontal padding) so its glyph lines up with the content's 16, and the title 4 after it.
 */
const TARGET = 48;
const BAR_EDGE = 4;

/**
 * The bar of a task sheet (the code or the chart opened whole, New, Share, a picker): the close at the left,
 * the title centered, an optional action at the right; one height and one padding on every sheet. On iOS the close is
 * the system's bar button where the system's own bar puts it (`SHEET_BAR`: on iOS 26 its 44 circle 16 under the
 * sheet's top edge and 16 from its side; before it the symbol alone from the 16, on the middle line of a 56 bar); the
 * title sits on its middle line. A menu of actions has no bar: its title leads its list (`SheetTitle`), and the scrim
 * or a flick down closes it.
 *
 * On Android, Material 3's: under the drag handle's band, the close a plain icon button, the title start-aligned after
 * it in Title Large (22/28, regular), the action at the end; nothing to balance, since nothing is centered.
 */
export function SheetBar({ title, onClose, icon = "x", trailing, inset = false }: SheetBarProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  if (ANDROID) {
    return (
      <View
        style={
          inset
            ? null
            : [
                styles.androidEdge,
                {
                  backgroundColor: colors.grouped,
                  paddingLeft: onClose ? BAR_EDGE : SHEET_X,
                  paddingRight: trailing ? BAR_EDGE : SHEET_X,
                },
              ]
        }
      >
        <View style={styles.androidRow}>
          {onClose ? (
            <View style={[styles.target, inset && styles.leadOut]}>
              <IconButton
                icon={icon}
                label={icon === "x" ? t("mobile.common.close") : t("mobile.common.back")}
                onPress={onClose}
              />
            </View>
          ) : null}
          {title ? (
            <Text
              variant="title2"
              style={styles.androidTitle}
              accessibilityRole="header"
              numberOfLines={1}
              maxFontSizeMultiplier={CHROME_MAX_SCALE}
            >
              {title}
            </Text>
          ) : (
            <View style={styles.grow} />
          )}
          {trailing ? <View style={[styles.trailing, inset && styles.trailOut]}>{trailing}</View> : null}
        </View>
      </View>
    );
  }
  return (
    <View style={inset ? styles.insetEdge : [styles.edge, { backgroundColor: colors.grouped }]}>
      <View style={styles.row}>
        {onClose ? (
          <IconButton
            icon={icon}
            bar
            label={icon === "x" ? t("mobile.common.close") : t("mobile.common.back")}
            onPress={onClose}
          />
        ) : null}
        {title ? (
          <Text
            variant="title"
            style={styles.title}
            accessibilityRole="header"
            numberOfLines={1}
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
          >
            {title}
          </Text>
        ) : (
          <View style={styles.grow} />
        )}
        {/* As wide as the close at least, so the title sits in the bar's middle (no close: no side to balance). */}
        {onClose || trailing ? <View style={styles.side}>{trailing}</View> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // The system bar's room over its buttons and at its sides: on iOS 26 the close's circle 16 from the sheet's top and
  // side; before it a 56 bar from the top edge, its symbol from the side's 16.
  edge: { paddingTop: SHEET_BAR.top, paddingHorizontal: SHEET_X },
  // In a padded body, the room under the grabber is the body's (`SHEET_TOP`): the bar is drawn up into it, so its
  // close lands where the system's does on every sheet.
  insetEdge: { marginTop: SHEET_BAR.top - SHEET_TOP },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: SHEET_BAR.height },
  title: { flex: 1, textAlign: "center" },
  grow: { flex: 1 },
  side: { minWidth: BAR_BUTTON.size, alignItems: "flex-end" },
  // Android: the row starts where every sheet's content does, under the handle's band.
  androidEdge: { paddingTop: SHEET_TOP },
  androidRow: { flexDirection: "row", alignItems: "center", gap: BAR_EDGE, minHeight: TARGET },
  // Title Large: the 22/28 line at the regular weight.
  androidTitle: { flex: 1, fontWeight: weights.regular },
  target: { width: TARGET, height: TARGET, alignItems: "center", justifyContent: "center" },
  // An icon button's target too, or as wide as an action wider than that.
  trailing: { minWidth: TARGET, minHeight: TARGET, alignItems: "center", justifyContent: "center" },
  // In a padded body, a button at an end reaches past the body's sides to the bar's 4, as its glyph sits on the 16.
  leadOut: { marginLeft: BAR_EDGE - SHEET_X },
  trailOut: { marginRight: BAR_EDGE - SHEET_X },
});
