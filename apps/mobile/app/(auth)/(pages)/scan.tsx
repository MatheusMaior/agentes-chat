import { checkServer, parseConnectLink, refusedHttpHost, serverHost } from "@agenteschat/client/lib/server";
import { skyHourOf, workspaceInk } from "@agenteschat/ui/sky/workspace";
import { Camera, CameraView } from "expo-camera";
import { type NativeStackNavigationOptions, Stack, usePathname } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppState, Linking, Pressable, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AgentAvatar } from "@/agent/AgentAvatar";
import { createScanAccess, type ScanAccess, scanAddressRoute } from "@/features/auth/scan-access";
import { Quiet } from "@/features/auth/sign-in-parts";
import { ALLOW_HTTP } from "@/lib/server";
import { AuthScaffold } from "@/ui/auth/AuthScaffold";
import { Button } from "@/ui/Button";
import { Glass } from "@/ui/Glass";
import { haptics } from "@/ui/haptics";
import { Icon } from "@/ui/Icon";
import { router } from "@/ui/navigation";
import { Text } from "@/ui/Text";
import { useReducedMotion } from "@/ui/theme";

/** The target: a square of this side, its four corners marked. */
const TARGET = 236;
/** Each corner is an L of three 4-point pixels, the app's own grid. */
const PX = 4;
/** How long the read card stays at least, so the moment reads before the confirmation comes. */
const READ_MS = 900;
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
const CARD_IN = FadeInDown.duration(240).easing(EASE_OUT);
const LINE_OUT = FadeOut.duration(160).easing(EASE_OUT);
const CORNERS_IN = FadeIn.duration(300).easing(EASE_OUT);
/**
 * The read locks on: the four corners close in on the code, a short settle with a hint of give (the code "caught"),
 * on the same frame as the success tap. The scale is the corners', never the camera's.
 */
const LOCKED = 0.86;
const LOCK = { duration: 380, dampingRatio: 0.78 } as const;
/** The camera's bar: clear, its back button white over the picture whatever the theme. */
const OVER_CAMERA: NativeStackNavigationOptions = { headerTintColor: "white" };

/**
 * Escanear QR code: the camera, a target of four pixel corners and one glass line of help. Reads QR codes only. A
 * connect link turns the corners the color of that server's sky and puts its card over the line (the agent at work,
 * the address, "Conferindo o servidor…"), then goes on to its confirmation (`/connect`): the app never changes server
 * on a read alone. Any other code says it isn't one of ours.
 */
