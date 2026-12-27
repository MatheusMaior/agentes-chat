import { findPublicLink, setPublicLinkEnded } from "@agenteschat/engine";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../http/errors";
import { body, iso, json } from "../routes/app/context";
import type { OperatorDeps } from "./app";
import { word } from "./lookups";

const tags = ["Operator"];
const errors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Missing or wrong token"),
  404: errorResponse("No such public link"),
};

const Link = word().openapi({
  description:
    "The link's code, any of its addresses whole, or its file's id: the link that file has now, when the one reported was replaced.",
});

const PublicLink = z
  .object({
    orgId: z.uuid(),
    linkId: z.uuid(),
    artifactId: z.uuid().openapi({ description: "The file. Never its name." }),
    createdByUserId: z.string().openapi({ description: "Who made it, or approved an agent's request for it." }),
    createdAt: z.string(),
    ended: z.boolean(),
    endedAt: z.string().nullable(),
    reason: z.string().nullable(),
  })
  .openapi("OperatorPublicLink");

const linkJson = (l: NonNullable<Awaited<ReturnType<typeof findPublicLink>>>) => ({
  ...l,
  createdAt: l.createdAt.toISOString(),
  ended: l.endedAt !== null,
  endedAt: iso(l.endedAt),
});

export function registerOperatorPublicLinks(api: OpenAPIHono, { db }: OperatorDeps) {
  api.openapi(
    createRoute({
      method: "get",
      path: "/public-links",
      tags,
      summary: "Whose public link this is",
      description:
        "From a public link of a Drive file, as a report gives it, to the ids of its workspace, file and author. An expired link answers until a cleanup a few hours later. One that was revoked or replaced is a 404.",
      request: { query: z.object({ link: Link }) },
      responses: { 200: json(PublicLink), ...errors },
    }),
    async (c) => {
      const row = await findPublicLink(db, c.req.valid("query").link);
      return row ? c.json(linkJson(row), 200) : apiError(c, 404, "not_found", "No such public link");
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/public-links",
      tags,
      summary: "End one public link, or undo that",
      description:
        "Ended, all its addresses answer as a link that doesn't exist, from the next request on, and its file can't get another one, by a person or an agent. Whoever may share the file reads the reason as it is written, on agentes.chat Cloud followed by how to contest it, so name the Terms section it rests on. The change goes into the workspace's audit log with the reason. `ended: false` undoes it: the link works again if it hasn't expired. A copy of the file is another file. Setting what is already set tells nobody again.",
      request: {
        body: body(
          z
            .object({
              link: Link,
              ended: z.boolean(),
              reason: z.string().trim().min(1).max(64).optional().openapi({
                description: "Required to end it. Shown to the workspace either way.",
              }),
            })
            .refine((v) => !v.ended || v.reason, { path: ["reason"], message: "Say why the link ends" }),
        ),
      },
      responses: { 200: json(PublicLink), ...errors },
    }),
    async (c) => {
      const { link, ended, reason } = c.req.valid("json");
      const row = await setPublicLinkEnded(db, link, { ended, reason: reason ?? null });
      return row ? c.json(linkJson(row), 200) : apiError(c, 404, "not_found", "No such public link");
    },
  );
}
