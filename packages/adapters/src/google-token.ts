import { base64url } from "./push-util";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
/** An access token is refreshed this long before it expires. */
const REFRESH_BEFORE_MS = 5 * 60_000;

/** The fields of a Google service account's JSON key used here. */
export interface GoogleServiceAccount {
  clientEmail: string;
  /** PKCS #8, as PEM. */
  privateKey: string;
  /** Default: Google's token endpoint. */
  tokenUri?: string;
}

export class GoogleAuthError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    /** Google's; 0: it gave none. */
    readonly status = 0,
  ) {
    super(message);
    this.name = "GoogleAuthError";
  }
}

/** The DER bytes of a PEM private key (`-----BEGIN PRIVATE KEY-----`, PKCS #8). */
export function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const b64 = pem
    .replace(/\\n/g, "\n")
    .replace(/-----(BEGIN|END)[^-]*-----/g, "")
    .replace(/\s+/g, "");
  const der = Buffer.from(b64, "base64");
  if (der.length === 0) throw new Error("not a PEM key");
  const out = new Uint8Array(new ArrayBuffer(der.length));
  out.set(der);
  return out;
}

/**
 * A service account's access tokens: it signs a JWT (RS256, RFC 7523) that Google's token endpoint trades for one (an
 * hour), shared by every caller until five minutes before it expires. `subject`: the person's account it acts as
 * (domain-wide delegation). `named`: what errors call the account.
 */
export function createGoogleTokens(options: {
  account: GoogleServiceAccount;
  scope: string;
  subject?: string;
  named: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}) {
  const { account, scope, subject, named } = options;
  const http = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const tokenUri = account.tokenUri ?? GOOGLE_TOKEN_URL;
  let signingKey: Promise<CryptoKey> | null = null;
  let cached: { token: string; expiresAt: number } | null = null;
  let pending: Promise<string> | null = null;

  function key(): Promise<CryptoKey> {
    if (!signingKey) {
      const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
      const imported = crypto.subtle.importKey("pkcs8", pemToDer(account.privateKey), algorithm, false, ["sign"]);
      imported.catch(() => {
        if (signingKey === imported) signingKey = null;
      });
      signingKey = imported;
    }
    return signingKey;
  }

  async function assertion(): Promise<string> {
    const iat = Math.floor(now() / 1000);
    const claims = { iss: account.clientEmail, sub: subject, scope, aud: tokenUri, iat, exp: iat + 3600 };
    const input = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(JSON.stringify(claims))}`;
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await key(), new TextEncoder().encode(input));
    return `${input}.${base64url(new Uint8Array(signature))}`;
  }

  async function fetchToken(): Promise<string> {
    let signed: string;
    try {
      signed = await assertion();
    } catch (error) {
      throw new GoogleAuthError(`the ${named}'s key can't sign: ${String(error)}`, false);
    }
    let res: Response;
    try {
      res = await http(tokenUri, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: signed,
        }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      });
    } catch (error) {
      throw new GoogleAuthError(`could not reach Google's token endpoint: ${String(error)}`, true);
    }
    const payload = (await res.json().catch(() => ({}))) as {
      access_token?: unknown;
      expires_in?: unknown;
      error?: unknown;
    };
    if (!res.ok || typeof payload.access_token !== "string") {
      const why = typeof payload.error === "string" ? `: ${payload.error}` : "";
      throw new GoogleAuthError(
        `Google refused the ${named} (${res.status})${why}`,
        res.status === 429 || res.status >= 500,
        res.status,
      );
    }
    const seconds = typeof payload.expires_in === "number" ? payload.expires_in : 3600;
    cached = { token: payload.access_token, expiresAt: now() + seconds * 1000 };
    return payload.access_token;
  }

  return {
    /** A valid access token, fetched once for everyone waiting on it. Throws `GoogleAuthError`. */
    token(): Promise<string> {
      if (cached && cached.expiresAt - REFRESH_BEFORE_MS > now()) return Promise.resolve(cached.token);
      pending ??= fetchToken().finally(() => {
        pending = null;
      });
      return pending;
    },
    /** Google refused this one (a 401): the next `token()` asks for another. */
    forget(token: string) {
      if (cached?.token === token) cached = null;
    },
  };
}
