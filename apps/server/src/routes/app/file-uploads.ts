import {
  type ArtifactDeps,
  cancelFileUpload,
  filePartSlot,
  finishFileUpload,
  getFileUpload,
  PART_LINKS_MAX,
  putFilePart,
  signFileParts,
  startFileUpload,
  withPersonFacts,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";

import { readBytes } from "../../http/read-bytes";
import { ArtifactDetail } from "./artifacts";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

const tags = ["artifacts"];
const UploadParams = OrgParams.extend({ uploadId: z.uuid().openapi({ param: { name: "uploadId", in: "path" } }) });

const FileUpload = z
  .object({
    id: z.uuid(),
    size: z.number().int(),
    partSize: z.number().int().openapi({ description: "Every part's bytes but the last one's, which has the rest." }),
    parts: z.number().int().openapi({ description: "How many parts the file has, numbered from 1." }),
    received: z.array(z.number().int()).openapi({ description: "The parts that arrived whole: not to be sent again." }),
    direct: z.boolean().openapi({
      description: "`…/links` signs addresses in the bucket; otherwise every part goes to `…/parts/{number}`.",
    }),
  })
  .openapi("FileUpload");

/**
 * Files over one part (8 MiB) go up in parts (ADR 0328): started here, each part sent straight to the bucket by a
 * signed link or through this server, then finished into the Drive file the one-request upload would have made.
 */
export function fileUploadRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const artifacts = (): ArtifactDeps => {
    const a = deps.extras?.artifacts;
    if (!a) throw new Error("artifacts are not configured on this server");
    return a;
  };

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/uploads",
      tags,
      security,
      summary: "Start a file's upload in parts, for the Drive, a channel, or a new version of a file",
      description:
        "Everything that could refuse the file is checked here: who, where, its size (`artifact.file_too_large`) and the workspace's room (`storage.full`), which is kept for it. An upload nobody touches for a day is dropped.",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            name: z.string().min(1).max(255),
            size: z.number().int().min(1),
            contentType: z.string().max(200).nullish(),
            title: z.string().max(200).nullish().openapi({ description: "Default: the file name." }),
            channelId: z.uuid().nullish(),
            threadId: z.uuid().nullish(),
            folderId: z.uuid().nullish(),
            artifactId: z.uuid().nullish().openapi({ description: "A new version of this file instead of a new one." }),
            note: z.string().max(500).nullish(),
          }),
        ),
      },
      responses: { 201: json(FileUpload, "Started"), ...errors },
    }),
    async (c) => {
      const userId = c.get("user").id;
      const { orgId } = c.req.valid("param");
      const person = { type: "person" as const, userId };
      return c.json(await startFileUpload(artifacts(), person, { userId }, orgId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/uploads/{uploadId}",
      tags,
      security,
      summary: "What arrived of an upload of mine, to go on after the connection was cut",
      request: { params: UploadParams },
      responses: { 200: json(FileUpload), ...errors },
    }),
    async (c) => {
      const { orgId, uploadId } = c.req.valid("param");
      return c.json(await getFileUpload(artifacts(), { userId: c.get("user").id }, orgId, uploadId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/uploads/{uploadId}/links",
      tags,
      security,
      summary: "Signed links that take parts straight to the bucket (`PUT` the part's bytes, no other header)",
      request: {
        params: UploadParams,
        body: body(z.object({ parts: z.array(z.number().int().min(1)).min(1).max(PART_LINKS_MAX) })),
      },
      responses: {
        200: json(
          z.object({
            links: z
              .array(z.object({ number: z.number().int(), url: z.string() }))
              .nullable()
              .openapi({ description: "Null: this storage signs none, so the parts go to `…/parts/{number}`." }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, uploadId } = c.req.valid("param");
      const owner = { userId: c.get("user").id };
      const links = await signFileParts(artifacts(), owner, orgId, uploadId, c.req.valid("json").parts);
      return c.json({ links }, 200, { "cache-control": "private, no-store" });
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/uploads/{uploadId}/parts/{number}",
      tags,
      security,
      summary: "One part through this server, as `application/octet-stream`; sent again, it replaces itself",
      request: {
        params: UploadParams.extend({
          number: z.coerce
            .number()
            .int()
            .min(1)
            .openapi({ param: { name: "number", in: "path" } }),
        }),
      },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, uploadId, number } = c.req.valid("param");
      const slot = await filePartSlot(artifacts(), { userId: c.get("user").id }, orgId, uploadId, number);
      await putFilePart(artifacts(), slot, await readBytes(c.req.raw, slot.bytes));
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/uploads/{uploadId}/finish",
      tags,
      security,
      summary: "Put the parts together and make the file; asked again, answers the same file",
      description:
        "409 `upload.incomplete`: parts are missing (`GET` the upload says which came). 409 `upload.finishing`: another request is doing it, ask again in a moment.",
      request: { params: UploadParams },
      responses: { 200: json(ArtifactDetail), ...errors },
    }),
    async (c) => {
      const { orgId, uploadId } = c.req.valid("param");
      const userId = c.get("user").id;
      const person = { type: "person" as const, userId };
      const file = await finishFileUpload(artifacts(), person, { userId }, orgId, uploadId);
      const [out] = await withPersonFacts(deps.db, userId, orgId, [file]);
      if (!out) throw new Error("withPersonFacts returned nothing for one file");
      return c.json(out, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/uploads/{uploadId}",
      tags,
      security,
      summary: "Give an upload of mine up: its parts and its room go back",
      request: { params: UploadParams },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, uploadId } = c.req.valid("param");
      await cancelFileUpload(artifacts(), { userId: c.get("user").id }, orgId, uploadId);
      return c.body(null, 204);
    },
  );

  return app;
}
