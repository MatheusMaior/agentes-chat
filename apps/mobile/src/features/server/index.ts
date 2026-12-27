import { isLocalNetwork, isTailnet, refusedHttpHost, type ServerProblem } from "@agenteschat/client/lib/server";
import { signOutOf } from "@/features/account";
import { signInOneTime } from "@/lib/auth";
import {
  ALLOW_HTTP,
  newAccountPlace,
  orgValueName,
  placeKey,
  serverUrl,
  setServer,
  signedInServers,
} from "@/lib/server";
import { connectPlan, serverOf } from "@/lib/server-choice";
import { writeValue } from "@/lib/storage";
import { closeToHome } from "@/ui/navigation";

/** Why a server can't be used, in the person's words (each takes `{ host }`). */
export const PROBLEM_TEXT: Record<ServerProblem, string> = {
  unreachable: "mobile.auth.server.unreachable",
  certificate: "mobile.auth.server.certificate",
  "not-agentes": "mobile.auth.server.notAgentes",
  "server-too-old": "mobile.auth.server.serverTooOld",
  "app-too-old": "mobile.auth.server.appTooOld",
};

/**
 * The text for a server that can't be used: Tailscale's own advice only on a tailnet (`isTailnet`, the
 * web's test for its Tailscale step), the plain one anywhere else. `server` is the full address.
 */
export const problemText = (problem: ServerProblem, server: string, typed = false): string => {
  if (problem !== "unreachable") return PROBLEM_TEXT[problem];
  if (isTailnet(server)) return "mobile.auth.server.unreachableTailscale";
  // A typed address on the local network that no https answers: most often a server set up without HTTPS, which a
  // store build never reaches (`ALLOW_HTTP`). Only for an address being typed: a saved one answered over https once.
  if (typed && !ALLOW_HTTP && isLocalNetwork(server)) return "mobile.auth.server.localNoHttps";
  return PROBLEM_TEXT.unreachable;
};

/**
 * Why a typed address can't be tried, as a text and its `{ host }`: plain http gets its own line (this build reaches
 * servers over https only), anything else "check the address".
 */
export function addressProblem(address: string): { text: string; host: string } {
  const host = refusedHttpHost(address, { allowHttp: ALLOW_HTTP });
  return host ? { text: "mobile.auth.server.needsHttps", host } : { text: "mobile.auth.server.invalid", host: "" };
}

/**
 * Moves the app to `target.server` (ADR 0154: every other server stays signed in, each with its own session), and
 * signs in there with the one-time token from the web app's QR code, when there is one: a token on a server someone
 * is signed in to replaces them there (`connectPlan`). False when the token was refused (expired or already used).
 */
export async function connectToServer(target: { server: string; token?: string }) {
  // On that server already, as any of its accounts (ADR 0183): the link is for the account the app is on.
  const place = serverOf(placeKey()) === target.server ? placeKey() : target.server;
  const plan = connectPlan(serverUrl(), target, signedInServers().includes(place));
  if (plan.signOut) await signOutOf(place);
  if (plan.move) await setServer(place);
  return plan.token ? signInOneTime(plan.token, place) : true;
}

/**
 * Opens a workspace, in this place or another one signed in to (another server, ADR 0154, or another account on one,
 * ADR 0183): remembered as that place's workspace, the screens of this one closed, then the app moves there. Nothing
 * signs out.
 */
export async function openWorkspace(server: string, orgId: string | null) {
  if (orgId) await writeValue(orgValueName(server), orgId);
  if (server === placeKey()) return;
  const closing = closeToHome();
  // The app's tree remounts for the new server: doing it while a sheet or a pushed screen is still closing leaves the
  // native stack half drawn (a bare header over an empty screen), so the close finishes first.
  if (closing) await new Promise((done) => setTimeout(done, 450));
  await setServer(server);
}

/**
 * One more account on `server`, beside whoever is signed in there (ADR 0183): the app moves to a place of its own
 * with nobody in it, so its sign-in shows, with the way back to the account before. Nothing signs out.
 */
export const addAccount = (server: string) => openWorkspace(newAccountPlace(server), null);