export default function Scan() {
  const { t } = useTranslation();
  const path = usePathname();
  const typeAddress = () => router.dismissTo(scanAddressRoute(path));
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [access, setAccess] = useState<ScanAccess>("loading");
  const [permissions] = useState(() => createScanAccess(Camera, setAccess));
  const [notOurs, setNotOurs] = useState(false);
  // A code of a server set up without HTTPS: its host, for the line that says the app needs https.
  const [httpHost, setHttpHost] = useState<string | null>(null);
  const [read, setRead] = useState<{ server: string; token?: string } | null>(null);
  const done = useRef(false);
  const lock = useSharedValue(1);
  const lockStyle = useAnimatedStyle(() => ({ transform: [{ scale: lock.value }] }));

  // Android keeps the app running when the camera is allowed in Settings.
  useEffect(() => {
    permissions.check();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") permissions.check();
    });
    return () => {
      sub.remove();
      permissions.cancel();
    };
  }, [permissions]);

  // Read: the server is asked once here (the confirmation asks again), and the card stays its moment either way.
  useEffect(() => {
    if (!read) return;
    let alive = true;
    const started = Date.now();
    void checkServer(read.server)
      .catch(() => null)
      .then(() => {
        if (!alive) return;
        const wait = Math.max(0, READ_MS - (Date.now() - started));
        setTimeout(() => {
          if (alive) router.replace({ pathname: "/connect", params: read });
        }, wait);
      });
    return () => {
      alive = false;
    };
  }, [read]);

  if (access === "loading") return <AuthScaffold />;
  if (access !== "camera") {
    const act = () => {
      if (access === "settings") {
        void Linking.openSettings().catch(() => setAccess("retry"));
        return;
      }
      setAccess("loading");
      permissions.check(access === "allow" ? "ask" : "retry");
    };
    const denied = access === "settings";
    return (
      <AuthScaffold
        title={denied ? t("mobile.auth.scan.deniedTitle") : t("mobile.auth.scan.cameraTitle")}
        subtitle={denied ? t("mobile.auth.scan.deniedText") : t("mobile.auth.scan.cameraText")}
      >
        <Button
          variant="primary"
          wide
          label={access === "retry" ? t("mobile.common.retry") : t(`mobile.auth.scan.${access}`)}
          onPress={act}
        />
        <Quiet label={t("mobile.auth.scan.typeAddress")} onPress={typeAddress} />
      </AuthScaffold>
    );
  }

  const host = read ? serverHost(read.server) : "";
  // The corners take the tone of that server's sky once read: dusk on a team's own, day on the Cloud.
  const tone = read ? workspaceInk(skyHourOf(host), "#000000").bright : "#ffffff";

  return (
    <View style={styles.screen}>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
        onBarcodeScanned={({ data }) => {
          if (done.current) return;
          const link = parseConnectLink(data, { allowHttp: ALLOW_HTTP });
          if (!link) {
            setHttpHost(refusedHttpHost(data, { allowHttp: ALLOW_HTTP }));
            return setNotOurs(true);
          }
          done.current = true;
          // The read is the moment: the corners lock on and take the server's color, with one success tap on that
          // frame; nothing more until the confirmation.
          if (!reduced) lock.value = withSpring(LOCKED, LOCK);
          haptics.success();
          setRead(link);
        }}
      />
      <View style={styles.center} pointerEvents="none">
        <Animated.View style={lockStyle}>
          <Animated.View
            key={read ? "read" : "aim"}
            entering={reduced ? undefined : CORNERS_IN}
            style={styles.target}
            aria-hidden
          >
            <Corner tone={tone} at="tl" />
            <Corner tone={tone} at="tr" />
            <Corner tone={tone} at="br" />
            <Corner tone={tone} at="bl" />
          </Animated.View>
        </Animated.View>
      </View>
      {/* The system's back over the camera, in white: the bar is clear over the picture. */}
      <Stack.Screen options={OVER_CAMERA} />
      {read ? (
        <Animated.View
          entering={reduced ? undefined : CARD_IN}
          style={[styles.card, { bottom: insets.bottom + 24 }]}
          accessibilityLiveRegion="polite"
        >
          <Glass style={styles.cardGlass}>
            <AgentAvatar agent={{ color: "sky", eyes: "round", id: "agentes" }} size={36} mode="run" />
            <View style={styles.cardText}>
              <Text variant="body" numberOfLines={1} ellipsizeMode="middle" style={styles.bold}>
                {host}
              </Text>
              <Text variant="footnote" tone="muted" numberOfLines={1}>
                {t("mobile.auth.connect.checking")}
              </Text>
            </View>
            <Icon name="check" size={18} color={tone} />
          </Glass>
        </Animated.View>
      ) : (
        <Animated.View
          exiting={reduced ? undefined : LINE_OUT}
          style={[styles.hint, { bottom: insets.bottom + 24 }]}
          accessibilityLiveRegion="polite"
        >
          <Glass style={styles.hintGlass}>
            <Text variant="subhead" tone={notOurs ? "danger" : undefined} style={styles.hintText}>
              {httpHost
                ? t("mobile.auth.scan.needsHttps", { host: httpHost })
                : notOurs
                  ? t("mobile.auth.scan.notOurs")
                  : t("mobile.auth.scan.hint")}
            </Text>
          </Glass>
          {/* Dismiss to the existing form when possible so a partially typed address survives. */}
          <Pressable
            onPress={typeAddress}
            accessibilityRole="button"
            hitSlop={12}
            style={({ pressed }) => [styles.type, pressed && styles.pressed]}
          >
            <Text variant="subhead" style={styles.typeText}>
              {t("mobile.auth.scan.typeAddress")}
            </Text>
          </Pressable>
        </Animated.View>
      )}
    </View>
  );
}

/** One corner of the target: an L of three pixels (two along each edge, one shared), in `tone`. */
function Corner({ tone, at }: { tone: string; at: "tl" | "tr" | "br" | "bl" }) {
  const top = at === "tl" || at === "tr";
  const left = at === "tl" || at === "bl";
  // The L sits in its corner of the target, its arms along the two edges that meet there.
  const place: ViewStyle = {
    top: top ? 0 : undefined,
    bottom: top ? undefined : 0,
    left: left ? 0 : undefined,
    right: left ? undefined : 0,
  };
  return (
    <View style={[styles.corner, place]}>
      <View style={[styles.arm, place, { width: PX * 3, height: PX, backgroundColor: tone }]} />
      <View style={[styles.arm, place, { width: PX, height: PX * 3, backgroundColor: tone }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "black" },
  center: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  target: { width: TARGET, height: TARGET },
  corner: { position: "absolute", width: PX * 3, height: PX * 3 },
  arm: { position: "absolute" },
  hint: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  hintGlass: { borderRadius: 20, paddingHorizontal: 16, paddingVertical: 10, maxWidth: "100%" },
  hintText: { textAlign: "center" },
  type: { marginTop: 16, minHeight: 44, justifyContent: "center" },
  typeText: { color: "white", fontWeight: "600" },
  pressed: { opacity: 0.6 },
  card: { position: "absolute", left: 16, right: 16 },
  cardGlass: {
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  cardText: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
});
