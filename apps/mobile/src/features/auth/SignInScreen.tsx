import { type SignInOptions, type SignInProvider, useApi, useAuthConfig } from "@agenteschat/client";
import { deviceFailure, networkThrow } from "@agenteschat/client/lib/errors";
import { withHumanCheck } from "@agenteschat/client/lib/human-check";
import { emailTypoFix, isEmail } from "@agenteschat/client/lib/text";
import { Stack, useFocusEffect, useIsFocused, useNavigation } from "expo-router";
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BackHandler, Keyboard, Platform, StyleSheet, type TextInput, useWindowDimensions, View } from "react-native";
import { KeyboardAwareScrollView, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { Easing, FadeInUp, useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PixelOrbit } from "@/agent/PixelOrbit";
import { useLaunched } from "@/features/launch/launched";
import { reportError } from "@/lib/error-reports";
import { readValueSync } from "@/lib/storage";
import { TeamSky } from "@/sky/Sky";
import { AuthField } from "@/ui/auth/AuthField";
import { OrDivider } from "@/ui/auth/AuthLink";
import { DRAG_DISMISS, FIELD_CLEARANCE, KeyboardBar, TOOLBAR_HEIGHT } from "@/ui/auth/AuthScaffold";
import { socialProvidersOn } from "@/ui/auth/providers-on";
import { ReturnToServer } from "@/ui/auth/ServerLine";
import { SocialButtons, useSocialProviders } from "@/ui/auth/SocialButtons";
import { Button } from "@/ui/Button";
import { haptics } from "@/ui/haptics";
import { type HeaderAction, useHeaderActionOptions } from "@/ui/headerActions";
import { Icon } from "@/ui/Icon";
import { LineIcon } from "@/ui/LineIcon";
import { Locked } from "@/ui/Locked";
import { router } from "@/ui/navigation";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { useHumanCheck } from "./HumanCheck";
import { CheckCancelled, earlyAccessRequests, lookUpFailureText, lookUpStep } from "./human-check";
import { DidYouMean, ErrorLine, InviteTerms } from "./invite-parts";
import { useServerMenu } from "./ServerMenu";
import { NameStage, PasswordStage, StageWords, useFace } from "./SignInStages";
import { SignInTeam } from "./SignInTeam";
import { endSignInFlow, newSignInFlowId, type PushedStep, setSignInFlow, signInStepHref } from "./sign-in-flow";
import { LAST_EMAIL, Quiet, useSignInPurpose } from "./sign-in-parts";
import {
  firstStage,
  type SignInMode,
  type SignInStage,
  serverMenuOn,
  stageAfterLookUp,
  stageBack,
  stageWords,
  TEAM_UP_SCALE,
  teamLook,
} from "./sign-in-stages";

/** How often the e-mail's lookup tries again while there is no connection. */
const OFFLINE_RETRY_MS = 5000;
/** The no-connection line: the orbit on the first line of its words. */
const OFFLINE_LINE = { flexDirection: "row", alignItems: "flex-start", justifyContent: "center", gap: 8 } as const;
/** The sky's least height under the status bar: the bar's back and the team over the keyboard on the shortest phone. */
const SKY_MIN = 130;
/** The team's feet over the sky's edge. */
const OVERLAP = 8;
/** The sky's drawing runs this far under the text below it, fading out, so the sky never ends on a hard line. */
const BELOW = 40;
/** The middle of the team over the sky's edge: where the glow is centred. */
const TEAM_MIDDLE = 40;
/** The drawing fades out from this far over the sky's edge down to its foot. */
const FADE_OVER = 24;
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
/**
 * A stage coming in where the one before was: up a few points into place, as the team rises onto the sky. With reduced
 * motion it is simply there.
 */
const STAGE_IN = FadeInUp.duration(260)
  .easing(EASE_OUT)
  .withInitialValues({ opacity: 0, transform: [{ translateY: 8 }] });

/**
 * Sign in and sign up on one screen (`sign-in-stages.ts`): the team standing on a tall sky, what agentes.chat is in two
 * lines and the ways in under them (Criar conta, Entrar com e-mail, and Apple, Google and GitHub as a row of marks),
 * then, on that same screen, the e-mail, and the password or the name and a new password, each coming in where the one
 * before was. The keyboard comes up with the e-mail and stays up from one field to the next; the sky gives way to it and
 * the team shrinks onto its edge. The team takes part: it looks down at the field, shuts its eyes over a password, the
 * middle one winking while it's shown and frowning at a wrong one. The bar's back goes one stage back (Android's back
 * too); the rarer steps the server may ask for are screens of their own over it (`SignInSteps.tsx`). Where the
 * sign-in goes is the bar's button ("agentes.chat", or a team's own server), its menu the other places. On success the
 * session gate moves to the app. `start`: the first screen, or the e-mail (Entrar or Criar conta) when it came for one;
 * `email`: an address it came with, looked up at once; `access`: an early-access link's token, for the sign-up it opens.
 */
export function SignInScreen({
  start = "cover",
  email: initialEmail,
  access,
}: {
  start?: "cover" | SignInMode;
  email?: string;
  access?: string;
}) {
  const { t } = useTranslation();
  const { colors, reducedMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const api = useApi();
  const config = useAuthConfig();
  const navigation = useNavigation();
  // Opened over another screen (an invitation's): the system's back returns there, and the first screen isn't this one's.
  const [under] = useState(() => navigation.canGoBack());
  const [stage, setStage] = useState<SignInStage>(() => firstStage(start));
  const [mode, setMode] = useState<SignInMode>(start === "up" ? "up" : "in");
  // What this screen finds out goes to the steps it pushes under this id, and goes with the screen.
  const [flow] = useState(newSignInFlowId);
  useEffect(() => () => endSignInFlow(flow), [flow]);
  const [email, setEmail] = useState(initialEmail ?? readValueSync(LAST_EMAIL) ?? "");
  // The server's answer to the e-mail: how the account signs in, and the bot check's pass for the next request.
  const [options, setOptions] = useState<SignInOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [offline, setOffline] = useState(false);
  // A stage's own request (the password's sign-in, the sign-up), for the team at work.
  const [working, setWorking] = useState(false);
  const [wrong, setWrong] = useState(false);
  const face = useFace();
  const launched = useLaunched();
  const focused = useIsFocused();
  const emailField = useRef<ComponentRef<typeof TextInput>>(null);
  const stageField = useRef<ComponentRef<typeof TextInput>>(null);
  const human = useHumanCheck(stage === "password" ? "sign-in" : stage === "name" ? "sign-up" : "email-lookup");
  const providers = useSocialProviders();
  const purpose = useSignInPurpose();
  const requests = earlyAccessRequests(access);
  const canReset = config.data?.passwordReset === true;
  const busy = looking || working;
  const cover = !under;
  const back = stageBack(stage, cover);

  // A stage reached from another one on this screen takes the keyboard as it comes in; the one it opened on takes
  // it once the launch splash has left (below).
  const [moved, setMoved] = useState(false);
  /** Another stage in this one's place. */
  const go = (next: SignInStage) => {
    setError(null);
    setWrong(false);
    setMoved(true);
    setStage(next);
  };

  /** A step on a screen of its own, pushed over this one, with what it needs to know. */
  const push = (step: PushedStep, address: string, found: SignInOptions | null, from?: SignInStage) => {
    setError(null);
    setSignInFlow(flow, { start: mode, ...(access ? { access } : {}), email: address, options: found });
    router.push(signInStepHref(step, flow, 1, from === "password" ? "password" : undefined) as never);
  };

  const stepBack = () => {
    if (!back || busy) return;
    haptics.light();
    if (back === "cover") Keyboard.dismiss();
    go(back);
  };
  const latestBack = useRef(stepBack);
  latestBack.current = stepBack;

  // Android's back goes one stage back while there is one; then it leaves the screen as ever.
  useFocusEffect(
    useCallback(() => {
      if (!back) return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        latestBack.current();
        return true;
      });
      return () => sub.remove();
    }, [back]),
  );

  /** Who is this e-mail: the password or the name come in here; any other answer is a step of its own. */
  // One at a time: the offline retry asks again every few seconds, and a late answer to an earlier ask would move on a
  // second time.
  const asking = useRef(false);
  const lookUp = async (value = email) => {
    if (!isEmail(value) || asking.current) return;
    asking.current = true;
    setLooking(true);
    setError(null);
    try {
      const found = await withHumanCheck(human.check, (token) =>
        api.account.signInOptions(requests.lookUp(value.trim()), token),
      );
      setOffline(false);
      setOptions(found);
      const address = value.trim();
      setEmail(address);
      // No password and no provider this server signs in with (the owner's account made by the desktop app): the
      // web's "noPassword" step says where to add one, instead of an empty provider list.
      const on = config.data?.socialProviders as Partial<Record<SignInProvider, boolean>> | undefined;
      const usable = socialProvidersOn(on, Platform.OS, found.providers).length > 0;
      const next = stageAfterLookUp(lookUpStep(found, usable));
      setSignInFlow(flow, { start: mode, ...(access ? { access } : {}), email: address, options: found });
      if ("stage" in next) {
        // The answer's moment: felt as the next field comes in.
        haptics.light();
        go(next.stage);
      } else push(next.push, address, found);
    } catch (e) {
      // No connection: the e-mail stays, a quiet line says so, and the lookup tries again by itself (below).
      if (networkThrow(e)) setOffline(true);
      else if (!(e instanceof CheckCancelled)) {
        if (deviceFailure(e)) reportError(e, { where: "signIn.lookUp" });
        haptics.error();
        setError(lookUpFailureText(t, e));
      }
    } finally {
      asking.current = false;
      setLooking(false);
    }
  };

  // Offline on the e-mail: one try every few seconds until the server answers, then on to the next step.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `lookUp` reads the e-mail as typed at each try
  useEffect(() => {
    if (!offline || !focused || stage !== "email") return;
    const id = setInterval(() => void lookUp(), OFFLINE_RETRY_MS);
    return () => clearInterval(id);
  }, [offline, focused, email, stage]);

  // Came with the e-mail (an invitation's, "Criar conta" from somewhere that knew it): straight to what it needs next,
  // once the server has said whether a bot check guards it.
  const lookedUp = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the e-mail it came with
  useEffect(() => {
    if (lookedUp.current || config.isPending) return;
    lookedUp.current = true;
    if (initialEmail && isEmail(initialEmail)) void lookUp(initialEmail);
  }, [config.isPending]);

  // Opened on the e-mail under the launch splash, or back from a step pushed over this one: the field in use takes the
  // keyboard once the splash has left. A stage that comes in takes it itself as it appears.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the splash leaves or the screen comes back
  useEffect(() => {
    if (!launched || !focused || stage === "cover") return;
    if (stage === "email") {
      if (!initialEmail) emailField.current?.focus();
    } else stageField.current?.focus();
  }, [launched, focused]);

  /** A provider refused: its words, and the address an unconfirmed account's refusal was for, in the field. */
  const socialRefused = (text: string, address?: string) => {
    haptics.warning();
    setError(text);
    if (address && text === t("auth.unconfirmed")) setEmail(address);
  };

  /** Criar conta, or Entrar com e-mail: the e-mail comes in, the keyboard with it. */
  const toEmail = (next: SignInMode) => {
    setMode(next);
    go("email");
  };

  const ready = isEmail(email);
  const submit = () => {
    if (!ready || looking) return;
    void lookUp();
  };
  const fix = emailTypoFix(email);
  // A provider refused an unconfirmed account: a new password by email, never a new confirmation (ADR 0006).
  const unconfirmed = canReset && error === t("auth.unconfirmed") && isEmail(email);

  // The bar: back one stage where there is one (else the system's own, over a screen under this one), and where the
  // sign-in goes while no address is answered for yet.
  const server = useServerMenu();
  const backAction: HeaderAction = {
    icon: "back",
    sf: "chevron.left",
    label: t("auth.flow.back"),
    disabled: busy,
    onPress: stepBack,
  };
  const bar = useHeaderActionOptions({
    right: serverMenuOn(stage, cover) ? [server] : undefined,
    leftActions: back ? [backAction] : undefined,
  });
  const screenOptions = useMemo(() => ({ ...bar, title: "", headerBackVisible: back === null }), [bar, back]);

  // The keyboard's rise shrinks the team onto the sky's edge, to the steps' size: a transform, so nothing is laid out
  // again for it, frame by frame on the UI thread with the keyboard.
  const keyboard = useReanimatedKeyboardAnimation();
  const teamStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - (1 - TEAM_UP_SCALE) * keyboard.progress.value }],
  }));

  // The drawing is as tall as the screen and stands on the sky's edge (plus what runs under the text), so its size
  // never changes as the keyboard moves the edge: only its place does. Its glow is centred on the team.
  const drawn = windowHeight + BELOW;
  const glow = 1 - (BELOW + TEAM_MIDDLE) / drawn;
  const fade = 1 - (BELOW + FADE_OVER) / drawn;
  const look = teamLook(stage, face.face, wrong);
  const toolbar = stage === "name";
  const keyboardBar = toolbar ? TOOLBAR_HEIGHT : 0;
  const words = stage === "cover" || stage === "email" ? stageWords(stage, mode) : null;
  // A server the app runs on a computer (owner key): its owner has no password, so the QR that computer shows is said
  // before the email. The phone is never that computer.
  const ownerElsewhere = mode === "in" && config.data?.ownerOnItsComputer === true;

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <Stack.Screen options={screenOptions} />
      {/* The keyboard library's scroll view: "layout" grows a spacer as tall as the keyboard at the end, so the sky
          gives way to the keyboard (and the content scrolls once it can't give more), the focused field clear of it. */}
      <KeyboardAwareScrollView
        mode="layout"
        bottomOffset={keyboardBar + FIELD_CLEARANCE}
        extraKeyboardSpace={keyboardBar}
        keyboardShouldPersistTaps="handled"
        // A drag down the screen takes the keyboard down with the finger, as the system's own forms do.
        keyboardDismissMode={DRAG_DISMISS}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 16 }]}
      >
        <View
          style={[styles.sky, { minHeight: insets.top + SKY_MIN }]}
          accessibilityLabel={t("mobile.auth.skyLabel")}
          accessibilityRole="image"
        >
          <TeamSky glow={glow} fade={fade} style={[styles.drawing, { height: drawn }]} />
          <View style={styles.ground}>
            <Animated.View style={[styles.team, teamStyle]}>
              <SignInTeam cover gaze={look.gaze} expression={look.expression} mode={busy ? "run" : "idle"} />
            </Animated.View>
          </View>
        </View>
        <Animated.View key={`${stage}-${mode}`} entering={reducedMotion ? undefined : STAGE_IN} style={styles.body}>
          {stage === "cover" && words ? (
            <>
              <StageWords title={t(words.title)} lead={purpose ?? (words.lead && t(words.lead))} />
              <View style={styles.ways}>
                <ErrorLine error={error} />
                {unconfirmed ? (
                  <Quiet label={t("auth.unconfirmedReset")} onPress={() => push("forgot", email.trim(), options)} />
                ) : null}
                <Button variant="primary" wide label={t("auth.createAccount")} onPress={() => toEmail("up")} />
                <Button
                  variant="secondary"
                  wide
                  leading={(color) => <Icon name="mail" size={18} color={color} />}
                  label={t("mobile.auth.cover.email")}
                  onPress={() => toEmail("in")}
                />
                {providers.length > 0 ? (
                  <>
                    <OrDivider label={t("mobile.common.or")} />
                    <SocialButtons providers={providers} tiles onError={socialRefused} earlyAccess={access} />
                  </>
                ) : null}
              </View>
              <View style={styles.terms}>
                <InviteTerms />
                <ReturnToServer />
              </View>
            </>
          ) : null}

          {stage === "email" && words ? (
            <>
              <StageWords
                title={t(words.title)}
                lead={
                  mode === "in"
                    ? (purpose ?? (ownerElsewhere ? t("mobile.auth.flow.ownerElsewhere") : null))
                    : words.lead && t(words.lead)
                }
              />
              <View style={styles.answer}>
                <Locked when={looking} keepKeyboard style={styles.fields}>
                  <AuthField
                    ref={emailField}
                    value={email}
                    onChangeText={(value) => {
                      setEmail(value);
                      setError(null);
                    }}
                    placeholder={t("auth.flow.emailPlaceholder")}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="email"
                    textContentType="username"
                    // The keyboard's blue key is the action, as Continue is; it stays gray until something is typed.
                    returnKeyType="go"
                    enablesReturnKeyAutomatically
                    onSubmitEditing={submit}
                    accessibilityLabel={t("auth.email")}
                    // Come from the first screen or back from the password: it takes the keyboard as it comes in.
                    autoFocus={moved}
                  />
                  {fix ? (
                    <DidYouMean
                      fix={fix}
                      onFix={(value) => {
                        haptics.selection();
                        setEmail(value);
                      }}
                    />
                  ) : null}
                </Locked>
                {offline ? (
                  <View style={OFFLINE_LINE} accessibilityLiveRegion="polite">
                    <LineIcon variant="subhead" size={16} mark>
                      <PixelOrbit color="sky" size={16} />
                    </LineIcon>
                    <Text variant="subhead" tone="muted" style={styles.shrink}>
                      {t("mobile.auth.errors.offlineRetry")}
                    </Text>
                  </View>
                ) : null}
                <ErrorLine error={error} />
                {unconfirmed ? (
                  <Quiet label={t("auth.unconfirmedReset")} onPress={() => push("forgot", email.trim(), options)} />
                ) : null}
                {/* Continue is always on screen, gray until the address is whole, beside the keyboard's blue key that
                    does the same. */}
                <Button
                  variant="primary"
                  wide
                  label={t("auth.flow.continue")}
                  loading={looking}
                  disabled={!ready}
                  onPress={submit}
                />
                {ownerElsewhere ? (
                  <Quiet label={t("mobile.auth.server.scan")} onPress={() => router.push("/scan")} />
                ) : null}
              </View>
            </>
          ) : null}

          {stage === "password" ? (
            <PasswordStage
              email={email}
              lead={purpose}
              pass={options?.pass}
              check={human.check}
              fieldRef={stageField}
              face={face}
              wrong={wrong}
              onWrong={setWrong}
              onWorking={setWorking}
              onForgot={() => push("forgot", email, options, "password")}
            />
          ) : null}

          {stage === "name" ? (
            <NameStage
              email={email}
              pass={options?.pass}
              access={access}
              check={human.check}
              fieldRef={stageField}
              face={face}
              onWorking={setWorking}
              // Sign-up closed under it: the e-mail comes back here, under the step that says so, for another address.
              onClosed={() => {
                go("email");
                push("closed", email, options);
              }}
            />
          ) : null}
        </Animated.View>
      </KeyboardAwareScrollView>
      {human.view}
      {toolbar ? <KeyboardBar /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1 },
  // Takes whatever the screen has beyond the text below it: tall on the first screen, the least with the keyboard up.
  sky: { flexGrow: 1, flexShrink: 1, overflow: "visible" },
  drawing: { position: "absolute", left: 0, right: 0, bottom: -BELOW },
  ground: { flex: 1, alignItems: "center", justifyContent: "flex-end", marginBottom: -OVERLAP },
  team: { transformOrigin: "bottom" },
  body: { paddingHorizontal: 16, paddingTop: OVERLAP + 16 },
  ways: { marginTop: 32, gap: 8 },
  answer: { marginTop: 24, gap: 16 },
  fields: { gap: 16 },
  terms: { marginTop: 16, gap: 12 },
  shrink: { flexShrink: 1 },
});
