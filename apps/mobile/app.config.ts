import type { ConfigContext, ExpoConfig } from "expo/config";
import versions from "./versions.json";

/**
 * The app's Expo config. Builds: the "Android build" and "iOS build" workflows on GitHub Actions (see README.md).
 * The native projects are made from this file by `expo prebuild` and never committed.
 * - `EXPO_PUBLIC_API_URL`: the server the app talks to by default (production); people can pick their own.
 * - `EAS_PROJECT_ID`: overrides the EAS project, for those who build with EAS; defaults to ours on expo.dev.
 * - `APP_VARIANT`: "development" | "preview" | "production" (from the workflow), so the three install
 *   side by side.
 * - `GOOGLE_SERVICES_JSON`: path to Firebase's google-services.json, for push on Android (FCM).
 * - `ANDROID_VERSION_CODE`: the build's version code, set by the Android workflow (EAS numbers its own builds).
 * - `APPLE_TEAM_ID`: the Apple team that signs the iOS app and its share extension (a build setting, never in the
 *   repo).
 * - `APP_ID`: the bundle id (iOS) and package (Android) the app is built under; defaults to `chat.agentes.app`. Who
 *   builds and signs the app under their own Apple team or Play account sets their own, since those ids belong to
 *   one account each. The share extension, the widget and the app group follow it. The variant's suffix still
 *   applies.
 * - `IOS_BUILD_NUMBER`: the build's number on iOS, set by the iOS workflow.
 * - `APP_PLATFORM`: "ios" | "android", set by each build workflow (EAS says it in `EAS_BUILD_PLATFORM`): which of the
 *   two versions in versions.json the build takes.
 *
 * The New Architecture is the only one since SDK 55, so there is no `newArchEnabled` flag any more
 * (the SDK 58 config type no longer has it). Edge-to-edge on Android is likewise always on.
 */
const variant = process.env.APP_VARIANT ?? "production";
/**
 * The app's version in each store, raised on its own by that store's build workflow (ios.yml, android.yml: `release` =
 * fix/feature/major, as the desktop app's), so a release of one never moves the other's.
 */
const platform = process.env.APP_PLATFORM ?? process.env.EAS_BUILD_PLATFORM;
const version = platform === "android" ? versions.android : versions.ios;
/**
 * Whether a call rings over the lock screen on Android (ADR 0298): Google Play wants its use declared before a build
 * may ask for it (`USE_FULL_SCREEN_INTENT`). Without it a call rings as a banner. `true` once production's is.
 */
const RINGS_FULL_SCREEN = variant === "preview";
const suffix = variant === "production" ? "" : `.${variant}`;
const appId = process.env.APP_ID || "chat.agentes.app";
const apiUrl = process.env.EXPO_PUBLIC_API_URL ?? "https://app.agentes.chat";
// Links to this host open the app (universal links / App Links); the server publishes the matching /.well-known
// files (apps/server/src/app-links.ts).
const linkHost = new URL(apiUrl).host;

/**
 * The website's pages that open the app on Android (its intent filters; `*` is any text), the same list the server
 * gives iOS (`APP_LINK_PATHS` in apps/server/src/app-links.ts, a test keeps them equal): what the app has a screen for
 * (`appLinkFromUrl`, src/features/links/app-links.ts). Settings sections are listed one by one: Android can't
 * leave a page out of a filter, and billing (Stripe returns there) must stay the website's. A change here reaches
 * phones only with a new build.
 */
