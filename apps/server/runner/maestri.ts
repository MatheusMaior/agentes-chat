import { lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isObject, isUuid, type MachineRequest, type MaestriReply } from "@agenteschat/adapters/machine-protocol";
import { readSmallJson } from "./json-file";
import { maestriSession, supportsMaestri, type WireCall } from "./maestri-session";
import { WireFailure, wireHost, wireRequest } from "./maestri-wire";

export type MaestriHome = { home: string; machineId: string };
type Request = Extract<MachineRequest, { op: "maestri" }>;
const isToken = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const directory = ({ home, machineId }: MaestriHome) => path.join(home, `maestri-${machineId}`);

/** Leaving the workspace drops all of this pairing's access, including links the server forgot while offline. */
export function removeMaestriPairings(home: MaestriHome) {
  if (!isUuid(home.machineId)) return;
  try {
    rmSync(directory(home), { recursive: true, force: true });
  } catch {
    // A filesystem error must not prevent disconnecting the computer.
  }
}

/** One file per link, outside all agent folders. An old link can never silently switch to a newly paired host. */
export async function handleMaestri(home: MaestriHome, req: Request, signal: AbortSignal): Promise<MaestriReply> {
  const { action, pairingId, agent } = req;
  if (!isUuid(home.machineId) || !isUuid(pairingId) || !action) return { ok: false, reason: "failed" };
  if (action.kind === "pair" || action.kind === "forget") {
    if (agent) return { ok: false, reason: "failed" };
  } else if (!isUuid(agent?.id) || !["projects", "start", "send", "stop", "read"].includes(action.kind)) {
    return { ok: false, reason: "failed" };
  }

  const dir = directory(home);
  const file = path.join(dir, `${pairingId}.json`);
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
  try {
    if (action.kind === "pair") mkdirSync(dir, { recursive: true, mode: 0o700 });
    const parent = lstatSync(dir, { throwIfNoEntry: false });
    if (!parent) return action.kind === "forget" ? { ok: true } : { ok: false, reason: "revoked" };
    if (!parent.isDirectory() || (process.platform !== "win32" && parent.mode & 0o077))
      return { ok: false, reason: "untrusted" };
    if (action.kind === "forget") {
      rmSync(file, { force: true });
      return { ok: true };
    }
    if (action.kind === "pair") {
      const peer = wireHost(action);
      if (!peer) return { ok: false, reason: "untrusted" };
      if (typeof action.code !== "string" || !/^\d{6}$/.test(action.code)) return { ok: false, reason: "invalid_code" };
      if (lstatSync(file, { throwIfNoEntry: false })) return { ok: false, reason: "failed" };
      const info = await wireRequest(peer, requestSignal, "GET", "/api/info");
      if (
        !isObject(info) ||
        info.protocolVersion !== 1 ||
        !Array.isArray(info.capabilities) ||
        !info.capabilities.includes("pairingCodes")
      )
        return { ok: false, reason: "unsupported" };
      const paired = await wireRequest(peer, requestSignal, "POST", "/pair", {
        code: action.code,
        deviceName: "agentes.chat",
        deviceIdentifier: pairingId,
      });
      if (!isObject(paired) || paired.protocolVersion !== 1 || !isToken(paired.token) || !peer.pin)
        return { ok: false, reason: "unsupported" };
      if (paired.role !== "owner") return { ok: false, reason: "read_only" };
      const authenticated = await wireRequest(peer, requestSignal, "GET", "/api/info", undefined, paired.token);
      if (!supportsMaestri(authenticated)) return { ok: false, reason: "unsupported" };
      if (!isObject(authenticated) || authenticated.role !== "owner") return { ok: false, reason: "read_only" };
      requestSignal.throwIfAborted();
      writeFileSync(
        file,
        JSON.stringify({ host: peer.host, port: peer.port, securityKey: peer.pin, token: paired.token }),
        { mode: 0o600, flag: "wx" },
      );
      return { ok: true };
    }
    const record = readSmallJson(file, 1024, false, process.getuid?.());
    const peer = wireHost(record);
    if (!peer?.pin || !isObject(record) || !isToken(record.token)) return { ok: false, reason: "revoked" };
    const token = record.token;
    const call: WireCall = (method, route, body) => wireRequest(peer, requestSignal, method, route, body, token);
    const info = await call("GET", "/api/info");
    // The public /api/info also answers a missing or expired credential. Only authenticated devices have a role.
    if (!isObject(info) || !info.role) return { ok: false, reason: "revoked" };
    const result = await maestriSession(action, call, info);
    // A broken or hostile host can echo the bearer credential even on a successful call.
    if (JSON.stringify(result).includes(token)) return { ok: false, reason: "failed" };
    return result;
  } catch (error) {
    // Wire and filesystem errors may include paths, input, authentication headers or an entire terminal.
    if (error instanceof WireFailure) {
      if (error.status === 495) return { ok: false, reason: "untrusted" };
      if (error.status === 401) return { ok: false, reason: action.kind === "pair" ? "invalid_code" : "revoked" };
      if (error.status === 429 && action.kind === "pair") return { ok: false, reason: "invalid_code" };
      if (error.status === 403) return { ok: false, reason: "read_only" };
      if (error.status >= 500) return { ok: false, reason: "unavailable" };
    }
    return { ok: false, reason: "failed" };
  }
}
