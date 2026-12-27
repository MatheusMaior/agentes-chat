// With EXPO_PUBLIC_PICTURES (metro.config.js), the made-up workspace's host, which loads before anything else.
import "@/lib/pictures";
import { keys, type Me, meQuery, useApi, useAuthConfig } from "@agenteschat/client";
import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { joinInstead } from "@agenteschat/client/lib/guards";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type Href,
  type NativeStackNavigationOptions,
  ThemeProvider as NavigationThemeProvider,
  Stack,
  usePathname,
  useSegments,
} from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";
import Animated from "react-native-reanimated";
import { Entering } from "@/features/auth/Entering";
import { forgetInvite, loadPendingInvite, waitingAsk } from "@/features/auth/invite";
import { resumesAsk } from "@/features/auth/invite-steps";
import { CallTop } from "@/features/calls/CallBar";
import { AfterLaunch } from "@/features/launch/after-launch";
import { LaunchSplash } from "@/features/launch/LaunchSplash";
import { markLaunched, markShown, useComing } from "@/features/launch/launched";
import { isStill, stillHref } from "@/features/links/landing";
import { takeLink } from "@/features/links/pending";
import {
  endOnboarding,
  isRootPage,
  ONBOARDING_ROUTE,
  openOnboarding,
  ROOT_PARAM,
  useOnboardingFlow,
} from "@/features/onboarding/draft";
import { ServerDownPanel, useServerDown } from "@/features/server/ServerDown";
import { ScreenError } from "@/features/shared/ScreenError";
import { useAnalytics } from "@/lib/analytics";
import { startupRequestCount } from "@/lib/api";
import { catchGlobalErrors, setErrorScope, startErrorReports } from "@/lib/error-reports";
import { keepLastCrash } from "@/lib/last-crash";
import { newWorkspaceDone, newWorkspaceMade, newWorkspaceShown, useNewWorkspaceAsk } from "@/lib/new-workspace";
import { enteringShown, firstRunMounted, joinFirstOf, suspendedOf } from "@/lib/org-choice";
import { followScreens } from "@/lib/orientation";
import { countStartupFrom, markReady } from "@/lib/perf";
// Measuring builds only: a launch argument opens a link inside the app (`perf-bench`), the threads' frames are watched
// and a scripted walk can run (`perf-watch`). Inert in store builds.
import "@/lib/perf-bench";
import "@/lib/perf-watch";
import { useServer } from "@/lib/server";
import { snapshotStats } from "@/lib/snapshot";
import { AppProviders } from "@/providers/AppProviders";
import { useOrgGate } from "@/providers/org";
import { useSession } from "@/providers/session";
import { DeletingAccount } from "@/ui/auth/DeletingAccount";
import { SuspendedWorkspace } from "@/ui/auth/SuspendedWorkspace";
import { coverBarOptions, router, useNavigationTheme, usePushedOptions, useSideInsets } from "@/ui/navigation";
import { useTheme } from "@/ui/theme";

void SplashScreen.preventAutoHideAsync().catch(() => {});
// It goes at once: the splash under it starts as the same picture and moves from there, which a fade would show double.
SplashScreen.setOptions({ duration: 0, fade: false });
// Upright on a phone's screen, free on a large one (`homeOrientation`), everywhere but the agent's screen
// (`useSideways`). iOS starts upright (the plugin); from here a large screen frees it, and opening or closing an iPhone
// Duo moves the app to the other screen's way.
followScreens();
keepLastCrash();
catchGlobalErrors();
// An iPhone draws the faces with Skia, whose native half is made on the main thread while JavaScript waits for it. Now
// nothing is drawn there yet and that is at once: asked for by the home's first face, it waited until that thread had
// put up the whole home.
if (Platform.OS === "ios") require("@shopify/react-native-skia");
// The launch's report (`@/lib/perf`) reads how the saved home and the first seconds' requests went.
countStartupFrom(() => ({ snapshot: snapshotStats(), requests: startupRequestCount() }));

