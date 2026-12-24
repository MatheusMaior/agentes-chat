import { useAuthConfig } from "@agenteschat/client";
import { deviceFailure, emailCodeRefusalText, networkThrow } from "@agenteschat/client/lib/errors";
import { type HumanCheck, humanCheckHeaders, withHumanCheck } from "@agenteschat/client/lib/human-check";
import { nameIsPassword, passwordState } from "@agenteschat/client/lib/text";
import type { Expression } from "@agenteschat/ui/agent/engine";
import type { TFunction } from "i18next";
import { type ComponentRef, type RefObject, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, type TextInput, View } from "react-native";
import { authClient } from "@/lib/auth";
import { reportError } from "@/lib/error-reports";
import { writeValue } from "@/lib/storage";
import { AuthField } from "@/ui/auth/AuthField";
import { CENTER, unbrokenHyphens } from "@/ui/auth/AuthScaffold";
import { PasswordField } from "@/ui/auth/PasswordField";
import { Shake } from "@/ui/auth/Shake";
import { rememberSignIn } from "@/ui/auth/SocialButtons";
import { Button } from "@/ui/Button";
import { haptics } from "@/ui/haptics";
import { Locked } from "@/ui/Locked";
import { EVEN_LINES, Text } from "@/ui/Text";
import { rememberConfirmationSent } from "./confirmation";
import { CheckCancelled, earlyAccessRequests, refusalOf, refusalText, signUpClosed } from "./human-check";
import { ErrorLine, InviteTerms } from "./invite-parts";
import { LAST_EMAIL, NameHint, Quiet } from "./sign-in-parts";

/*
 * The stages after the e-mail on the sign-in's screen (`SignInScreen.tsx`): the password of an account that has one,
 * and the name and a new password of a new one. Each comes in where the e-mail was, the keyboard up from one to the
 * next; what the team does is the screen's (`face`, `onWrong`, `onWorking`).
 */

/** The question, centred under the team, and its line: in ink and semibold when it is the address answered for. */
export function StageWords({ title, lead, strong = false }: { title: string; lead?: string | null; strong?: boolean }) {
  return (
    <>
      <Text
        variant="display"
        accessibilityRole="header"
        accessibilityLiveRegion="polite"
        style={CENTER}
        {...EVEN_LINES}
      >
        {unbrokenHyphens(title)}
      </Text>
      {lead ? (
        <Text
          variant="subhead"
          tone={strong ? "ink2" : "muted"}
          // An address on one line: a 40-character one is cut in the middle, never wrapped.
          numberOfLines={strong ? 1 : undefined}
          ellipsizeMode="middle"
          style={[CENTER, styles.lead, strong ? styles.strong : null]}
          {...EVEN_LINES}
        >
          {lead}
        </Text>
      ) : null}
    </>
  );
}

/** The agent's face over a password: eyes shut while it's hidden, a wink when it's shown. */
export function useFace() {
  const [secret, setSecret] = useState(false);
  const [wink, setWink] = useState(false);
  const face: Expression | undefined = wink ? "wink" : secret ? "closed" : undefined;
  return {
    face,
    setSecret,
    wink: () => {
      setWink(true);
      setTimeout(() => setWink(false), 900);
    },
  };
}

export type Face = ReturnType<typeof useFace>;

/** Better Auth's refusal → the sentence to show (never the server's raw text). */
export const refusalWords = (t: TFunction, refusal: { status: number; code?: string; retryIn?: number }) =>
  refusal.status ? (emailCodeRefusalText(t, refusal) ?? refusalText(t, refusal)) : t("mobile.auth.errors.network");

/**
 * What a throw means: only a request that never got an answer (fetch's "Network request failed") is "No connection";
 * anything else in the app (the Keychain, a bug) reads as the generic failure. A bot check closed with Cancel says
 * nothing: the button is there to press again.
 */
export function thrownWords(t: TFunction, e: unknown): string | null {
  if (e instanceof CheckCancelled) return null;
  const network = networkThrow(e);
  if (!network) console.warn("[auth]", e);
  if (deviceFailure(e)) reportError(e, { where: "signIn" });
  return t(network ? "mobile.auth.errors.network" : "mobile.auth.errors.generic");
}

interface StageProps {
  /** The address answered for. */
  email: string;
  /** The e-mail's lookup passed the bot check: its pass stands for this request (ADR 0075). */
  pass: string | undefined;
  check: HumanCheck | null;
  /** The stage's first field, for the screen to give the keyboard back to (back from a step over it). */
  fieldRef: RefObject<ComponentRef<typeof TextInput> | null>;
  face: Face;
  /** A request of this stage's is out: the team's middle one at work. */
  onWorking: (working: boolean) => void;
}

