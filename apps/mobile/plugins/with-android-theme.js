/**
 * Expo config plugin: what Android draws itself takes the app's ink, in both themes. The template's theme leaves its
 * accent unset, so a field's cursor and selection handles, a system dialog's buttons and any control the system draws
 * came in AppCompat's teal, a color the app has nowhere else. The system's translucent strip over the bottom of the
 * screen on phones with three-button navigation is off too: the app draws edge to edge and its tab bar paints its own
 * surface there (Android 10+, `enforceNavigationBarContrast`).
 *
 * The native top bar (react-native-screens' AppCompat toolbar, styled by the theme's `toolbarStyle`) is Material 3's
 * small app bar: 64dp tall where AppCompat's is 56, its back arrow in the middle of it, and the title 56dp from the
 * edge after the arrow (AppCompat's 72) or 16dp without one. The theme keeps its AppCompat parent, so dialogs and the
 * colors set here don't change.
 */
const {
  AndroidConfig,
  withAndroidColors,
  withAndroidColorsNight,
  withAndroidStyles,
  withMainActivity,
} = require("expo/config-plugins");

/** The app's ink (`src/ui/palette.ts`: the light and the dark theme's `ink`). */
const INK = { light: "#0d0d0f", dark: "#f1f1f3" };
const COLOR = "appInk";

/** The top bar's style, a resource of the app's own over AppCompat's toolbar. */
const TOOLBAR_STYLE = { name: "AppToolbar", parent: "Widget.AppCompat.Toolbar" };

/**
 * Material 3's small app bar, 64dp tall. The toolbar sizes its content by its buttons, which it measures at
 * `maxButtonHeight` (AppCompat's 56dp): the system's top inset is padding inside the bar, so its minimum height alone
 * would leave that content 56 tall under the clock. The back arrow sits in the middle of the bar, and the title starts
 * right after it (`contentInsetStartWithNavigation` 0, as Material's own toolbar style; no title margin), at 56dp,
 * where Material 3 puts it.
 */
const TOOLBAR_ITEMS = [
  { name: "android:minHeight", value: "64dp" },
  { name: "maxButtonHeight", value: "64dp" },
  { name: "buttonGravity", value: "center_vertical" },
  { name: "contentInsetStartWithNavigation", value: "0dp" },
  { name: "titleMarginStart", value: "0dp" },
];

/** The theme's items: the accent and the controls' active color, the bar's contrast strip off, and the top bar. */
const THEME_ITEMS = [
  { name: "colorAccent", value: `@color/${COLOR}` },
  { name: "colorControlActivated", value: `@color/${COLOR}` },
  // With the contrast strip off, React Native leaves the navigation icons to the theme on Android 10+.
  // AppCompat's DayNight parent resolves this at launch even on phones with three-button navigation.
  { name: "android:windowLightNavigationBar", value: "?attr/isLightTheme", targetApi: "27" },
  { name: "android:enforceNavigationBarContrast", value: "false", targetApi: "29" },
  { name: "toolbarStyle", value: `@style/${TOOLBAR_STYLE.name}` },
];

/** `items` set on the style `parent` (created when missing), any earlier value of theirs replaced. */
const withItems = (styles, parent, items) =>
  items.reduce((xml, item) => AndroidConfig.Styles.assignStylesValue(xml, { add: true, parent, ...item }), styles);

/** The app theme's styles with these items set, and the top bar's style they point to. */
function withThemeItems(styles) {
  const themed = withItems(styles, AndroidConfig.Styles.getAppThemeGroup(), THEME_ITEMS);
  return withItems(themed, TOOLBAR_STYLE, TOOLBAR_ITEMS);
}

// Expo keeps MainActivity alive across uiMode changes. The window reads its theme once, so
// changing Appearance inside the app must also update the buttons on the existing window.
const NAV_MARK = "// agentes.chat: navigation button contrast";
function withNavigationContrast(activity) {
  if (activity.includes(NAV_MARK)) return activity;
  return AndroidConfig.CodeMod.appendContentsInsideDeclarationBlock(
    activity,
    "override fun onCreate",
    `  ${NAV_MARK}
    addOnConfigurationChangedListener { config ->
      val night = config.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK
      androidx.core.view.WindowCompat.getInsetsController(window, window.decorView)
        .isAppearanceLightNavigationBars = night != android.content.res.Configuration.UI_MODE_NIGHT_YES
    }
  `,
  );
}

const withInk = (value) => (cfg) => {
  cfg.modResults = AndroidConfig.Colors.assignColorValue(cfg.modResults, { name: COLOR, value });
  return cfg;
};

module.exports = (config) => {
  let out = withAndroidColors(config, withInk(INK.light));
  out = withAndroidColorsNight(out, withInk(INK.dark));
  out = withMainActivity(out, (cfg) => {
    cfg.modResults.contents = withNavigationContrast(cfg.modResults.contents);
    return cfg;
  });
  return withAndroidStyles(out, (cfg) => {
    cfg.modResults = withThemeItems(cfg.modResults);
    return cfg;
  });
};

module.exports.INK = INK;
module.exports.THEME_ITEMS = THEME_ITEMS;
module.exports.TOOLBAR_STYLE = TOOLBAR_STYLE;
module.exports.TOOLBAR_ITEMS = TOOLBAR_ITEMS;
module.exports.withThemeItems = withThemeItems;
module.exports.withNavigationContrast = withNavigationContrast;
