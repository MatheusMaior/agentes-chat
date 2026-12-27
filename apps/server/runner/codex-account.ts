import { homedir } from "node:os";
import { CURSOR_MODEL_LIMITS, type CursorModelInfo } from "@agenteschat/adapters/machine-protocol";
import { CodexAppClient, codexAtLeast } from "./brain-codex-app";
import { CODEX_NO_PLUGINS } from "./codex-plugins";
import { type CodexSignIn, codexAccountOf } from "./codex-sign-in";
import { codexLaunch } from "./codex-windows";
import { envValue } from "./executors";
import type { Spawn } from "./scope-gate";

/** How long the app-server may take to start and answer `account/read`. */
export const CODEX_ACCOUNT_READ_MS = 15_000;

/**
 * How a Codex is signed in, asked of its own app-server (`initialize`, then `account/read` without refreshing its
 * token): a ChatGPT sign-in with its plan, an API key, or a model provider of its own configuration that needs no
 * OpenAI sign-in, which `codex login status` can't tell from being signed out. Null when it couldn't say (a Codex
 * older than `CODEX_APP_MIN_VERSION`, no app-server, a timeout): the caller reads `codex login status` instead.
 * `env`: whose Codex home (`CODEX_HOME`) it reads; the computer's own by default. In the same session, `models`: what
 * its `model/list` lists (`CLI_MODEL_LISTS_PROTOCOL`), none where it couldn't say.
 */
export async function readCodexAccount(opts: {
  bin: string;
  version: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  spawn?: Spawn;
}): Promise<(CodexSignIn & { models?: CursorModelInfo[] }) | null> {
  if (!codexAtLeast(opts.version)) return null;
  const env = { ...process.env, ...opts.env };
  const platform = opts.platform ?? process.platform;
  const launch = codexLaunch(["app-server", ...CODEX_NO_PLUGINS], {
    bin: opts.bin,
    platform,
    pathList: envValue(env, "PATH", platform) ?? "",
  });
  if ("error" in launch) return null;
  let client: CodexAppClient;
  try {
    client = new CodexAppClient(launch.file, launch.args, {
      cwd: homedir(),
      env: launch.env ? { ...env, ...launch.env } : env,
      ...(opts.spawn ? { spawn: opts.spawn } : {}),
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
  } catch {
    return null;
  }
  const ms = opts.timeoutMs ?? CODEX_ACCOUNT_READ_MS;
  try {
    await client.request(
      "initialize",
      {
        clientInfo: { name: "agentes_runner", title: "agentes.chat runner", version: "1" },
        capabilities: { experimentalApi: false, requestAttestation: false },
      },
      ms,
    );
    client.notify("initialized");
    const signIn = codexAccountOf(await client.request("account/read", { refreshToken: false }, ms));
    const models = parseCodexModels(await client.request("model/list", {}, ms).catch(() => null));
    return signIn && models.length ? { ...signIn, models } : signIn;
  } catch {
    return null;
  } finally {
    client.close();
  }
}

/**
 * Codex's `model/list` answer (`data[]`: `model`, `displayName`, `hidden`, `supportedReasoningEfforts` as
 * `{ reasoningEffort }`): the models it offers with the levels each takes, hidden ones left out.
 */
export function parseCodexModels(result: unknown): CursorModelInfo[] {
  const data = (result as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  const out: CursorModelInfo[] = [];
  for (const m of data as {
    model?: unknown;
    id?: unknown;
    displayName?: unknown;
    hidden?: unknown;
    supportedReasoningEfforts?: unknown;
  }[]) {
    const id = m?.model ?? m?.id;
    if (typeof id !== "string" || m.hidden === true) continue;
    const efforts = Array.isArray(m.supportedReasoningEfforts)
      ? m.supportedReasoningEfforts.flatMap((e: unknown) => {
          const level = typeof e === "string" ? e : (e as { reasoningEffort?: unknown } | null)?.reasoningEffort;
          return typeof level === "string" ? [level] : [];
        })
      : [];
    out.push({
      id,
      ...(typeof m.displayName === "string" ? { label: m.displayName } : {}),
      ...(efforts.length ? { efforts } : {}),
    });
    if (out.length >= CURSOR_MODEL_LIMITS.models) break;
  }
  return out;
}
