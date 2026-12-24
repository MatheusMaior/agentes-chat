import { useMe } from "@agenteschat/client";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useAuth } from "@/auth/context";
import { useLocalServerHere } from "@/components/ThisMac";
import { signInAgainOnThisMac } from "@/lib/this-mac-proof";

/**
 * "Sign in again": a fresh sign-in is what adding a password takes. Out of this session, then to the sign-in page
 * with the address filled in, which comes back to this page as it is now (a dialog kept in the address opens again).
 * The desktop app's owner on its own server (`confirmsOnThisMac`) is signed in again by the app itself, with no sign-in
 * page: that page would only offer the app's own Continue on this Mac.
 */
export function useSignInAgain(email: string) {
  const auth = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const localHere = useLocalServerHere();
  const ownerHere = useMe().data?.user.confirmsOnThisMac === true;
  const onThisMac = localHere && ownerHere;
  return async () => {
    const { pathname, searchStr } = router.state.location;
    const back = `${pathname}${searchStr}`;
    if (onThisMac) {
      try {
        return await signInAgainOnThisMac(back);
      } catch {
        // The app refused (too soon after another): the sign-in page, which has the same way in.
      }
    }
    await auth.signOut();
    qc.clear();
    // `add`: the sign-in shows even when another of the browser's accounts is the one in now (ADR 0183).
    await navigate({ to: "/login", search: { redirect: back, email, add: true } });
  };
}