/** The launch image never stays longer than this over an app that is ready. */
const LATE_HIDE_MS = 1000;

/**
 * Root: the providers, then the session gate. What breaks while drawing outside `(app)`'s own boundary (the sign-in
 * screens, the server and scan screens, an invitation, a reset, connect, not-found, the first run's steps, and the
 * splash, suspended and entering overlays) gets the same screen, "Tentar de novo" drawing it again, instead of the app
 * closing.
 */
export default function RootLayout() {
  return (
    <AppProviders>
      <ErrorBoundary fallback={(error, reset) => <ScreenError error={error as Error} retry={async () => reset()} />}>
        <Gate />
      </ErrorBoundary>
    </AppProviders>
  );
}

/** The signed-in person's id, account deletion and the invitation they join instead of a first run: all the root gate reads of `me`. */
const gateMeOf = (me: Me | null) => ({
  userId: me?.user.id,
  deletion: me?.user.deletion,
  join: me ? joinInstead(me) : null,
});

/**
 * Signed out → `(auth)`; signed in → `(app)` (the screens, which wait for the organization themselves). The
 * splash (`LaunchSplash`) stays up until the session and the organization are known (the brand fonts are in the
 * app's build, ready before the first frame), so nobody sees a flash of the wrong side. Exactly one group is open at
 * any moment: with both guarded (e.g. signed in while the organization still loads), expo-router sends the guarded
 * screen to the first open route, `+not-found`, and the app would stay there once the organization arrived. While
 * the session is still being read (the saved one comes out of SecureStore a moment after launch) `(app)` is the open
 * one, so the URL the app opened with ("/", a push's conversation) is kept: closing it then sent "/" to `+not-found`,
 * still on screen when the session arrived ("Não achamos isso" on every launch). Each side sends a closed screen to
 * the other's start.
 */