export const APP_LINK_PATTERNS = [
  "/invite/*",
  "/reset-password",
  "/signup",
  "/surface-link",
  "/org/*/home",
  "/org/*/dashboards",
  "/org/*/dashboards/*",
  "/org/*/c/*",
  "/org/*/dm/*",
  "/org/*/threads",
  "/org/*/threads/*",
  "/org/*/agents/*",
  "/org/*/approvals",
  "/org/*/proposals",
  "/org/*/task-manager",
  "/org/*/notifications",
  "/org/*/issues",
  "/org/*/issues/*",
  "/org/*/routines",
  "/org/*/search",
  "/org/*/drive",
  "/org/*/drive/*",
  "/org/*/wiki",
  "/org/*/wiki/*",
  "/org/*/members",
  "/org/*/settings",
  "/org/*/settings/account",
  "/org/*/settings/appearance",
  "/org/*/settings/notifications",
  "/org/*/settings/links",
  "/org/*/settings/apps",
  "/org/*/settings/general",
  "/org/*/settings/members",
  "/org/*/settings/invites",
  "/org/*/settings/audit",
  "/org/*/settings/access",
  "/org/*/settings/connectors",
  "/org/*/settings/skills",
  "/org/*/settings/keys",
  "/org/*/settings/storage",
  "/org/*/settings/computers",
  "/org/*/settings/devices",
  "/org/*/settings/usage",
  "/org/*/settings/import",
  "/org/*/settings/media",
  "/org/*/settings/approvals",
  "/org/*/settings/right_hand",
  "/org/*/settings/roles",
  "/org/*/settings/vault",
  "/org/*/settings/about",
  "/org/*/settings/computers/*",
  "/org/*/settings/devices/*",
];
/** The app icons (ADR 0179), one folder each: packages/ui/scripts/app-icons.mjs writes them. */
const ICONS = "./assets/app-icons";
// Our EAS project on expo.dev (not a secret: it only names the project).
const projectId = process.env.EAS_PROJECT_ID ?? "8514d5b3-87e0-4980-89a0-4c692f6f4702";
// expo-image-picker and expo-camera both set iOS's camera text: one text for every use (pictures, QR codes, calls).
const CAMERA_USE = "To take pictures for your conversations, scan QR codes and show you on camera in calls.";

/**
 * Paths the app no longer has, sent where they live now so a stale link, notification or restored URL never lands on
 * "not found": the old Threads tab (`agenteschat://threads`) to its list, pushed over the tabs (the Drive took its
 * tab: ADR 0035, addendum of 2026-11-29). expo-router applies these to deep links and to in-app navigation alike.
 */
