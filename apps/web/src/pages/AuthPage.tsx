import {
  ApiError,
  instanceQuery,
  invitationQuery,
  meQuery,
  type SignInOptions,
  type SignInProvider,
  useApi,
  useAuthConfig,
} from "@agenteschat/client";
import {
  ACCOUNT_NOT_LINKED,
  authErrorText,
  cancelledReturn,
  EARLY_ACCESS_OTHER_EMAIL,
  emailCodeRefusalText,
  errorText,
  signInCodeErrorText,
  signInRefusalText,
} from "@agenteschat/client/lib/errors";
import { signInFor } from "@agenteschat/client/lib/guards";
import { type HumanAction, isHumanCheckRefusal, withHumanCheck } from "@agenteschat/client/lib/human-check";
import { CODE_LENGTH, typedCode } from "@agenteschat/client/lib/join-requests";
import { normalizeUserCode } from "@agenteschat/client/lib/machines";
import { SIGN_IN_CODE_LENGTH, serverHost } from "@agenteschat/client/lib/server";
import {
  emailTypoFix,
  isEmail,
  looksLikePassword,
  nameIsPassword,
  passwordState,
  webmailOf,
} from "@agenteschat/client/lib/text";
import { Button, Icon, Input, Locked } from "@agenteschat/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/context";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AuthShell } from "@/components/AuthLayout";
import { HostingSheet } from "@/components/HostingChoice";
import { prepareBurst } from "@/components/Sky";
import { LastUsed, lastSignIn, rememberSignIn, SocialButtons, useSocialProviders } from "@/components/SocialButtons";
import { Trans } from "@/i18n/Trans";
import { announceAccountChange } from "@/lib/accounts";
import {
  browserSignInUrl,
  challengeOf,
  desktopPicksServer,
  inDesktopApp,
  newVerifier,
  SIGNED_IN_PATH,
  thisMac,
} from "@/lib/desktop";
import { useHumanCheck } from "@/lib/human-check";
import { usePageTitle } from "@/lib/page-title";
import { ownOrigins, publicOrigin } from "@/lib/public-origin";
import { softBreaks } from "@/lib/soft-breaks";
import { STORAGE_KEYS, sessionStore, storage } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { inAppPath } from "@/lib/web-push";

/**
 * Sign in and sign up in one flow: the e-mail
 * first, then the one next step the server says it needs (the password, the
 * provider the account signs in with, or the name and a new password).
 * "Esqueci a senha" happens in place. The agent reacts to what you do.
 * In the Mac app, Google/GitHub/Apple open in the browser and the window
 * waits for the sign-in to come back ("browser", ADR 0036). On the server the
 * app runs on this computer, its owner has no password: "Continue on this Mac"
 * asks the app, which signs them in (ADR 0060 §6). "Have a code?" takes the one-time sign-in another device of
 * the person's shows (Open on another device › Computer). An account with no password signs in with a code emailed
 * to it, where the server sends email.
 */
type Step =
  | "email"
  | "password"
  | "social"
  | "noPassword"
  | "name"
  | "newPassword"
  | "closed"
  | "expired"
  | "forgot"
  /** "Forgot password" on a server that sends no email: the way back in, said (ADR 0158). */
  | "forgotHere"
  | "sent"
  | "browser"
  | "ownerWaits"
  /** "Have a code?": the code another signed-in device shows. */
  | "code"
  /** The code emailed to an account with no password. */
  | "emailCode";

/** The steps that send something a bot could flood, and what their bot check is for (ADR 0075). */
const STEP_ACTIONS: Partial<Record<Step, HumanAction>> = {
  email: "email-lookup",
  password: "sign-in",
  newPassword: "sign-up",
  forgot: "password-reset",
  // Each sends the code to the address (`sendEmailCode`).
  noPassword: "sign-in",
  social: "sign-in",
  emailCode: "sign-in",
};

/** How often the Mac app's window asks whether the browser finished, and for how long. */
const REDEEM_EVERY_MS = 2000;
export const REDEEM_FOR_MS = 10 * 60_000;

/** The providers the desktop app's first screen starts a sign-in with (`/login?with=`, ADR 0265 §3). */
export type BrowserStartProvider = "google" | "apple";
export const isBrowserStartProvider = (v: unknown): v is BrowserStartProvider => v === "google" || v === "apple";

/**
 * Continue on this Mac refused for a reason the page can name (`sign_in_window` in the desktop app): the server's
 * owner deleted their account, or no account is left and the app opened its own window to make the new owner.
 */
const ownerRefusal = (e: unknown) =>
  e === "owner_gone" ? "auth.desktopOwner.gone" : e === "owner_none" ? "auth.desktopOwner.none" : undefined;

/**
 * Help under a new password, live: what's missing, or "Senha ok." Too short is a step on the way, never an error (the
 * button waits for it): only too long is.
 */
export function passwordHelp(t: TFunction, password: string) {
  const state = passwordState(password);
  if (state === "empty") return { text: t("auth.passwordHelp"), invalid: false };
  if (state === "ok") return { text: t("auth.passwordOk"), invalid: false };
  if (state === "long") return { text: t("auth.passwordTooLong"), invalid: true };
  return { text: t("auth.passwordMissing", { count: 8 - password.length }), invalid: false };
}