function Gate() {
  const session = useSession();
  const org = useOrgGate();
  const { colors, scheme } = useTheme();
  const navigationTheme = useNavigationTheme();
  const signedIn = session.signedIn;
  const inApp = signedIn || session.pending;
  // The server down or out of reach (a self-hosted one, often): the splash stays and says so, never the first run.
  const down = useServerDown(signedIn && !session.pending);
  const ready = !session.pending && (!signedIn || !org.loading) && down === null;
  useEffect(() => {
    if (ready) markReady();
  }, [ready]);
  // The account was deleted and waits for its date: its own screen, over everything else. Only what the gate reads of
  // `me`, so a write to the rest (a workspace's look, a preference) doesn't draw the whole app again. A cleared cache
  // (signing in or out) reaches it with the session and the organization's gate, which draw it again.
  const me = useQuery({ ...meQuery(useApi()), select: gateMeOf });
  const userId = me.data?.userId;
  const orgId = org.state?.orgId;
  useEffect(() => setErrorScope({ orgId, userId }), [orgId, userId]);
  // Product analytics where the server collects (ADR 0274): each screen by its route's template.
  useAnalytics();
  const accountDeletion = ready && signedIn ? me.data?.deletion : undefined;
  // A workspace being deleted opens as ever, read-only, under its notice (ADR 0088 §7): only a suspension covers it.
  const suspended = ready && signedIn && org.state ? suspendedOf(org.state.orgs, org.state.orgId) : null;
  // Apagar conta opened from that screen goes over it: the screen steps aside while it is open.
  const pathname = usePathname();
  const deletingAccount = pathname === "/account-delete";
  // "Criar um workspace novo" from Adicionar workspace (ADR 0154): the first run on that server once signed in there,
  // until the new workspace is chosen or they go back.
  const server = useServer();
  const ask = useNewWorkspaceAsk();
  const openOrg = org.state?.orgId ?? null;
  const asking = ask !== null && ask.server === server && ready && signedIn && !newWorkspaceMade(ask, openOrg);
  useEffect(() => {
    if (!ask || ask.server !== server || !ready || !signedIn) return;
    if (newWorkspaceMade(ask, openOrg)) newWorkspaceDone();
    else newWorkspaceShown(openOrg);
  }, [ask, server, ready, signedIn, openOrg]);
  const fresh = asking;

  // Opening the app: the native launch image hands over to the animated splash on its first frame (they look
  // the same), which leaves once the app is ready. The fallback hide covers a splash that never says it is up.
  const [splash, setSplash] = useState<"opening" | "back" | null>("opening");
  const launching = splash !== null;
  // With no organization on screen nothing opens over it: there it doesn't wait.
  const arriving = useComing() && org.state !== null;
  const hideNative = useCallback(() => {
    void SplashScreen.hideAsync().catch(() => {});
    // On the next frame: asked for in this one, the app's screens would be drawn along with the opening's first.
    requestAnimationFrame(markShown);
  }, []);
  const launched = useCallback(() => {
    setSplash(null);
    markLaunched();
  }, []);
  useEffect(() => {
    if (!ready) return;
    const late = setTimeout(hideNative, LATE_HIDE_MS);
    return () => clearTimeout(late);
  }, [ready, hideNative]);
  // The server stops answering after the splash left, or while it was leaving (just signed in, nothing cached):
  // it comes back to say so.
  const isDown = down !== null;
  useEffect(() => {
    if (isDown && !launching) setSplash("back");
  }, [isDown, launching]);

  // Just signed in (not a cold start already signed in): "Entrando…" for a moment while the app fills in. The timer
  // outlives this effect: the session flipping within that moment reruns it past the sign-in check, and clearing the
  // timer there left the screen up for good.
  const [welcoming, setWelcoming] = useState(false);
  const wasSignedIn = useRef<boolean | null>(null);
  useEffect(() => {
    if (session.pending) return;
    const before = wasSignedIn.current;
    wasSignedIn.current = signedIn;
    // A web link opened while signed out opens now; one opened before signing out never does.
    if (before === true && !signedIn) takeLink();
    if (before !== false || !signedIn) return;
    const link = takeLink();
    if (link) setTimeout(() => router.navigate(link as Href), 0);
    setWelcoming(true);
    setTimeout(() => setWelcoming(false), 1400);
  }, [signedIn, session.pending]);
  const accepting = useAcceptPendingInvite(signedIn && !session.pending);
  const entering = enteringShown({ signedIn, launching, welcoming, ready, accepting });
  useResumeAsk(!signedIn && !session.pending, pathname);
  // An invitation's own screen stays in front of the first run: someone with no workspace yet may be joining one.
  const onInvite = pathname.startsWith("/invite/");
  // An invitation waiting for someone with no workspace yet opens instead of the first run (unless they asked for a
  // new workspace), once per invitation; going back from it opens the first run.
  const [leftInvitation, setLeftInvitation] = useState<string | null>(null);
  const joinFirst = joinFirstOf(
    ready && signedIn && org.none && !fresh && !accepting,
    me.data?.join ?? null,
    leftInvitation,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per invitation, not again each time the screen changes
  useEffect(() => {
    if (joinFirst && !onInvite) router.navigate(`/invite/${joinFirst}` as Href);
  }, [joinFirst]);
  const wasOnInvite = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only leaving the invitation's screen counts
  useEffect(() => {
    if (onInvite) wasOnInvite.current = true;
    else if (wasOnInvite.current) {
      wasOnInvite.current = false;
      if (joinFirst) setLeftInvitation(joinFirst);
    }
  }, [onInvite]);
  const [firstRunBefore, setFirstRunBefore] = useState(false);
  const firstRun = firstRunMounted(
    firstRunBefore,
    ready && signedIn && (org.none || fresh) && !accepting && !accountDeletion && !joinFirst,
    onInvite,
  );
  if (firstRun !== firstRunBefore) setFirstRunBefore(firstRun);
  // No workspace to open yet (none, or one still being set up), or a new one asked for: the first run, its steps
  // pushed over the app (ADR 0162), each a screen of its own with the system's back (a waiting invitation is accepted
  // instead). As the app's start it comes in place with nothing under it to go back to; asked for from a workspace it
  // slides in over it, and its first page's back goes back there. A workspace that opens without it (an invitation
  // accepted, the first run finished on the website) takes its screens down; one it opens itself takes them down too.
  const { id: flowId, finishing } = useOnboardingFlow();
  const anotherName = fresh ? (org.state?.org?.name ?? null) : null;
  useEffect(() => {
    if (firstRun && flowId === null) {
      openOnboarding({ another: anotherName, leave: fresh ? newWorkspaceDone : null });
      router.push(fresh ? ONBOARDING_ROUTE : stillHref(`${ONBOARDING_ROUTE}?${ROOT_PARAM}=1`));
    } else if (!firstRun && flowId !== null && !finishing && signedIn) {
      endOnboarding(flowId);
      router.dismissTo("/");
    }
  }, [firstRun, flowId, finishing, fresh, anotherName, signedIn]);
  // The first run's bar: clear over its sky, the system's back on it; none on the app's start.
  const pushed = usePushedOptions();
  const side = useSideInsets();
  const firstRunOptions = useCallback(
    ({ route }: { route: { params?: object } }): NativeStackNavigationOptions => ({
      ...pushed,
      ...coverBarOptions,
      contentStyle: { backgroundColor: colors.bg, ...side },
      ...(isStill(route.params) ? { animation: "none" as const } : {}),
      ...(isRootPage(route.params) ? { gestureEnabled: false, headerBackVisible: false, headerLeft: undefined } : {}),
    }),
    [pushed, colors.bg, side],
  );
  // The first run's connect form: a plain pushed screen (no art under its bar), its sides as the steps'.
  const firstRunFormOptions = useMemo(
    (): NativeStackNavigationOptions => ({ ...pushed, contentStyle: { backgroundColor: colors.bg, ...side } }),
    [pushed, colors.bg, side],
  );
  // A link's own screens (an invitation and the steps pushed over it, a new password's, a connect link's), over
  // whatever the phone shows: clear over their sky, the system's back when there is a screen under them.
  const linkOptions = useCallback(
    (): NativeStackNavigationOptions => ({
      ...pushed,
      ...coverBarOptions,
      contentStyle: { backgroundColor: colors.bg, ...side },
    }),
    [pushed, colors.bg, side],
  );
  // The gate follows every path for invitations, account screens and analytics. Opening a conversation needn't
  // rebuild the root navigator's screens or their options. Session, language, insets and theme still update them.
  const rootStack = useMemo(
    () => (
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Protected guard={inApp} redirectTo="/sign-in">
          <Stack.Screen name="(app)" />
          <Stack.Screen name="onboarding/index" options={firstRunOptions} />
          <Stack.Screen name="onboarding/[step]" options={firstRunOptions} />
          <Stack.Screen name="onboarding/connect" options={firstRunFormOptions} />
        </Stack.Protected>
        <Stack.Protected guard={!inApp} redirectTo="/">
          <Stack.Screen name="(auth)" />
        </Stack.Protected>
        <Stack.Screen name="invite/[token]/index" options={linkOptions} />
        <Stack.Screen name="invite/[token]/new-password" options={linkOptions} />
        <Stack.Screen name="invite/[token]/forgot" options={linkOptions} />
        <Stack.Screen name="invite/[token]/code" options={linkOptions} />
        <Stack.Screen name="invite/[token]/you" options={linkOptions} />
        <Stack.Screen name="reset-password" options={linkOptions} />
        <Stack.Screen name="connect" options={linkOptions} />
      </Stack>
    ),
    [colors.bg, inApp, firstRunOptions, firstRunFormOptions, linkOptions],
  );
  const outside = useSegments()[0] !== "(app)";
  const suspendedShown = suspended !== null && !deletingAccount;
  const covered = suspendedShown || down !== null || !!accountDeletion;
  // Conversas is what the splash uncovers: its sky folds into that one's.
  const onHome = pathname === "/" && signedIn && !covered && !entering && !firstRun && !joinFirst;

  // The navigator is always mounted (so links and pushes can navigate); the splash covers it until ready.
  return (
    // The native bars (headers, back button tint, interface style) read React Navigation's theme: ours.
    <NavigationThemeProvider value={navigationTheme}>
      <StatusBar style={scheme === "dark" ? "light" : "dark"} />
      {/* Under the suspended screen or the waiting splash the app stays mounted, out of screen readers' reach. */}
      <CallTop on={outside || covered || !signedIn || !org.state}>
        <Animated.View
          style={{ flex: 1 }}
          accessibilityElementsHidden={covered}
          importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
        >
          {rootStack}
        </Animated.View>
        {org.state && suspended && suspendedShown ? (
          <SuspendedWorkspace state={org.state} suspended={suspended} />
        ) : null}
        {accountDeletion ? <DeletingAccount dueAt={accountDeletion.dueAt} /> : null}
      </CallTop>
      {entering ? <Entering org={org.state?.org?.name ?? null} /> : null}
      <AfterLaunch>
        <ErrorReports />
      </AfterLaunch>
      {launching ? (
        <LaunchSplash
          ready={ready && !arriving}
          home={onHome}
          back={splash === "back"}
          onShown={hideNative}
          onDone={launched}
          waiting={down ? <ServerDownPanel down={down} /> : null}
        />
      ) : null}
    </NavigationThemeProvider>
  );
}

/**
 * Where the phone's error reports go, once the server says (ADR 0104). Asked once the app is in view (a leaf mounted
 * after the launch): the first screen's requests go first, and what breaks before waits for them (`reportError`
 * queues it until `startErrorReports`).
 */
function ErrorReports() {
  const authConfig = useAuthConfig();
  const reportsTo = authConfig.isSuccess ? (authConfig.data.mobileErrorReports ?? null) : undefined;
  useEffect(() => {
    if (reportsTo !== undefined) void startErrorReports(reportsTo);
  }, [reportsTo]);
  return null;
}

/**
 * A request made through a link still waits on this phone (ADR 0090 §3): opening the app returns to its screen, once,
 * from the sign-in a signed-out launch lands on. Back from there stays on the sign-in, and the request keeps waiting.
 */
function useResumeAsk(signedOut: boolean, pathname: string) {
  const resumed = useRef(false);
  useEffect(() => {
    if (!signedOut || resumed.current || !resumesAsk(pathname)) return;
    resumed.current = true;
    const asked = waitingAsk();
    if (asked) router.navigate(`/invite/${asked.token}`);
  }, [signedOut, pathname]);
}

/**
 * An invitation opened before signing in (features/auth/invite.ts), once the person is in: an email invitation is
 * accepted and its organization becomes the current one; a link's page opens again, for the account to ask to
 * join. True while one is being accepted (the first run waits).
 */
function useAcceptPendingInvite(signedIn: boolean): boolean {
  const api = useApi();
  const qc = useQueryClient();
  const org = useOrgGate();
  const [accepting, setAccepting] = useState(false);
  const choose = org.choose;
  useEffect(() => {
    if (!signedIn) return;
    let alive = true;
    void loadPendingInvite().then(async (next) => {
      if (!next || !alive) return;
      if ("open" in next) {
        forgetInvite();
        router.navigate(next.open);
        return;
      }
      setAccepting(true);
      try {
        const { orgId } = await api.orgs.acceptInvitation(next.accept, next.mail);
        await qc.invalidateQueries({ queryKey: keys.me });
        choose(orgId);
      } catch {
        // Expired, used or for another e-mail: the invitation's own screen says why when it is opened again.
      } finally {
        forgetInvite();
        if (alive) setAccepting(false);
      }
    });
    return () => {
      alive = false;
    };
  }, [signedIn, api, qc, choose]);
  return accepting;
}
