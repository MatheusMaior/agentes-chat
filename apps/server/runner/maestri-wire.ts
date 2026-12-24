import { createHash, type X509Certificate } from "node:crypto";
import { isIPv4 } from "node:net";
import { connect } from "node:tls";
import { isObject } from "@agenteschat/adapters/machine-protocol";

/** Wire runs on the computer itself or at a specific, manually verified Tailscale address. */
export type WireHost = { host: string; port: number; pin?: string };
// Each runner action gets a fresh host. Keep its certificate out of serialized pairing data.
const certificates = new WeakMap<WireHost, X509Certificate>();
export function wireHost(value: unknown): WireHost | undefined {
  if (!isObject(value)) return;
  const { host = "127.0.0.1", port, securityKey } = value;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return;
  if (typeof host !== "string" || !isIPv4(host)) return;
  let pin: string | undefined;
  if (securityKey !== undefined) {
    if (typeof securityKey !== "string" || !/^(?:[\da-f]{64}|(?:[\da-f]{2}:){31}[\da-f]{2})$/i.test(securityKey))
      return;
    pin = securityKey.replaceAll(":", "").toLowerCase();
  }
  if (host !== "127.0.0.1") {
    const [a, b] = host.split(".").map(Number);
    if (!pin || a !== 100 || b === undefined || b < 64 || b > 127 || host === "100.100.100.200") return;
  }
  return { host, port, pin };
}

export class WireFailure extends Error {
  constructor(readonly status: number) {
    super("Maestri Wire request failed");
  }
}

const maxResponse = 8 * 1024 * 1024;

/** Each Wire request has a fresh connection and a single JSON response (HTTP/1.1, Connection: close). */
function response(data: Buffer): unknown {
  const end = data.indexOf("\r\n\r\n");
  if (end < 0 || end > 16384) throw new WireFailure(502);
  const headers = data.toString("latin1", 0, end);
  const status = Number(/^HTTP\/1\.1 (\d{3})\b/.exec(headers)?.[1]);
  if (!(status >= 200 && status < 300)) throw new WireFailure(status || 502);
  let body = data.subarray(end + 4);
  const length = /\r\ncontent-length:\s*(\d+)/i.exec(headers)?.[1];
  if (length && Number(length) !== body.length) throw new WireFailure(502);
  if (/\r\ntransfer-encoding:/i.test(headers)) {
    if (length || !/\r\ntransfer-encoding:\s*chunked(?:\r\n|$)/i.test(headers)) throw new WireFailure(502);
    const chunks: Buffer[] = [];
    let at = 0;
    for (;;) {
      const line = body.indexOf("\r\n", at);
      if (line < at || line - at > 8 || chunks.length > 8192) throw new WireFailure(502);
      const size = body.toString("ascii", at, line);
      if (!/^[0-9a-f]+$/i.test(size)) throw new WireFailure(502);
      const n = Number.parseInt(size, 16);
      at = line + 2;
      if (body[at + n] !== 13 || body[at + n + 1] !== 10) throw new WireFailure(502);
      if (!n) break;
      chunks.push(body.subarray(at, at + n));
      at += n + 2;
    }
    body = Buffer.concat(chunks);
  }
  return body.length ? JSON.parse(body.toString("utf8")) : null;
}

/** Read the self-signed leaf during the handshake, before the runtime rejects the unknown CA.
 * This probe never writes application data or accepts an HTTP response. */
