import { type SignInProvider, useAuthConfig } from "@agenteschat/client";
import { cancelledReturn, signInRefusalText } from "@agenteschat/client/lib/errors";
import { Button } from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/context";
import { AuthSays, AuthShell, OpenAgentesButton } from "@/components/AuthLayout";
import { OpenAppButton, useBackToApp } from "@/components/BackToApp";
import { APP_FRONT_LINK, BROWSER_SIGN_IN_PATH } from "@/lib/desktop";

/**
 * In the browser, for the Mac app's window (ADR 0036): goes to the provider, and
 * when it comes back (`done`), shows the request's code and asks the person to
 * confirm it matches the code on their computer. The hand-over happens only after
 * that explicit confirmation, so a link that jumps straight here signs no one in.
 * A refusal (`error`, the provider's or the server's) comes back here too: why, and
 * back to the app to try again, never the provider once more.
 * `access`: an early-access link's token the app's window had, for the sign-up this makes.
 * `back`: the app takes its link back (`APP_FRONT_LINK`): once done, the page hands the person back to it. On macOS
 * that link ends the system's sign-in sheet the page runs in (apps/desktop sign_in_sheet.rs), which closes it; in a
 * browser tab it asks to open the app and the tab tries to close. The app's window signs itself in and comes forward
 * either way, so the done page has no button of its own, only that the tab can be closed.
 */
export function DesktopSignInPage({
  provider,
  request,
  done,
  error,
  access,
  back = false,
}: {
  provider?: SignInProvider;
  request?: string;
  done: boolean;
  error?: string;
  access?: string;
  back?: boolean;
}) {
  const { t } = useTranslation();
  const auth = useAuth();
  // A refusal points to a password reset only where this server can mail its link.
  const canReset = useAuthConfig().data?.passwordReset === true;
  const [state, setState] = useState<"opening" | "confirm" | "done" | "expired" | "refused">("opening");
  const [code, setCode] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (error) {
      setState("refused");
      return;
    }
    if (!provider || !request) {
      setState("expired");
      return;
    }
    if (!done) {
      const keep: Record<string, string> = back ? { back: "1" } : {};
      const after = `${BROWSER_SIGN_IN_PATH}?${new URLSearchParams({ provider, request, done: "1", ...keep })}`;
      const refused = `${BROWSER_SIGN_IN_PATH}?${new URLSearchParams({ provider, request, ...keep })}`;
      void auth.signInSocial(provider, after, access, refused).then((r) => {
        if (!r.ok) setState("expired");
      });
      return;
    }
    void auth.desktopRequestCode(request).then((c) => {
      if (!c) setState("expired");
      else {
        setCode(c);
        setState("confirm");
      }
    });
  }, [auth, provider, request, done, error, access, back]);
  const toApp = state === "done" && back;
  useBackToApp(toApp ? APP_FRONT_LINK : null);

  const confirm = async () => {
    if (!request || working) return;
    setWorking(true);
    const r = await auth.desktopHandoff(request).catch(() => ({ ok: false }));
    setWorking(false);
    setState(r.ok ? "done" : "expired");
  };

  const name = provider ? t(`auth.provider.${provider}`) : "";
  // A cancel at the provider is its own title: "didn't finish" over "was cancelled" would say it twice. Any other
  // refusal's why ends in its own way on, so no second one follows it.
  const why = state === "refused" && error ? signInRefusalText(t, error, canReset) : "";
  const [title, lead] =
    state === "done"
      ? [t("auth.desktop.done"), t("auth.desktop.doneLead")]
      : state === "confirm"
        ? [t("auth.desktop.confirm"), t("auth.desktop.confirmLead")]
        : state === "expired"
          ? [
              t("auth.desktop.expired"),
              name ? t("auth.desktop.expiredLead", { provider: name }) : t("auth.desktop.refusedLead"),
            ]
          : why
            ? cancelledReturn(error)
              ? [why, t("auth.desktop.refusedLead")]
              : [t("auth.desktop.refused"), why]
            : [t("auth.desktop.opening", { provider: name }), ""];

  return (
    <AuthShell>
      <div className="auth__form">
        <AuthSays
          id={state}
          title={title}
          lead={lead}
          state={state === "opening" || working ? "writing" : undefined}
          expression={state === "done" ? "happy" : undefined}
        />
        {state === "confirm" && code && (
          <div className="auth__step">
            <div className="auth__code">
              <span className="auth__codeValue">{code}</span>
            </div>
            <Button variant="primary" size="lg" block loading={working} onClick={() => void confirm()}>
              {t("auth.desktop.confirmYes")}
            </Button>
            <Button variant="link" className="auth__quiet" onClick={() => setState("expired")} disabled={working}>
              {t("auth.desktop.confirmNo")}
            </Button>
          </div>
        )}
        {/* Expired or refused: back to the app to try again, or into this browser's own where the app takes no link. */}
        {(state === "expired" || state === "refused") && (
          <div className="auth__step">{back ? <OpenAppButton link={APP_FRONT_LINK} /> : <OpenAgentesButton />}</div>
        )}
      </div>
    </AuthShell>
  );
}
