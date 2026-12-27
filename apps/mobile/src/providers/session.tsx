import { keys, type Me } from "@agenteschat/client";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createApi } from "@/lib/api";
import { type authClient, refreshCookie } from "@/lib/auth";
import { drafts } from "@/lib/drafts";
import { clearPushesOf } from "@/lib/push";
import {
  accountTwin,
  forgetAccount,
  markSignedIn,
  markSignedOut,
  placeAccounts,
  rememberAccount,
  setServer,
  signedInServers,
} from "@/lib/server";
import { cacheStep } from "./session-cache";

export interface SessionState {
  /** Signed in (a session from the server or SecureStore's cache). */
  signedIn: boolean;
  /** Still checking (first launch, no cache yet). */
  pending: boolean;
  user: { id: string; name: string; email: string } | null;
  refresh: () => Promise<void>;
}

const SessionContext = createContext<SessionState | null>(null);

/**
 * The Better Auth session of the current server's client (cached in SecureStore by the Expo plugin). Until it is read,
 * the person last signed in at this place (`placeAccounts`, kept with the preferences), so a signed-in person opens the
 * app straight into it, drawn from the snapshot; a session that ended signs them out once the answer comes. When it
 * ends, or someone else signs in, cached server data is dropped.
 */
export function SessionProvider({
  auth,
  server,
  children,
}: {
  auth: ReturnType<typeof authClient>;
  /**
   * The place `auth` signs in to (a server, or one of its accounts): on the list of those signed in to once a session
   * is there (ADR 0154, ADR 0183).
   */
  server: string;
  children: ReactNode;
}) {
  const session = auth.useSession();
  const queryClient = useQueryClient();
  // Pending only until the first answer. Signed out, Better Auth marks every refetch pending again (its
  // `onRequest` sets `isPending: data === null`), and it refetches whenever the app comes back to the
  // foreground: the gate then read "still checking", opened `(app)` and remounted the sign-in screen, which lost
  // the e-mail, the step and what a password manager was about to fill in. Kept per client: another server's
  // session is read from the start. The client is a callable proxy: kept through an updater, or React would call
  // it as one.
  const [answeredBy, setAnsweredBy] = useState<typeof auth | null>(null);
  if (answeredBy !== auth && !session.isPending) setAnsweredBy(() => auth);
  const answered = answeredBy === auth || !session.isPending;
  // Who was last signed in here, while the session is still being read (no network, no Keychain: the preferences).
  const remembered = useMemo(
    () => (signedInServers().includes(server) ? (placeAccounts()[server] ?? null) : null),
    [server],
  );
  const user = session.data?.user ?? (answered ? null : remembered);
  const signedIn = Boolean(user);

  const userId = user?.id ?? null;
  const userName = user?.name ?? "";
  const userEmail = user?.email ?? "";
  useEffect(() => {
    if (!userId) return;
    // An account added on a server where this phone already has that person (ADR 0183): no second copy. This one's
    // session ends and the app goes to the place they were already in.
    const settle = () => {
      rememberAccount(server, { id: userId, name: userName, email: userEmail });
      markSignedIn(server);
    };
    const twin = accountTwin(server, userId);
    if (!twin) return settle();
    let gone = false;
    // Only while their sign-in there still answers; one that ended gives its place up to this one.
    void createApi(twin)
      .account.me()
      .then(
        (me) => me?.user.id === userId,
        () => true,
      )
      .then((alive) => {
        if (gone) return;
        if (!alive) {
          markSignedOut(twin);
          forgetAccount(twin);
          drafts.forget(twin);
          return settle();
        }
        return auth
          .signOut()
          .catch(() => {})
          .then(() => setServer(twin));
      });
    return () => {
      gone = true;
    };
  }, [auth, server, userId, userName, userEmail]);

  // Whose the cache is: undefined until the session is known. A launch that finds the person who saved the snapshot
  // keeps it as it is (its lists revalidate as `AppProviders` says); only a real change empties or reads it again.
  const owner = useRef<string | null | undefined>(undefined);
  const known = answered || userId !== null;
  useEffect(() => {
    if (!known) return;
    const before = owner.current;
    owner.current = userId;
    const cached = queryClient.getQueryData<Me | null>(keys.me);
    const step = cacheStep(before, userId, cached === undefined ? undefined : (cached?.user.id ?? null));
    // Signed out: nothing of them stays. Signed in, or someone else: with the new cookie, everything read again
    // (whatever was cached while signed out, e.g. `me` = null, is stale now).
    if (step === "clear" || step === "clear-reload") queryClient.clear();
    // Its notifications too: a session that ended by itself comes through here alone.
    if (step === "clear") void clearPushesOf(server);
    // The words left in the fields wait for whoever wrote them, after a session that ended by itself too.
    if (userId) drafts.belongTo(server, userId);
    if (step === "reload" || step === "clear-reload")
      void refreshCookie(server).then(() => queryClient.invalidateQueries());
  }, [known, userId, queryClient, server]);

  const value = useMemo<SessionState>(
    () => ({
      signedIn,
      pending: !answered && !user,
      user: user ? { id: user.id, name: user.name, email: user.email } : null,
      // The stored cookie too: asked when `me` stays empty while signed in, which a cookie out of date would explain.
      refresh: () => refreshCookie(server).then(() => session.refetch()),
    }),
    [signedIn, answered, user, session.refetch, server],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** The session gate's state (`app/_layout.tsx` sends signed-out people to `(auth)`). */
export function useSession(): SessionState {
  const s = useContext(SessionContext);
  if (!s) throw new Error("useSession must be used inside SessionProvider");
  return s;
}