/** A new password's help: one pixel per character up to the 8 needed, then "Senha ok." */
export function PasswordHelp({ password }: { password: string }) {
  const { t } = useTranslation();
  const help = passwordHelp(t, password);
  const ok = passwordState(password) === "ok";
  return (
    <span className={help.invalid ? "auth__help auth__help--bad" : ok ? "auth__help auth__help--ok" : "auth__help"}>
      <span className="auth__meter" aria-hidden="true" data-done={ok || undefined}>
        {Array.from({ length: 8 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: eight fixed cells
          <i key={i} data-on={i < password.length || undefined} />
        ))}
      </span>
      {help.text}
    </span>
  );
}

/** A legal page: this app's own (`/terms`) opens in place, so the form keeps what was typed and Back returns to it. */
function LegalLink({ url, onLeave, children }: { url: string; onLeave?: () => void; children: ReactNode }) {
  const path = inAppPath(url, ownOrigins());
  return path ? (
    <Link to={path} onClick={onLeave}>
      {children}
    </Link>
  ) : (
    <a href={url}>{children}</a>
  );
}

/** "By continuing you agree to the Terms and the Privacy policy", where the server has both. */
export function TermsLine({
  terms,
  privacy,
  onLeave,
}: {
  terms?: string | null;
  privacy?: string | null;
  /** Called before this app's own legal page opens in place of the form. */
  onLeave?: () => void;
}) {
  const { t } = useTranslation();
  if (!terms || !privacy) return null;
  return (
    <p className="auth__fine">
      {t("auth.termsBefore")}
      <LegalLink url={terms} onLeave={onLeave}>
        {t("auth.terms")}
      </LegalLink>
      {t("auth.termsMiddle")}
      <LegalLink url={privacy} onLeave={onLeave}>
        {t("auth.privacy")}
      </LegalLink>
      {t("auth.termsAfter")}
    </p>
  );
}

/** Under a name step's field: a soft line, never a block, when what's typed there looks like a password. */
export function NameHint({ name }: { name: string }) {
  const { t } = useTranslation();
  if (!looksLikePassword(name)) return null;
  return (
    <span className="auth__help" role="status">
      {t("auth.flow.nameLooksLikePassword")}
    </span>
  );
}

