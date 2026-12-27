import {
  addOwnDomain,
  checkOwnDomain,
  getOwnDomain,
  type OwnDomain,
  removeOwnDomain,
  setOwnDomainInUse,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Agent email"];

const DomainView = z
  .object({
    domain: z.string(),
    state: z.enum(["pending", "ready", "broken", "expired"]).openapi({
      description:
        "`broken`: its records are gone, so emails from it wait. `expired`: never finished, or broken for 30 days, and its agents are off it; adding it again gives new records.",
    }),
    inUse: z.boolean().openapi({ description: "The agents' addresses are on it." }),
    moving: z.number().int().openapi({ description: "Agents whose address is still on its way." }),
    zone: z.string().openapi({ description: "The DNS zone the domain is managed in." }),
    nameServers: z.array(z.string()).nullable().openapi({
      description: "That zone's name servers, which tell who hosts it. Null when no look at it has had an answer.",
    }),
    records: z
      .array(
        z.object({
          type: z.enum(["TXT", "MX"]),
          name: z.string(),
          host: z.string().openapi({ description: "`name` without the zone, as most DNS providers want it typed." }),
          value: z.string(),
          priority: z.number().int().nullable(),
          purpose: z.enum(["sign", "return", "receive", "policy", "proof"]),
          optional: z.boolean(),
          found: z.boolean(),
          conflict: z.string().optional().openapi({
            description:
              "On the one for receiving: another mail server that gets the domain's email first, or as often, so its MX record has to be removed. `found` still says whether ours is there. `.` is a record that says the domain takes no email.",
          }),
        }),
      )
      .nullable()
      .openapi({
        description:
          "Null while they are being made, and once it expired. Null on a `ready` or `broken` one: the email provider lost the domain, and no record brings it back. Remove it and add it again.",
      }),
    checkedAt: z.string().nullable(),
    expiresAt: z.string().nullable(),
    wasReady: z.boolean().openapi({
      description: "Its records were all there once: an `expired` one was let go for losing them, not never finished.",
    }),
  })
  .openapi("AgentEmailDomain");

const Answer = z.object({ domain: DomainView.nullable() });

const wire = (d: OwnDomain | null) => ({
  domain: d && {
    ...d,
    checkedAt: d.checkedAt?.toISOString() ?? null,
    expiresAt: d.expiresAt?.toISOString() ?? null,
  },
});

/** The workspace's own domain for its agents' addresses (ADR 0333). 404 `agent_mail.off` where agents have no email. */
export function agentMailDomainRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const path = "/organizations/{orgId}/email/domain";

  app.openapi(
    createRoute({
      method: "get",
      path,
      tags,
      security,
      summary: "The workspace's own domain for its agents' email, with the DNS records it needs",
      request: { params: OrgParams },
      responses: { 200: json(Answer), ...errors },
    }),
    async (c) => c.json(wire(await getOwnDomain(db, c.get("user").id, c.req.valid("param").orgId)), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path,
      tags,
      security,
      summary: "Ask for a domain, or start one that expired again",
      description:
        "It is the workspace's once its DNS has every record. 400 `agent_mail.domain_invalid`; 409 `agent_mail.domain_taken`, `agent_mail.domain_exists` (it has another one), `agent_mail.domain_has_email` (its email goes elsewhere; `suggestion` is a name to use instead); 429 `agent_mail.domain_limit`.",
      request: { params: OrgParams, body: body(z.object({ domain: z.string().min(1).max(300) })) },
      responses: { 200: json(Answer), ...errors, 429: errorResponse("Too many domains today") },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(wire(await addOwnDomain(db, c.get("user").id, orgId, c.req.valid("json").domain)), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: `${path}/check`,
      tags,
      security,
      summary: "Look for its records now",
      request: { params: OrgParams },
      responses: { 200: json(Answer), ...errors },
    }),
    async (c) => c.json(wire(await checkOwnDomain(db, c.get("user").id, c.req.valid("param").orgId)), 200),
  );

  app.openapi(
    createRoute({
      method: "patch",
      path,
      tags,
      security,
      summary: "Put the agents' addresses on it, or back on the server's",
      description: "409 `agent_mail.domain_not_ready` for one that isn't ready. The earlier addresses go on receiving.",
      request: { params: OrgParams, body: body(z.object({ inUse: z.boolean() })) },
      responses: { 200: json(Answer), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(wire(await setOwnDomainInUse(db, c.get("user").id, orgId, c.req.valid("json").inUse)), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path,
      tags,
      security,
      summary: "Remove it: the agents go back to their addresses on the server's domain",
      request: { params: OrgParams },
      responses: { 200: json(Answer), ...errors },
    }),
    async (c) => {
      await removeOwnDomain(db, c.get("user").id, c.req.valid("param").orgId);
      return c.json(wire(null), 200);
    },
  );

  return app;
}