async function wireCertificate(peer: WireHost, signal: AbortSignal) {
  const known = certificates.get(peer);
  if (known) return known;
  const result = Promise.withResolvers<X509Certificate>();
  let close: (() => void) | undefined;
  const unavailable = () => result.reject(new WireFailure(503));
  function capture(socket: { getPeerX509Certificate(): X509Certificate | undefined }) {
    try {
      const cert = socket.getPeerX509Certificate();
      if (cert) return result.resolve(cert);
    } catch {
      // The peer disconnected before sending a leaf.
    }
    result.reject(new WireFailure(495));
  }
  signal.throwIfAborted();
  signal.addEventListener("abort", unavailable, { once: true });
  try {
    if (typeof Bun === "undefined") {
      const probe = connect({ host: peer.host, port: peer.port, minVersion: "TLSv1.2", rejectUnauthorized: true });
      close = () => probe.destroy();
      // Node discards the leaf before 'error' and never emits 'secureConnect' for an unknown CA.
      probe.prependOnceListener("secure", () => capture(probe));
      probe.once("error", unavailable);
      probe.once("close", unavailable);
    } else {
      Bun.connect({
        hostname: peer.host,
        port: peer.port,
        tls: { rejectUnauthorized: true },
        socket: {
          open(socket) {
            if (signal.aborted) socket.terminate();
            else close = () => socket.terminate();
          },
          handshake: capture,
          data() {},
          close: unavailable,
          error: unavailable,
          connectError: unavailable,
        },
      }).catch(unavailable);
    }
    const cert = await result.promise;
    const now = Date.now();
    if (
      !cert ||
      cert.subject !== cert.issuer ||
      !cert.verify(cert.publicKey) ||
      !(Date.parse(cert.validFrom) <= now && now < Date.parse(cert.validTo))
    )
      throw new WireFailure(495);
    const key = cert.publicKey.export({ type: "spki", format: "der" });
    const pin = createHash("sha256").update(key).digest("hex");
    if (peer.pin && pin !== peer.pin) throw new WireFailure(495);
    peer.pin = pin;
    certificates.set(peer, cert);
    return cert;
  } finally {
    signal.removeEventListener("abort", unavailable);
    close?.();
  }
}

/** Only the first anonymous loopback lookup may learn a key. Cache the verified leaf for this
 * runner action only. No proxy, redirect, DNS, connection reuse or automatic write retry. */
export async function wireRequest(
  peer: WireHost,
  signal: AbortSignal,
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: Record<string, unknown>,
  token?: string,
): Promise<unknown> {
  if (!peer.pin && (peer.host !== "127.0.0.1" || method !== "GET" || path !== "/api/info" || token || body))
    throw new WireFailure(495);
  // Wire paths use literal segments and UUIDs. Reject dots and percent escapes before any URL normalization.
  const validPath =
    path === "/pair" ? method === "POST" && !token : /^\/api(?:\/[\w-]+)+(?:\?floor=[\w-]+)?$/.test(path);
  if (!validPath) throw new WireFailure(400);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  const cert = await wireCertificate(peer, deadline);
  return new Promise((resolve, reject) => {
    deadline.throwIfAborted();
    const { host, port } = peer;
    const sock = connect({
      host,
      port,
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
      ca: cert.toString(),
      // Wire identifies the host by its pinned key. Its certificate need not name the Tailscale IP.
      checkServerIdentity: (_, presented) => (cert.raw.equals(presented.raw) ? undefined : new WireFailure(495)),
    });
    const chunks: Buffer[] = [];
    let size = 0;
    function abort() {
      sock.destroy();
      reject(new WireFailure(503));
    }
    deadline.addEventListener("abort", abort, { once: true });
    sock.once("close", () => {
      deadline.removeEventListener("abort", abort);
      reject(new WireFailure(503)); // A close without a complete reply.
    });
    sock.once("error", (error: NodeJS.ErrnoException) => {
      const untrusted = error instanceof WireFailure || /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(error.code ?? "");
      reject(new WireFailure(untrusted ? 495 : 503));
      sock.destroy();
    });
    sock.once("secureConnect", () => {
      try {
        if (!sock.authorized || !cert.raw.equals(sock.getPeerCertificate().raw)) throw new WireFailure(495);
        const data = body ? JSON.stringify(body) : "";
        const headers = [
          `${method} ${path} HTTP/1.1`,
          `Host: ${host}:${port}`,
          "Connection: close",
          "Accept: application/json",
          ...(token ? [`Authorization: Bearer ${token}`] : []),
          ...(method !== "GET" ? ["Content-Type: application/json", `Content-Length: ${Buffer.byteLength(data)}`] : []),
        ];
        sock.write([...headers, "", data].join("\r\n"));
      } catch {
        reject(new WireFailure(495));
        sock.destroy();
      }
    });
    sock.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxResponse) return abort();
      chunks.push(chunk);
    });
    sock.once("end", () => {
      try {
        resolve(response(Buffer.concat(chunks)));
      } catch (error) {
        reject(error instanceof WireFailure ? error : new WireFailure(502));
      } finally {
        sock.destroy();
      }
    });
  });
}