export function AuthPage({
  start,
  redirect,
  email: initialEmail,
  access,
  refused,
  adding = false,
  startWith,
}: {
  start: "in" | "up";
  redirect?: string;
  email?: string;
  /** An early-access link's token (`/signup?access=`): it opens sign-up for the address it was sent to. */
  access?: string;
  /**
   * The code of a provider sign-in that didn't finish or the server refused (`/login?error=`), said in the person's
   * words. An unconfirmed password account's comes with its address in `email`, to make a new password from here.
   */
  refused?: string;
  /** Opened by "Add account" (ADR 0183): someone is signed in and stays so; the page offers the way back to them. */
  adding?: boolean;
  /**
   * `/login?with=google|apple`, from the desktop app's first screen (ADR 0265 §3): in the app, that provider's sign-in
   * in the browser starts at once, or the e-mail step where this server doesn't offer it.
   */
  startWith?: BrowserStartProvider;
}) {
  const { t } = useTranslation();
  usePageTitle([start === "up" ? t("auth.createAccount") : t("auth.signIn")]);
  const api = useApi();
  const auth = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const config = useAuthConfig();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState(() => initialEmail ?? sessionStore.get(STORAGE_KEYS.signInEmail) ?? "");
  // Read once: a later visit to the sign-in (after signing out) starts empty again.
  useEffect(() => {
    sessionStore.remove(STORAGE_KEYS.signInEmail);
  }, []);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [mailed, setMailed] = useState("");
  const [resent, setResent] = useState(false);
  const [options, setOptions] = useState<SignInOptions | null>(null);
  const canReset = config.data?.passwordReset === true;
  // Cancelled at the provider (`access_denied`): news, never an error, as every provider's return says it: the page
  // comes back as it was, with no alert, and a toast says so once.
  const cancelled = cancelledReturn(refused);
  const refusal = refused && !cancelled ? signInRefusalText(t, refused, canReset) : null;
  const toast = useToast();
  const cancelSaid = useRef(false);
  useEffect(() => {
    if (!cancelled || cancelSaid.current) return;
    cancelSaid.current = true;
    toast.show(t("auth.refused.cancelled"), "neutral");
  }, [cancelled, t, toast]);
  const [error, setError] = useState<string | null>(refusal);
  const [wrong, setWrong] = useState(false);
  const [pending, setPending] = useState(false);
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const [passFocus, setPassFocus] = useState(false);
  const [wink, setWink] = useState(false);
  const header = useRef<HTMLElement>(null);
  const human = useHumanCheck(config.data?.ownerClaim ? null : (STEP_ACTIONS[step] ?? null));
  const linkedProviders = useSocialProviders(options?.providers);
  const allProviders = useSocialProviders();
  const termsUrl = config.data?.termsUrl;
  const privacyUrl = config.data?.privacyUrl;
  const desktop = inDesktopApp();
  const instance = useQuery(instanceQuery(api));
  const [hosting, setHosting] = useState(false);
  const lastId = useId();
  // The e-mail's Continue carries "Último usado" too, on the first step, as the providers' buttons do.
  const emailWasLast = step === "email" && lastSignIn() === "email";
  // Where this sign-in leads, in place of the general line, read from the address alone: only what the page before
  // already showed (an invitation's workspace, by its token; the ready email's Connect an AI or Create an agent).
  const goal = signInFor(redirect);
  const invite = goal && "invite" in goal ? goal.invite : "";
  const invitation = useQuery({ ...invitationQuery(api, invite), enabled: invite !== "" });
  const joining = invitation.data && !invitation.data.closed ? invitation.data : null;
  const purpose =
    goal && "connect" in goal
      ? t("auth.flow.toConnectAi")
      : goal && "create" in goal
        ? t("auth.flow.toCreateAgent")
        : goal && "authorize" in goal
          ? t("auth.flow.toAuthorizeApp")
          : joining
            ? t(joining.kind === "link" ? "auth.flow.toAsk" : "auth.flow.toJoin", { org: joining.orgName })
            : null;
  const [browser, setBrowser] = useState<{
    provider: SignInProvider;
    verifier: string;
    requestId: string;
    code: string;
  } | null>(null);
  // The browser's sign-in ran out (`REDEEM_FOR_MS`) without coming back: the window says so, with Start again.
  const [browserExpired, setBrowserExpired] = useState(false);
  // This server runs inside the app here: the app signs its owner in.
  const [local, setLocal] = useState(false);
  // In the app, until it said whether this is its own server: the provider buttons wait, never shown then taken away.
  const [placeKnown, setPlaceKnown] = useState(!desktop);
  const [ownerPending, setOwnerPending] = useState(false);
  // The server's owner deleted their account: Continue on this Mac signs nobody in, so it is offered no more.
  const [ownerGone, setOwnerGone] = useState(false);
  // The server the app runs on this computer: its owner signs in with Continue on this Mac, and a provider's sign-in
  // needs an address registered with that provider, which a computer's own server doesn't have.
  const offeredProviders = local || !placeKnown ? [] : allProviders;
  // A window on another computer of a server the app runs (run here): its owner has no password, so the way back in
  // (the code from Open on another device) is said before the email.
  const ownerElsewhere = placeKnown && !local && start === "in" && config.data?.ownerOnItsComputer === true;
  useEffect(() => {
    if (!desktop) return;
    void thisMac
      .status()
      .then((s) => setLocal(s.local === true))
      .catch(() => {})
      .finally(() => setPlaceKnown(true));
  }, [desktop]);
  const continueHere = async () => {
    setOwnerPending(true);
    setError(null);
    try {
      // The app moves this window to the sign-in it made; nothing to do here after.
      await thisMac.signIn();
    } catch (e) {
      setError(t(ownerRefusal(e) ?? "common.unknownError"));
      setOwnerGone(e === "owner_gone");
      setOwnerPending(false);
    }
  };
  // The owner's session ended (it expired, or this window never had one) on the server the app runs here: the app
  // signs them in again at once, as Continue on this Mac does. Not after Sign out by hand, nor when the page came for
  // something else (an invitation, a provider's refusal, an address to sign in with): the screen waits then.
  const ownerAgain = local && start === "in" && !refused && !goal && !initialEmail && !adding;
  const ownerTried = useRef(false);
  useEffect(() => {
    if (!ownerAgain || ownerTried.current || storage.get(STORAGE_KEYS.signedOut) === "1") return;
    ownerTried.current = true;
    setOwnerPending(true);
    // Refused (too soon after another, the server not up yet): the screen stays, its button one click away.
    void thisMac.signIn().catch((e) => {
      setOwnerPending(false);
      const why = ownerRefusal(e);
      if (why) setError(t(why));
      setOwnerGone(e === "owner_gone");
    });
  }, [ownerAgain, t]);

  // "Add account": whoever is signed in stays so, one click back.
  const stays = useQuery({ ...meQuery(api), enabled: adding }).data ?? null;

  const go = (next: Step) => {
    setError(null);
    setWrong(false);
    setShow(false);
    setStep(next);
  };

  // A provider's refusal still in view says nothing against the address in the field. An unconfirmed account's has its
  // address, and on a server that emails, a new password is a click away. Never a new confirmation: that would keep
  // the password of whoever made the account (ADR 0006).
  const providerRefused = refusal !== null && error === refusal;
  // Nor does Continue on this Mac's refusal: no address typed here makes its owner sign in.
  const ownerRefused = error === t("auth.desktopOwner.gone") || error === t("auth.desktopOwner.none");
  const offerReset = providerRefused && refused === ACCOUNT_NOT_LINKED && canReset && isEmail(email);

  const fail = (e: unknown) =>
    setError(e instanceof ApiError && e.status === 429 ? t("auth.tooManyTries") : errorText(t, e));

  /** Who is this e-mail: the next step follows from the server's answer. */
  const lookUp = async (value = email) => {
    setPending(true);
    setError(null);
    try {
      const found = await withHumanCheck(human.check, (token) =>
        api.account.signInOptions({ email: value.trim(), ...(access ? { access } : {}) }, token),
      );
      setOptions(found);
      setPassword("");
      if (found.account) go(found.password ? "password" : found.providers.length > 0 ? "social" : "noPassword");
      else go(found.canSignUp ? "name" : found.accessExpired ? "expired" : "closed");
    } catch (e) {
      fail(e);
    } finally {
      setPending(false);
    }
  };

  // Came with the e-mail (an invitation's "Entrar"): straight to the next step. Back from a refused provider, the
  // refusal stays in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the e-mail in the link
  useEffect(() => {
    if (initialEmail && isEmail(initialEmail) && !refused) void lookUp(initialEmail);
  }, []);

  // `to` is a path with its query (an email's `?open=`, `?connect=ai`): an href, not a route. One under /api/ (an
  // OAuth callback that waited for this sign-in) is the server's: a full load.
  const enter = async (to: string) => {
    prepareBurst(header.current ?? document.body)();
    // An account added beside another (ADR 0183): the browser's other tabs were the other one's.
    if (adding) announceAccountChange();
    qc.clear();
    if (to.startsWith("/api/")) return window.location.assign(to);
    await navigate({ href: to });
  };

  const signIn = async () => {
    setPending(true);
    setError(null);
    // The e-mail's lookup passed the bot check: its pass stands for this step's (ADR 0075), so nobody is asked twice.
    const result = await withHumanCheck(
      human.check,
      (token) => auth.signIn({ email: email.trim(), password }, token),
      options?.pass,
    );
    setPending(false);
    if (!result.ok) {
      setWrong(result.status === 401);
      // Checked by code: a refused origin is a 403 too, and its own words tell an admin what to fix.
      setError(result.status === 401 ? null : authErrorText(t, result));
      return;
    }
    rememberSignIn("email");
    await enter(redirect ?? "/");
  };

  const signUp = async () => {
    setPending(true);
    setError(null);
    const result = await withHumanCheck(
      human.check,
      (token) =>
        auth.signUp({ name: name.trim(), email: email.trim(), password, ...(access ? { access } : {}) }, token),
      options?.pass,
    );
    setPending(false);
    if (!result.ok) {
      // The bot check's 403 and an early-access link for another address say so by their codes: only another 403
      // means sign-up is closed.
      if (result.status === 403 && !isHumanCheckRefusal(result.code) && result.code !== EARLY_ACCESS_OTHER_EMAIL)
        return go("closed");
      setError(authErrorText(t, result));
      return;
    }
    rememberSignIn("email");
    // A server that sends email sent this address a link to confirm it: the onboarding says where it went.
    if (canReset) sessionStore.set(STORAGE_KEYS.confirmationSent, email.trim().toLowerCase());
    await enter(redirect ?? "/onboarding");
  };

  const signInWithCode = async () => {
    setPending(true);
    setError(null);
    const result = await auth.signInCode(code);
    setPending(false);
    if (!result.ok) {
      setError(signInCodeErrorText(t, result));
      return;
    }
    storage.remove(STORAGE_KEYS.signedOut);
    await enter(redirect ?? "/");
  };

  /**
   * Emails the account its code: a code that went out a moment ago is no refusal, the step to type it opens. On that
   * step, with no countdown, it is: Mandar outro never says another went.
   */
  const sendEmailCode = async () => {
    setPending(true);
    setError(null);
    const again = step === "emailCode";
    const result = await withHumanCheck(human.check, (token) => auth.sendEmailCode(email.trim(), token), options?.pass);
    setPending(false);
    if (!result.ok && (again || result.code !== "reauth.code_wait")) {
      setError(emailCodeRefusalText(t, result) ?? authErrorText(t, result));
      return;
    }
    if (again) {
      setError(null);
      setResent(true);
      return;
    }
    setMailed("");
    setResent(false);
    go("emailCode");
  };

  const signInWithEmailCode = async () => {
    setPending(true);
    setError(null);
    setResent(false);
    const result = await auth.signInEmailCode({ email: email.trim(), code: mailed });
    setPending(false);
    if (!result.ok) {
      setError(emailCodeRefusalText(t, result) ?? authErrorText(t, result));
      return;
    }
    rememberSignIn("email");
    await enter(redirect ?? "/");
  };

  const sendReset = async () => {
    setPending(true);
    setError(null);
    const result = await withHumanCheck(
      human.check,
      (token) =>
        auth.requestPasswordReset(
          // The e-mail's link opens this server's public address, never the loopback one of the computer it runs on.
          { email: email.trim(), redirectTo: `${publicOrigin()}/reset-password` },
          token,
        ),
      options?.pass,
    );
    setPending(false);
    if (!result.ok) {
      setError(authErrorText(t, result));
      return;
    }
    go("sent");
  };

  const ready =
    step === "email" || step === "forgot"
      ? isEmail(email)
      : step === "password"
        ? password.length > 0
        : step === "name"
          ? name.trim().length > 0
          : step === "newPassword"
            ? passwordState(password) === "ok"
            : step === "code"
              ? normalizeUserCode(code).length === SIGN_IN_CODE_LENGTH
              : step === "emailCode"
                ? mailed.length === CODE_LENGTH
                : false;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready || pending) return;
    if (step === "email") void lookUp();
    else if (step === "password") void signIn();
    else if (step === "name") go("newPassword");
    else if (step === "newPassword" && nameIsPassword(name, password)) {
      // The name step got the password: no account with a password for a name.
      setPassword("");
      go("name");
      setError(t("auth.flow.nameIsPassword"));
    } else if (step === "newPassword") void signUp();
    else if (step === "forgot") void sendReset();
    else if (step === "code") void signInWithCode();
    else if (step === "emailCode") void signInWithEmailCode();
  };

  /** The Mac app: the provider in the browser; this window keeps the verifier, shows the code and waits. */
  const signInInBrowser = async (provider: SignInProvider) => {
    const verifier = newVerifier();
    const challenge = await challengeOf(verifier);
    const opened = await auth.desktopOpen(challenge).catch(() => null);
    if (!opened) return;
    setBrowserExpired(false);
    setBrowser({ provider, verifier, requestId: opened.requestId, code: opened.code });
    go("browser");
    window.location.assign(browserSignInUrl(provider, opened.requestId, access));
  };
  const reopenBrowser = () => {
    if (browser) window.location.assign(browserSignInUrl(browser.provider, browser.requestId, access));
  };

  // Asks every 2 s and whenever the window comes back to the front; a full load after, so everything starts signed in.
  useEffect(() => {
    if (step !== "browser" || !browser) return;
    let stopped = false;
    const check = async () => {
      if (stopped || !(await auth.desktopRedeem(browser.verifier).catch(() => false)) || stopped) return;
      // The code is matched in the browser, so once the session arrives the window just loads signed in.
      stopped = true;
      window.location.assign(`${SIGNED_IN_PATH}?${new URLSearchParams({ to: redirect ?? "/" })}`);
    };
    const timer = setInterval(() => void check(), REDEEM_EVERY_MS);
    const giveUp = setTimeout(() => {
      clearInterval(timer);
      stopped = true;
      setBrowserExpired(true);
    }, REDEEM_FOR_MS);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      clearInterval(timer);
      clearTimeout(giveUp);
      window.removeEventListener("focus", onFocus);
    };
  }, [step, browser, auth, redirect]);

  // From the app's first screen (`/login?with=`): once the app said where this is and the providers are known, the
  // address drops the provider (a reload never opens the browser again), then its sign-in starts in the browser. A
  // provider this server doesn't offer leaves the e-mail step. The router keeps search keys the route didn't validate
  // next to the ones it did, so `?with=github` arrives as it is: only Google and Apple start by themselves.
  const startedWith = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as soon as the place is known
  useEffect(() => {
    if (!startWith || !desktop || !placeKnown || startedWith.current) return;
    startedWith.current = true;
    const offered = isBrowserStartProvider(startWith) && offeredProviders.includes(startWith);
    void navigate({
      to: ".",
      replace: true,
      search: ((prev: Record<string, unknown>) => ({ ...prev, with: undefined })) as never,
    }).then(() => {
      if (offered) void signInInBrowser(startWith);
    });
  }, [startWith, desktop, placeKnown]);

  const capsKey = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.("CapsLock") ?? false);
  const toggleShow = () => {
    setShow((s) => !s);
    if (!show) {
      setWink(true);
      setTimeout(() => setWink(false), 900);
    }
  };

  // The agent: eyes shut while you type a hidden password, a wink when you show it, a frown when it's wrong.
  const secret = (step === "password" || step === "newPassword") && passFocus && !show;
  const expression = wrong ? "cross" : wink ? "wink" : secret ? "closed" : step === "sent" ? "happy" : undefined;

  const first = name.trim().split(/\s+/)[0] ?? "";
  const providerNames = linkedProviders.map((p) => t(`auth.provider.${p}`)).join(" · ");
  // A step with nothing to add under its question has no lead: the field and its help line say the rest.
  const bubble: Record<Step, [string, string?]> = {
    email:
      start === "up"
        ? [t("auth.flow.emailUp")]
        : purpose || ownerElsewhere
          ? [t("auth.flow.email"), purpose ?? t("auth.flow.ownerElsewhere")]
          : [t("auth.flow.email")],
    password: wrong ? [t("auth.flow.wrong")] : purpose ? [t("auth.flow.password"), purpose] : [t("auth.flow.password")],
    social: [t("auth.flow.social", { providers: providerNames })],
    noPassword: canReset
      ? [t("auth.flow.noPasswordEmail"), t("auth.flow.noPasswordEmailLead")]
      : [t("auth.flow.noPassword"), local ? t("auth.desktopOwner.text") : t("auth.code.lead")],
    name: [t("auth.flow.name"), t("auth.flow.nameLead")],
    newPassword: [first ? t("auth.flow.newPasswordNamed", { name: first }) : t("auth.flow.newPassword")],
    closed: [t("auth.flow.closed"), t("auth.flow.closedLead")],
    expired: [
      t("auth.flow.expired"),
      config.data?.supportEmail
        ? t("auth.flow.expiredLead", { email: config.data.supportEmail })
        : t("auth.flow.expiredLeadAsk"),
    ],
    forgot: [t("auth.flow.forgot")],
    forgotHere: local
      ? [t("auth.forgotHere.ownerTitle"), t("auth.forgotHere.ownerLead")]
      : [t("auth.forgotHere.title"), t("auth.forgotHere.lead")],
    sent: [t("auth.flow.sent", { email: email.trim() }), t("auth.flow.sentLead")],
    browser: browserExpired
      ? [t("auth.desktop.timedOut"), t("auth.desktop.timedOutLead")]
      : [
          t("auth.desktop.browser"),
          t("auth.desktop.browserLead", { provider: browser ? t(`auth.provider.${browser.provider}`) : "" }),
        ],
    ownerWaits: [t("auth.flow.ownerWaits"), t("auth.flow.ownerWaitsLead")],
    code: [t("auth.code.title"), t("auth.code.lead")],
    emailCode: [t("auth.flow.emailCode"), t("auth.flow.emailCodeLead")],
  };
  // No account yet, and only the installer's owner link makes the first one: nothing to sign in to here.
  const shown: Step = config.data?.ownerClaim ? "ownerWaits" : step;
  const [title, lead] = bubble[shown];

  const fix = step === "email" || step === "forgot" ? emailTypoFix(email) : null;
  const help = passwordHelp(t, password);
  const mail = webmailOf(email);
  // Only with an address typed: a provider's sign-in has none, and its account is the one picked at the provider. A dead
  // end (closed, expired) has its own "Use another email", so no Change beside the address.
  const who = email.trim() !== "" &&
    step !== "email" &&
    step !== "closed" &&
    step !== "expired" &&
    step !== "forgot" &&
    step !== "sent" &&
    step !== "browser" &&
    step !== "code" && (
      <span className="auth__who ac-iconline">
        <Icon name="mail" size={14} />
        <span className="auth__who-email">{softBreaks(email.trim(), "@")}</span>
        <button type="button" className="auth__who-change" onClick={() => go("email")}>
          {t("auth.flow.change")}
        </button>
      </span>
    );

  // Which server this signs in to, on every step, with Change: the desktop app's window of servers (it keeps several,
  // and the same screen on another one looks the same, ADR 0158), or on the web "Onde fica o seu workspace?". Said
  // once the server said whether it is the Cloud (and, in the app, whether it is the app's own). Never on a registered
  // host (ADR 0194): its pages name it, not the product's service, and the product's chooser isn't theirs.
  const here = window.location.origin;
  const cloudHere = instance.data?.cloud;
  const changes = !desktop || desktopPicksServer();
  const placeShown = cloudHere !== undefined && placeKnown && config.data !== undefined && !config.data.host;
  // The web's Cloud is where nearly everyone signs in: no line for it, only the cloud beside the language, which opens
  // the same choice. The app on a computer and a server of one's own keep the line: there, which one is news.
  const cloudCorner = placeShown && cloudHere && !desktop && !local && (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      iconOnly
      icon="cloud"
      title={t("auth.server.change")}
      aria-label={t("auth.server.change")}
      onClick={() => setHosting(true)}
    />
  );
  const serverLine = placeShown && !cloudCorner && (
    <p className="auth__place">
      <Icon name={local ? "computer" : cloudHere ? "cloud" : "globe"} size={14} />
      <span className="auth__place-where">
        {local ? (
          <Trans i18nKey="auth.server.intoHere" components={{ b: <b /> }} />
        ) : cloudHere ? (
          <Trans i18nKey="auth.server.intoCloud" components={{ b: <b /> }} />
        ) : (
          <Trans i18nKey="auth.server.into" values={{ server: serverHost(here) }} components={{ b: <b /> }} />
        )}
      </span>
      {changes && (
        <>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            className="ac-link auth__place-change"
            aria-label={t("auth.server.change")}
            onClick={() => (desktop ? void thisMac.otherServer().catch(() => {}) : setHosting(true))}
          >
            {t("auth.flow.change")}
          </button>
        </>
      )}
    </p>
  );

  const passwordInput = (fresh: boolean) => (
    <div className="auth__pass">
      <Input
        className="auth__big"
        type={show ? "text" : "password"}
        aria-label={fresh ? t("invite.createPassword") : t("auth.password")}
        placeholder={fresh ? t("invite.createPassword") : t("auth.password")}
        autoComplete={fresh ? "new-password" : "current-password"}
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
          setWrong(false);
        }}
        onKeyDown={capsKey}
        onKeyUp={capsKey}
        onFocus={() => setPassFocus(true)}
        onBlur={() => setPassFocus(false)}
        invalid={wrong || (fresh && help.invalid)}
        autoFocus
      />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        iconOnly
        icon={show ? "eyeOff" : "eye"}
        aria-label={show ? t("auth.hidePassword") : t("auth.showPassword")}
        aria-pressed={show}
        className="auth__eye"
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggleShow}
      />
    </div>
  );

  const capsNote = caps && passFocus && (
    <span className="auth__caps">
      <Icon name="arrowUp" size={14} />
      {t("auth.capsLock")}
    </span>
  );

  const submitLabel: Partial<Record<Step, string>> = {
    email: t("auth.flow.continue"),
    password: t("auth.signIn"),
    name: t("auth.flow.continue"),
    newPassword: t("auth.createAccount"),
    forgot: t("auth.flow.sendLink"),
    code: t("auth.signIn"),
    emailCode: t("auth.signIn"),
  };

  return (
    <AuthShell corner={cloudCorner}>
      <form className="auth__form" onSubmit={submit} noValidate>
        <header className="auth__ask" ref={header} data-burst>
          <AgentAvatar
            name="agentes.chat"
            size="lg"
            state={pending || (step === "browser" && !browserExpired) ? "writing" : undefined}
            expression={expression}
          />
          <div className="auth__bubble" key={`${shown}-${wrong}-${browserExpired}`} aria-live="polite">
            <h1 className="auth__title">{title}</h1>
            {lead && <p className="auth__lead">{lead}</p>}
          </div>
        </header>

        {shown !== "ownerWaits" && (
          <div className="auth__step" key={shown}>
            <Locked when={pending || ownerPending}>
              {who}

              {local && !ownerGone && (step === "email" || step === "noPassword") && (
                <>
                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    block
                    loading={ownerPending}
                    onClick={() => void continueHere()}
                  >
                    {t("auth.desktopOwner.continue")}
                  </Button>
                  {step === "email" && (
                    <>
                      <p className="auth__fine">{t("auth.desktopOwner.text")}</p>
                      <div className="auth__or">{t("common.or")}</div>
                    </>
                  )}
                </>
              )}

              {(step === "email" || step === "forgot") && (
                <div className="auth__field">
                  <Input
                    className="auth__big"
                    type="email"
                    inputMode="email"
                    aria-label={t("auth.email")}
                    autoComplete="email"
                    placeholder={t("auth.flow.emailPlaceholder")}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    invalid={error !== null && !providerRefused && !ownerRefused}
                    autoFocus
                  />
                  {fix && (
                    <button type="button" className="auth__fix" onClick={() => setEmail(fix)}>
                      {t("auth.flow.didYouMean", { email: fix })}
                    </button>
                  )}
                </div>
              )}

              {step === "password" && (
                <div className="auth__field">
                  {passwordInput(false)}
                  {capsNote}
                </div>
              )}

              {step === "name" && (
                <div className="auth__field">
                  <Input
                    className="auth__big"
                    aria-label={t("auth.yourName")}
                    autoComplete="name"
                    spellCheck={false}
                    placeholder={t("auth.flow.namePlaceholder")}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoFocus
                  />
                  {!error && <NameHint name={name} />}
                </div>
              )}

              {step === "newPassword" && (
                <div className="auth__field">
                  {passwordInput(true)}
                  <PasswordHelp password={password} />
                  {capsNote}
                </div>
              )}

              {step === "code" && (
                <div className="auth__field">
                  <Input
                    className="auth__big auth__codeInput"
                    aria-label={t("auth.code.label")}
                    placeholder={"ABCD-EFGH"}
                    autoComplete="one-time-code"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={16}
                    value={code}
                    onChange={(e) => setCode(e.target.value.toUpperCase())}
                    invalid={error !== null}
                    autoFocus
                  />
                </div>
              )}

              {step === "emailCode" && (
                <div className="auth__field">
                  <Input
                    className="auth__big ac-input--code"
                    placeholder={"0".repeat(CODE_LENGTH)}
                    aria-label={t("auth.flow.emailCodeLabel")}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={mailed}
                    onChange={(e) => {
                      setMailed(typedCode(e.target.value));
                      setResent(false);
                    }}
                    invalid={error !== null}
                    autoFocus
                  />
                  {resent && !error && (
                    <span className="auth__help" role="status">
                      {t("auth.flow.codeResent")}
                    </span>
                  )}
                </div>
              )}

              {(submitLabel[step] || step === "noPassword" || step === "social") && human.slot}

              {error && (
                <p className="auth__error ac-iconline" role="alert">
                  <Icon name="alert" size={14} />
                  {offerReset ? (
                    <span>
                      {error}
                      <br />
                      <button type="button" className="ac-link" onClick={() => go("forgot")}>
                        {t("auth.unconfirmedReset")}
                      </button>
                    </span>
                  ) : (
                    error
                  )}
                </p>
              )}

              {submitLabel[step] && (
                <div className="auth-last-host">
                  <Button
                    type="submit"
                    variant={local && !ownerGone && step === "email" ? "default" : "primary"}
                    size="lg"
                    block
                    kbd={["↵"]}
                    loading={pending}
                    disabled={!ready}
                    aria-describedby={emailWasLast ? lastId : undefined}
                  >
                    {submitLabel[step]}
                  </Button>
                  {emailWasLast && <LastUsed id={lastId} />}
                </div>
              )}

              {step === "email" && offeredProviders.length > 0 && (
                <>
                  <div className="auth__or">{t("common.or")}</div>
                  <SocialButtons
                    callbackURL={redirect ?? "/"}
                    providers={offeredProviders}
                    onSocial={desktop ? (p) => void signInInBrowser(p) : undefined}
                    earlyAccess={access}
                  />
                </>
              )}

              {step === "email" &&
                start === "in" &&
                !local &&
                (ownerElsewhere ? (
                  <Button type="button" size="lg" block onClick={() => go("code")}>
                    {t("auth.code.ask")}
                  </Button>
                ) : (
                  <button type="button" className="auth__quiet" onClick={() => go("code")}>
                    {t("auth.code.ask")}
                  </button>
                ))}

              {step === "code" && (
                <button type="button" className="auth__quiet" onClick={() => go("email")}>
                  {t("auth.flow.back")}
                </button>
              )}

              {step === "password" && (
                <button type="button" className="auth__quiet" onClick={() => go(canReset ? "forgot" : "forgotHere")}>
                  {t("auth.forgotPassword")}
                </button>
              )}

              {step === "social" && (
                <>
                  <SocialButtons
                    callbackURL={redirect ?? "/"}
                    providers={linkedProviders}
                    onSocial={desktop ? (p) => void signInInBrowser(p) : undefined}
                  />
                  {canReset && (
                    <Button type="button" variant="link" className="auth__quiet" onClick={() => void sendEmailCode()}>
                      {t("auth.flow.codeInstead")}
                    </Button>
                  )}
                  <button type="button" className="auth__quiet" onClick={() => go(canReset ? "forgot" : "forgotHere")}>
                    {t("auth.flow.createPassword")}
                  </button>
                </>
              )}

              {step === "noPassword" && canReset && (
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  block
                  loading={pending}
                  onClick={() => void sendEmailCode()}
                >
                  {t("auth.flow.sendCode")}
                </Button>
              )}

              {step === "emailCode" && (
                <Button
                  type="button"
                  variant="link"
                  className="auth__quiet"
                  loading={pending}
                  onClick={() => void sendEmailCode()}
                >
                  {t("auth.flow.resendCode")}
                </Button>
              )}

              {step === "browser" && browserExpired && browser && (
                <>
                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    block
                    onClick={() => void signInInBrowser(browser.provider)}
                  >
                    {t("auth.desktop.startAgain")}
                  </Button>
                  <button type="button" className="auth__quiet" onClick={() => go("email")}>
                    {t("auth.desktop.otherWay")}
                  </button>
                </>
              )}

              {step === "browser" && !browserExpired && (
                <>
                  {browser && (
                    <div className="auth__code">
                      <span className="auth__codeValue">{browser.code}</span>
                      <p className="auth__fine">{t("auth.desktop.codeHint")}</p>
                    </div>
                  )}
                  <Button type="button" size="lg" block onClick={reopenBrowser}>
                    {t("auth.desktop.reopen")}
                  </Button>
                  <button type="button" className="auth__quiet" onClick={() => go("email")}>
                    {t("auth.desktop.otherWay")}
                  </button>
                </>
              )}

              {step === "noPassword" && !canReset && !local && (
                <Button type="button" variant="primary" size="lg" block onClick={() => go("code")}>
                  {t("auth.code.ask")}
                </Button>
              )}

              {(step === "closed" || step === "expired" || step === "noPassword") && (
                <Button
                  type="button"
                  variant={step === "noPassword" ? "default" : "primary"}
                  size="lg"
                  block
                  onClick={() => go("email")}
                >
                  {t("auth.flow.otherEmail")}
                </Button>
              )}

              {step === "forgotHere" &&
                (local ? (
                  <>
                    <Button
                      type="button"
                      variant="primary"
                      size="lg"
                      block
                      loading={ownerPending}
                      onClick={() => {
                        // Once signed in, the account menu opens "Create a new password" (`newPasswordAsk`).
                        sessionStore.set(STORAGE_KEYS.newPasswordAsk, "1");
                        void continueHere();
                      }}
                    >
                      {t("auth.desktopOwner.continue")}
                    </Button>
                    <p className="auth__fine">{t("auth.forgotHere.notOwner")}</p>
                    <button type="button" className="auth__quiet" onClick={() => go("password")}>
                      {t("auth.flow.back")}
                    </button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    block
                    onClick={() => go(options?.password ? "password" : "email")}
                  >
                    {t("auth.forgotHere.back")}
                  </Button>
                ))}

              {step === "forgot" && (
                <button
                  type="button"
                  className="auth__quiet"
                  onClick={() => go(options?.password ? "password" : "email")}
                >
                  {t("auth.flow.back")}
                </button>
              )}

              {step === "sent" && (
                <>
                  {mail && (
                    <Button asChild variant="primary" size="lg" block>
                      <a href={mail.url} target="_blank" rel="noopener noreferrer">
                        {t("auth.flow.openMail", { app: mail.name })}
                      </a>
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant={mail ? "default" : "primary"}
                    size="lg"
                    block
                    onClick={() => go("password")}
                  >
                    {t("auth.flow.backToSignIn")}
                  </Button>
                </>
              )}

              {(step === "email" || step === "newPassword") && (
                <TermsLine
                  terms={termsUrl}
                  privacy={privacyUrl}
                  onLeave={() => sessionStore.set(STORAGE_KEYS.signInEmail, email)}
                />
              )}
            </Locked>
          </div>
        )}
        {serverLine}
        {stays && (
          <button type="button" className="auth__quiet" onClick={() => void navigate({ to: "/" })}>
            {t("auth.flow.backToAccount", { name: stays.user.name })}
          </button>
        )}
      </form>
      {!desktop && cloudHere !== undefined && (
        <HostingSheet open={hosting} onOpenChange={setHosting} here={here} cloud={cloudHere} />
      )}
    </AuthShell>
  );
}