/** The account has a password: it is typed here. "Forgot password" asks for a new one on a screen of its own. */
export function PasswordStage({
  email,
  lead,
  pass,
  check,
  fieldRef,
  face,
  wrong,
  onWrong,
  onWorking,
  onForgot,
}: StageProps & {
  /** Where this sign-in leads (an invitation's workspace), in place of the address. */
  lead: string | null;
  wrong: boolean;
  onWrong: (wrong: boolean) => void;
  onForgot: () => void;
}) {
  const { t } = useTranslation();
  const canReset = useAuthConfig().data?.passwordReset === true;
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signIn = async () => {
    setPending(true);
    onWorking(true);
    setError(null);
    try {
      const refused = await withHumanCheck(
        check,
        async (token) =>
          refusalOf(
            await authClient().signIn.email({
              email,
              password,
              fetchOptions: { headers: humanCheckHeaders(token) },
            }),
          ),
        pass,
      );
      if (refused) {
        haptics.warning();
        if (refused.status === 401) {
          onWrong(true);
          // The wrong password goes, so the next try starts on an empty field.
          setPassword("");
        } else setError(refusalWords(t, refused));
        return;
      }
      haptics.success();
      rememberSignIn("email");
      void writeValue(LAST_EMAIL, email);
    } catch (e) {
      setError(thrownWords(t, e));
    } finally {
      setPending(false);
      onWorking(false);
    }
  };

  const ready = password.length > 0;
  const submit = () => {
    if (!ready || pending) return;
    void signIn();
  };
  const subtitle = wrong ? email : (lead ?? email);
  return (
    <>
      <StageWords
        title={wrong ? t("auth.flow.wrong") : t("auth.flow.password")}
        lead={subtitle}
        strong={subtitle === email && email !== ""}
      />
      <View style={styles.answer}>
        <Locked when={pending} keepKeyboard>
          {/* Wrong: the title changes, the field shakes, the haptic warns, all in the same instant. */}
          <Shake when={wrong}>
            <PasswordField
              ref={fieldRef}
              value={password}
              onChangeText={(value) => {
                setPassword(value);
                onWrong(false);
              }}
              onSecretChange={face.setSecret}
              onShow={face.wink}
              onSubmitEditing={submit}
              label={t("auth.password")}
            />
          </Shake>
        </Locked>
        <ErrorLine error={error} />
        {/* The way out of a forgotten password under the field it's about, the action last, nearest the keyboard. */}
        {canReset ? (
          <Locked when={pending} keepKeyboard>
            <Quiet label={t("auth.forgotPassword")} onPress={onForgot} />
          </Locked>
        ) : null}
        <Button variant="primary" wide label={t("auth.signIn")} loading={pending} disabled={!ready} onPress={submit} />
      </View>
    </>
  );
}

/** New here: the name and the password together, like the invitation's "Só falta você". */
export function NameStage({
  email,
  pass,
  access,
  check,
  fieldRef,
  face,
  onWorking,
  onClosed,
}: StageProps & {
  /** An early-access link's token (ADR 0078), for the sign-up. */
  access: string | undefined;
  /** The server refused the sign-up as closed. */
  onClosed: () => void;
}) {
  const { t } = useTranslation();
  const canReset = useAuthConfig().data?.passwordReset === true;
  const passwordField = useRef<ComponentRef<typeof TextInput>>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requests = earlyAccessRequests(access);

  const signUp = async () => {
    setPending(true);
    onWorking(true);
    setError(null);
    try {
      const refused = await withHumanCheck(
        check,
        async (token) =>
          refusalOf(
            await authClient().signUp.email({
              name: name.trim(),
              email,
              password,
              fetchOptions: { headers: { ...humanCheckHeaders(token), ...requests.headers } },
            }),
          ),
        pass,
      );
      if (refused) {
        haptics.warning();
        // Checked by code: the bot check refuses with a 403 too, and that isn't sign-up being closed.
        if (signUpClosed(refused)) onClosed();
        else setError(refusalWords(t, refused));
        return;
      }
      haptics.success();
      rememberSignIn("email");
      void writeValue(LAST_EMAIL, email);
      // A server that sends email sent this address a link to confirm it: the first run says where it went.
      if (canReset) rememberConfirmationSent(email);
    } catch (e) {
      setError(thrownWords(t, e));
    } finally {
      setPending(false);
      onWorking(false);
    }
  };

  const ready = name.trim().length > 0 && passwordState(password) === "ok";
  const submit = () => {
    if (!ready || pending) return;
    if (nameIsPassword(name, password)) {
      // The name field got the password: no account with a password for a name.
      setPassword("");
      setError(t("auth.flow.nameIsPassword"));
    } else void signUp();
  };

  return (
    <>
      <StageWords title={t("mobile.auth.flow.signUp")} lead={email} strong={email !== ""} />
      <View style={styles.answer}>
        <Locked when={pending} keepKeyboard style={styles.fields}>
          <AuthField
            ref={fieldRef}
            value={name}
            onChangeText={(value) => {
              setName(value);
              setError(null);
            }}
            placeholder={t("auth.flow.namePlaceholder")}
            autoCapitalize="words"
            autoComplete="name"
            textContentType="name"
            // Return hands the keyboard to the password, never closing it.
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => passwordField.current?.focus()}
            accessibilityLabel={t("auth.yourName")}
            autoFocus
          />
          {!error ? <NameHint name={name} /> : null}
          <PasswordField
            ref={passwordField}
            value={password}
            onChangeText={(value) => {
              setPassword(value);
              setError(null);
            }}
            fresh
            autoFocus={false}
            onSecretChange={face.setSecret}
            onShow={face.wink}
            onSubmitEditing={submit}
            label={t("invite.createPassword")}
          />
        </Locked>
        <ErrorLine error={error} />
        <Button
          variant="primary"
          wide
          label={t("auth.createAccount")}
          loading={pending}
          disabled={!ready}
          onPress={submit}
        />
      </View>
      <View style={styles.terms}>
        <InviteTerms />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  lead: { marginTop: 8 },
  strong: { fontWeight: "600" },
  answer: { marginTop: 24, gap: 16 },
  fields: { gap: 16 },
  terms: { marginTop: 24 },
});
