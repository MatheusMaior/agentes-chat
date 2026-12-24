import { assetFile, type LiveFileAccess, NotFoundError, sha256, sortedFileFonts } from "@agenteschat/engine";
import { toBase64 } from "@agenteschat/live/base64";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { apiError } from "../http/errors";
import type { AppDeps } from "./app/context";
import { assetResponse, fontView } from "./app/live";

const FILES = { limit: 120, windowMs: 60_000 };

export const bearer = (c: Context) => /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "";

/**
 * What a hidden view's limits count by: its whole secret. The id the secret starts with is no secret, and whoever knows
 * it could use up the view's own limit.
 */
export const secretKey = (token: string) => sha256(token);

/**
 * The live file a hidden view shows, read-only, under the view's own prefix and secret (`/api/recorder/v1/files`,
 * `/api/meeting/v1/files`): what the app's own file routes answer, for that file alone. Its socket is `/api/live`, with
 * the same secret. `shown` refuses the secret, or answers no file for any but the one on show.
 */
export function registerViewFiles(
  api: OpenAPIHono,
  deps: AppDeps,
  view: "recorder" | "meeting",
  shown: (token: string, fileId: string) => Promise<{ orgId: string; file: LiveFileAccess | null }>,
) {
  const prefix = `/${view}/v1/files` as const;
  const cookie = `agentes_${view}`;
  const shownFile = async (token: string, fileId: string) => {
    const { orgId, file } = await shown(token, fileId);
    if (!file) throw new NotFoundError("Artifact not found", "artifact.not_found");
    return { orgId, file };
  };
  const files = () => {
    const { live, liveDeps } = deps.extras ?? {};
    if (!live || !liveDeps) throw new Error("live files are not configured on this server");
    return { live, liveDeps };
  };
  api.use(`${prefix}/*`, async (c, next) => {
    c.header("Cache-Control", "no-store");
    const token = bearer(c);
    if (token && !(await deps.adapters.rateLimiter.consume(`${view}-file:${secretKey(token)}`, FILES)).allowed) {
      return apiError(c, 429, "rate_limited", "Slow down");
    }
    return next();
  });

  api.get(`${prefix}/:fileId`, async (c) => {
    const token = bearer(c);
    const { artifact, kind } = (await shownFile(token, c.req.param("fileId"))).file;
    // Pictures and fonts are loaded by the page's tags, which send no header of their own.
    setCookie(c, cookie, token, {
      path: `/api${prefix}`,
      httpOnly: true,
      sameSite: "Strict",
      secure: deps.config.PUBLIC_URL.startsWith("https:"),
    });
    // The app's own shape of a file, with nothing of where it lives or who it is shared with.
    return c.json(
      {
        id: artifact.id,
        kind,
        title: artifact.title,
        version: artifact.currentVersion,
        channelId: null,
        threadId: null,
        createdBy: { type: artifact.createdByType, id: artifact.createdById },
        updatedBy: { type: artifact.updatedByType, id: artifact.updatedById },
        createdAt: artifact.createdAt.toISOString(),
        updatedAt: artifact.updatedAt.toISOString(),
        audience: { kind: "workspace" },
        untrusted: artifact.untrusted,
        canEdit: false,
        myAccess: "view",
      },
      200,
    );
  });

  api.get(`${prefix}/:fileId/live`, async (c) => {
    const { orgId, file } = await shownFile(bearer(c), c.req.param("fileId"));
    const { state, seq } = await files().live.state(orgId, file.artifact.id);
    return c.json({ state: toBase64(state), seq, mode: file.mode, kind: file.kind }, 200);
  });

  api.get(`${prefix}/:fileId/fonts`, async (c) => {
    const { orgId, file } = await shownFile(bearer(c), c.req.param("fileId"));
    const fonts = await sortedFileFonts(files().liveDeps, orgId, file.artifact.id);
    return c.json({ fonts: fonts.map((f) => ({ id: f.id, ...fontView(f) })) }, 200);
  });

  api.get(`${prefix}/:fileId/assets/:assetId`, async (c) => {
    const { orgId, file } = await shownFile(getCookie(c, cookie) ?? "", c.req.param("fileId"));
    return assetResponse(c, await assetFile(files().liveDeps, orgId, file.artifact.id, c.req.param("assetId")));
  });
}