export const LEGACY_REDIRECTS = [{ source: "/threads", destination: "/conversations/threads" }];

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: variant === "production" ? "agentes" : `agentes ${variant}`,
  slug: "agentes",
  scheme: "agenteschat",
  version,
  // Upright everywhere (the plugin below); only the agent's screen, in control, lies down (`useSideways`).
  orientation: "default",
  // The icon the app ships with (ADR 0179): the agent leaning in, Espiando, on the night sky (packages/client's
  // `PHONE_APP_ICON`); the others a person may pick are added by ./plugins/with-app-icons. All of them come from
  // packages/ui/scripts/app-icons.mjs.
  icon: `${ICONS}/peekNight/ios.png`,
  userInterfaceStyle: "automatic",
  ios: {
    bundleIdentifier: `${appId}${suffix}`,
    ...(process.env.APPLE_TEAM_ID ? { appleTeamId: process.env.APPLE_TEAM_ID } : {}),
    ...(process.env.IOS_BUILD_NUMBER ? { buildNumber: process.env.IOS_BUILD_NUMBER } : {}),
    // Light, dark and tinted (iOS 18).
    icon: {
      light: `${ICONS}/peekNight/ios.png`,
      dark: `${ICONS}/peekNight/ios-dark.png`,
      tinted: `${ICONS}/peekNight/ios-tinted.png`,
    },
    // On iPad too, as a tablet app: every orientation and Split View (no full-screen requirement), the large-screen
    // layout of ADR 0212 (two panes from 600 points, `homeOrientation` free there); also what lets it resize on a Mac.
    supportsTablet: true,
    usesAppleSignIn: true,
    associatedDomains: [`applinks:${linkHost}`],
    config: { usesNonExemptEncryption: false },
  },
  android: {
    package: `${appId}${suffix}`,
    // Firebase's config comes from the build's environment, so the public repo carries none and a self-built app
    // brings its own Firebase project.
    ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
    ...(process.env.ANDROID_VERSION_CODE ? { versionCode: Number(process.env.ANDROID_VERSION_CODE) } : {}),
    // Two layers (the night sky, the agent), so the launcher's mask and motion cut them like the iOS icon, and the
    // agent alone in one color for Android 13's themed icons.
    adaptiveIcon: {
      foregroundImage: `${ICONS}/peekNight/android-foreground.png`,
      backgroundImage: `${ICONS}/peekNight/android-background.png`,
      monochromeImage: `${ICONS}/peekNight/android-monochrome.png`,
      backgroundColor: "#03101f",
    },
    predictiveBackGestureEnabled: false,
    ...(RINGS_FULL_SCREEN ? { permissions: ["android.permission.USE_FULL_SCREEN_INTENT"] } : {}),
    // Never read the phone's photos: the image picker is Android's photo picker and Salvar em Fotos only adds
    // (MediaStore needs no permission for it). Google Play asks a justification for the media reads, so keep them out
    // even if a library's manifest brings them. Playing in the background is wanted (a voice message, an audio file or
    // a video goes on with the app away, shown in the media notification): its media-playback foreground service
    // (`expo-audio` and `expo-video` below) is declared in the Play Console's foreground service form, with a video.
    blockedPermissions: [
      "android.permission.READ_MEDIA_IMAGES",
      "android.permission.READ_MEDIA_VIDEO",
      "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
      // Location only while in use (expo-location below): never in the background, never as a foreground service.
      "android.permission.ACCESS_BACKGROUND_LOCATION",
      "android.permission.FOREGROUND_SERVICE_LOCATION",
      // Nor from a library's manifest, while it isn't declared.
      ...(RINGS_FULL_SCREEN ? [] : ["android.permission.USE_FULL_SCREEN_INTENT"]),
    ],
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        data: APP_LINK_PATTERNS.map((pattern) => ({
          scheme: "https",
          host: linkHost,
          pathPattern: pattern.replace(/\*/g, ".*"),
        })),
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
  },
  // Native permission texts (the OS shows them before the app's i18n runs). Only ready languages
  // (@agenteschat/i18n/locale), here and in `supportedLocales`: the stores list these as the app's languages.
  locales: {
    en: "./assets/locales/en.json",
    "pt-BR": "./assets/locales/pt-BR.json",
    es: "./assets/locales/es.json",
    fr: "./assets/locales/fr.json",
    de: "./assets/locales/de.json",
    it: "./assets/locales/it.json",
    nl: "./assets/locales/nl.json",
    ja: "./assets/locales/ja.json",
    ko: "./assets/locales/ko.json",
    "zh-Hans": "./assets/locales/zh-Hans.json",
    id: "./assets/locales/id.json",
    tr: "./assets/locales/tr.json",
    pl: "./assets/locales/pl.json",
    ru: "./assets/locales/ru.json",
  },
  plugins: [
    ["expo-router", { redirects: LEGACY_REDIRECTS }],
    ["expo-screen-orientation", { initialOrientation: "PORTRAIT_UP" }],
    "expo-secure-store",
    // Every ready language, so Android 13+ and iOS offer it as the app's own language.
    [
      "expo-localization",
      {
        supportedLocales: ["en", "pt-BR", "es", "fr", "de", "it", "nl", "ja", "ko", "zh-Hans", "id", "tr", "pl", "ru"],
      },
    ],
    "expo-web-browser",
    "expo-apple-authentication",
    [
      "expo-splash-screen",
      {
        // The first frame of the splash (src/features/launch): same image, size and background as the app (white in
        // light), so the hand-over doesn't show. Keep LOGO in launch/logic.ts in step.
        image: "./assets/images/splash-icon.png",
        imageWidth: 120,
        resizeMode: "contain",
        backgroundColor: "#ffffff",
        dark: { image: "./assets/images/splash-icon.png", backgroundColor: "#000000" },
      },
    ],
    [
      // Pushes come straight from Firebase and from Apple with the system's own token (ADR 0152, ADR 0178). The
      // plugin's `aps-environment` entitlement stays as it is: the profile that signs an iPhone build decides which
      // of Apple's push environments its tokens belong to (a store build's is production), and the app reads that
      // from the profile when it registers (src/lib/push.ts).
      "expo-notifications",
      {
        icon: "./assets/images/notification-icon.png",
        color: "#0063d1",
      },
    ],
    // Android release builds signed with the upload key from the environment (the Android build workflow).
    "./plugins/with-android-release-signing",
    // Android speed, each plugin says why: a baseline profile compiled ahead of time (and installed outside Google
    // Play), release builds without unused resources.
    "./plugins/with-android-baseline-profile",
    "./plugins/with-android-shrink-resources",
    // Native early DNS/TCP/TLS preconnect at process launch (modules/app-perf), before JS evaluates.
    "./plugins/with-native-preconnect",
    // No location service on Android: expo-location's manifest brings two, the app starts neither (the plugin says why).
    "./plugins/with-android-no-location-service",
    // What Android draws itself (a field's cursor and handles, a system dialog) in the app's ink, and no translucent
    // strip over the tab bar with three-button navigation.
    "./plugins/with-android-theme",
    [
      // The two brand fonts are part of the app (iOS's UIAppFonts, Android's assets/fonts), so the first screen draws
      // with them without loading them first. Each system finds them by another name: iOS by the font's own
      // PostScript name ("FunnelDisplay-Light", "DotoRounded-SemiBold"), Android by the file's name
      // ("FunnelDisplay-Light", "Doto-Rond100-SemiBold").
      "expo-font",
      { fonts: ["./assets/fonts/FunnelDisplay-Light.ttf", "./assets/fonts/Doto-Rond100-SemiBold.ttf"] },
    ],
    // The app icons a person may pick (ADR 0179): iOS's alternate icons and Android's launcher aliases.
    "./plugins/with-app-icons",
    [
      "expo-image-picker",
      {
        photosPermission: "To send pictures in your conversations.",
        cameraPermission: CAMERA_USE,
      },
    ],
    [
      // Escanear QR code (Seu servidor): QR codes only, so no microphone.
      "expo-camera",
      { cameraPermission: CAMERA_USE, microphonePermission: false, recordAudioAndroid: false },
    ],
    [
      // Mensagens de voz (ADR 0100): the app records only while the person holds or locks the button. What plays goes
      // on in the background, as a messaging app's voice notes (iOS: the audio background mode; Android: the
      // media-playback service behind the media notification), with the system's controls (`voice/playback.ts`).
      "expo-audio",
      {
        // Calls too (ADR 0297): one text for both uses.
        microphonePermission: "To record voice messages and to talk in calls.",
        recordAudioAndroid: true,
        enableBackgroundPlayback: true,
      },
    ],
    [
      // An agent's location request (ADR 0277): the point is read once, while the app is open, only when the person
      // taps Share on the request. While in use only: no Always texts, no motion, no temporary full accuracy, no
      // background location or location service on Android (their permissions blocked above, the library's services
      // removed by ./plugins/with-android-no-location-service).
      "expo-location",
      {
        locationWhenInUsePermission: "To share your location with an agent, only when you tap Share on its request.",
        locationAlwaysAndWhenInUsePermission: false,
        locationAlwaysPermission: false,
        motionUsagePermission: false,
        locationFullAccuracyPermission: false,
      },
    ],
    // A video in the viewer goes on with the app away, in the system's controls (Now Playing, the media notification);
    // no picture in picture.
    ["expo-video", { supportsBackgroundPlayback: true, supportsPictureInPicture: false }],
    // Calls (ADR 0297): the call library's native parts (its WebRTC build comes from its own pod source). The call's
    // microphone and camera go on in the background through iOS's audio mode (expo-audio's) and, on Android, the
    // call's foreground service (modules/call-service, which declares its permissions).
    "@livekit/react-native-expo-plugin",
    // The app can re-read chosen widgets when the OS gives it time in the background (ADR 0307).
    "expo-background-task",
    // The Home Screen widget uses the Live Activity's extension. Runs after expo-widgets writes its files.
    "./plugins/with-home-widgets",
    // The agents at work in the Dynamic Island and on the Lock Screen (ADR 0210): a widget extension
    // (`<bundle id>.ExpoWidgetsTarget`, in the app group `group.<bundle id>`) for the Live Activity the server starts,
    // updates and ends by push; `frequentUpdates` lets those pushes come as often as an agent moves on.
    [
      "expo-widgets",
      {
        enablePushNotifications: true,
        frequentUpdates: true,
        widgets: [
          {
            name: "DashboardWidget",
            displayName: "Dashboard widget",
            description: "See the latest data from a dashboard.",
            ios: { supportedFamilies: ["systemSmall", "systemMedium"] },
            android: null,
          },
        ],
      },
    ],
    // The Apple Watch app and its complications (ADR 0279): two watchOS targets built from apps/mobile/watch, the app
    // embedded in this one. The iPhone hands it the session (modules/watch-link).
    "./plugins/with-watch-app",
    // The sender's face on a push, in place of the app's icon (ADR 0071, addendum of 2026-12-10): a notification
    // service extension built from apps/mobile/notification-service, which reads the faces the app saves in the app
    // group (modules/push-faces), and the Communication Notifications entitlement.
    "./plugins/with-notification-service",
    // The share extension reads as the app in the share sheet. Before expo-share-intent, so it runs once the
    // extension's files are written (a project's changes run from the last plugin to the first).
    "./plugins/with-share-extension-name",
    // The agents a person sends to, among the share sheet's suggestions (ADR 0213): the app declares the intent it
    // donates, the extension the suggestions it takes and passes the one picked on to the app. Also before
    // expo-share-intent, for the same reason.
    "./plugins/with-share-suggestions",
    [
      // "Compartilhar com…": the app in the system's share sheet (an iOS share extension and Android's send intents),
      // for photos, videos, files, links and text; what arrives opens the agent picker (src/features/share). The
      // extension shares the app's URL scheme; it reaches phones only with a new native build. No
      // `iosShareExtensionName`: it also names the extension's Xcode target, and the app's name there is the app's
      // own target, so the extension was never made (plugins/with-share-extension-name.js gives it its name).
      "expo-share-intent",
      {
        iosActivationRules: {
          NSExtensionActivationSupportsText: true,
          NSExtensionActivationSupportsWebURLWithMaxCount: 1,
          NSExtensionActivationSupportsWebPageWithMaxCount: 1,
          NSExtensionActivationSupportsImageWithMaxCount: 10,
          NSExtensionActivationSupportsMovieWithMaxCount: 10,
          NSExtensionActivationSupportsFileWithMaxCount: 10,
        },
        androidIntentFilters: ["text/*", "image/*", "video/*", "application/*"],
        androidMultiIntentFilters: ["image/*", "video/*", "*/*"],
      },
    ],
    [
      // Salvar em Fotos: add-only access (the read text matches expo-image-picker's). No granular reads on Android:
      // saveToPhotos asks write-only, which needs none from Android 13 on.
      "expo-media-library",
      {
        photosPermission: "To send pictures in your conversations.",
        savePhotosPermission: "To save pictures from your conversations to Photos.",
        granularPermissions: [],
      },
    ],
  ],
  experiments: { typedRoutes: false },
  extra: {
    apiUrl,
    variant,
    // The Xcode an iOS build was made with ("1620", "16C5032a"), for its error reports: expo-constants writes the
    // config the app reads in one of the build's Xcode phases, where Xcode sets these; absent anywhere else.
    ...(process.env.XCODE_VERSION_ACTUAL
      ? { xcode: { version: process.env.XCODE_VERSION_ACTUAL, build: process.env.XCODE_PRODUCT_BUILD_VERSION } }
      : {}),
    ...(projectId ? { eas: { projectId } } : {}),
  },
  runtimeVersion: { policy: "appVersion" },
});
