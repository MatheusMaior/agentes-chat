import {
  checkServer,
  normalizeServer,
  refusedHttpHost,
  type ServerCheck,
  serverHost,
} from "@agenteschat/client/lib/server";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Quiet } from "@/features/auth/sign-in-parts";
import { connectToServer, problemText } from "@/features/server";
import { connectHandoff } from "@/lib/connect-handoff";
import { PERF_BENCH } from "@/lib/perf-bench";
import { ALLOW_HTTP, serverUrl, signedInServers } from "@/lib/server";
import { connectPlan } from "@/lib/server-choice";
import { useSession } from "@/providers/session";
import { AuthScaffold, CENTER } from "@/ui/auth/AuthScaffold";
import { Button } from "@/ui/Button";
import { haptics } from "@/ui/haptics";
import { landOn } from "@/ui/navigation";
import { Text } from "@/ui/Text";

/** How long the token's session gets to arrive before the screen says so (never a screen that waits forever). */
const SIGN_IN_WAIT_MS = 15_000;
const switching = connectHandoff(SIGN_IN_WAIT_MS);

/**
 * A connect link, `agenteschat://connect?server=…[&token=…]` (the web app's QR code, the self-host setup):
 * the server is checked and shown under the question, on that server's own sky (dusk on a team's own: you see where
 * you are going), and nothing changes until the person confirms, so a QR code never points the app somewhere else on
 * its own. With a token, the app lands signed in. Opened over the app or the sign-in, the system's back returns there;
 * "Not now" (or Close, on a link that isn't one) leaves for the app's start either way.
 */
export default function Connect() {
  const { t } = useTranslation();
  const session = useSession();
  const params = useLocalSearchParams<{ server?: string; token?: string }>();
  const linked = typeof params.server === "string" ? params.server : "";
  const server = normalizeServer(linked, { allowHttp: ALLOW_HTTP });
  const token = typeof params.token === "string" && params.token ? params.token : undefined;
  const [attempt, setAttempt] = useState(0);
  const [check, setCheck] = useState<ServerCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [slow, setSlow] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again (Tentar de novo)
  useEffect(() => {
    if (!server) return;
    let alive = true;
    setCheck(null);
    void checkServer(server).then((c) => {
      if (alive) setCheck(c);
    });
    return () => {
      alive = false;
    };
  }, [server, attempt]);

  // The token's session arrives a moment after the answer: into the app once it has.
  useEffect(() => {
    if (signingIn && session.signedIn) landOn("/");
  }, [signingIn, session.signedIn]);
  useEffect(() => {
    if (!signingIn || session.signedIn) return;
    const timer = setTimeout(() => {
      haptics.warning();
      setSlow(true);
    }, SIGN_IN_WAIT_MS);
    return () => clearTimeout(timer);
  }, [signingIn, session.signedIn]);

  const confirmed = useRef(false);
  const signIn = useCallback(async (server: string, token: string, pending?: Promise<boolean> | null) => {
    if (confirmed.current) return;
    confirmed.current = true;
    setBusy(true);
    const connect = () => connectToServer({ server, token });
    const result = pending ?? (serverUrl() === server ? connect() : switching.start(server, token, connect));
    if (await result.catch(() => false)) return setSigningIn(true);
    haptics.warning();
    setBusy(false);
    setRefused(true);
  }, []);

  // A server switch recreates this screen. Only resume a request that was already confirmed,
  // for this exact link on the new server. Measuring builds can also start one without a tap.
  useEffect(() => {
    if (!token || !check?.ok || confirmed.current) return;
    const pending = check.server === serverUrl() ? switching.take(check.server, token) : null;
    if (pending || PERF_BENCH) void signIn(check.server, token, pending);
  }, [check, token, signIn]);

  const leave = () => landOn(session.signedIn ? "/" : "/sign-in");

  if (!server) {
    // A server set up without HTTPS: say so, not just that the link is wrong.
    const httpHost = refusedHttpHost(linked, { allowHttp: ALLOW_HTTP });
    return (
      <AuthScaffold
        title={t("mobile.auth.connect.notALink")}
        subtitle={httpHost ? t("mobile.auth.server.needsHttps", { host: httpHost }) : undefined}
      >
        <Button variant="primary" wide label={t("mobile.common.close")} onPress={leave} />
      </AuthScaffold>
    );
  }

  const target = check?.server ?? server;
  const host = serverHost(target);
  // Every other server stays signed in (ADR 0154); a token replaces only whoever is in on this one.
  const plan = connectPlan(serverUrl(), { server: target, token }, signedInServers().includes(target));

  const confirm = async () => {
    if (!check?.ok) return;
    if (token) return signIn(check.server, token);
    setBusy(true);
    await connectToServer({ server: check.server });
    // Signed in there already: its workspaces; otherwise its sign-in.
    landOn(signedInServers().includes(check.server) ? "/" : "/sign-in");
  };

  const problem = check && !check.ok ? t(problemText(check.problem, target), { host }) : null;
  // The token was refused, or its session never arrived: on to signing in with the email.
  const stuck = refused || slow;
  return (
    <AuthScaffold
      // The question is the title; the address in ink under it, one line (a long host is cut in the middle).
      title={t(token ? "mobile.auth.connect.titleSignIn" : "mobile.auth.connect.title")}
      subtitle={host}
      subtitleStrong
      skyHost={host}
      agentMode={!check || busy || signingIn ? "run" : "idle"}
    >
      {plan.signOut && !stuck ? (
        <Text tone="muted" variant="footnote" style={CENTER}>
          {t("mobile.auth.connect.leave")}
        </Text>
      ) : null}
      {stuck || problem ? (
        <Text tone="danger" variant="small" style={CENTER}>
          {refused ? t("mobile.auth.connect.tokenFailed") : slow ? t("mobile.auth.connect.signInSlow") : problem}
        </Text>
      ) : null}
      {stuck ? (
        <Button variant="primary" wide label={t("mobile.common.continue")} onPress={() => landOn("/sign-in")} />
      ) : problem ? (
        <Button variant="primary" wide label={t("mobile.common.retry")} onPress={() => setAttempt((a) => a + 1)} />
      ) : (
        <Button
          variant="primary"
          wide
          label={check ? t("mobile.auth.connect.confirm") : t("mobile.auth.connect.checking")}
          loading={!check || busy}
          onPress={() => void confirm()}
        />
      )}
      {/* "Agora não" as a quiet line under the one button, never a second button of the same weight. */}
      {stuck ? null : <Quiet label={t("mobile.auth.connect.notNow")} onPress={leave} />}
    </AuthScaffold>
  );
}
