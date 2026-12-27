import { type ApiClient, createRequester } from "@agenteschat/client";
import { authedFetch } from "@/lib/auth";
import { placeKey } from "@/lib/server";
import { serverOf } from "@/lib/server-choice";
import { phoneCallsShape } from "./logic";
import { type CallsApi, callsOver } from "./routes";

export type { CallsApi } from "./routes";

/**
 * The phone's calls, its own requests: the shared client's `calls` names them otherwise (`inviteAgent`,
 * `voicePreviewUrl`) and has no `setAgentVoice`, so taking it made Invite and the voice samples throw. A picture
 * world's fake client with the phone's own names still stands in. `api` is the client of the place the app is on: a new
 * one (another server, another account) makes new requests, and these stay that place's wherever the app goes next.
 */
export function callsApiOf(api: ApiClient): CallsApi {
  const shared: unknown = (api as { calls?: unknown }).calls;
  return phoneCallsShape(shared) ? (shared as CallsApi) : callsAt(placeKey());
}

/** The calls of one place (a server, or one of its accounts), with its own sign-in, wherever the app itself is. */
export function callsAt(place: string): CallsApi {
  const base = serverOf(place);
  return callsOver(createRequester({ baseUrl: base, fetch: (url, init) => authedFetch(url, init, place) }), base);
}
