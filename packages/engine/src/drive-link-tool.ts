import { eq, schema } from "@agenteschat/db";
import { DRIVE_LINK_DEFAULT_MINUTES, type DriveLinkMinutes } from "@agenteschat/tokens/files";
import { UUID } from "./authority";
import {
  createDriveLink,
  DRIVE_LINK_MAX_MINUTES,
  type DriveLinkTarget,
  inspectDriveLink,
  type PublicLinkDeps,
} from "./drive-links";
import { typedPersonBehindCall } from "./requester";
import type { ToolContext, ToolDefinition, ToolSource } from "./tools/types";
import { quotedUntrusted } from "./untrusted";

const actor = (ctx: ToolContext) => ({
  type: "agent" as const,
  agentId: ctx.agentId,
  channelId: ctx.channelId,
  runId: ctx.runId,
});
function target(input: Record<string, unknown>): DriveLinkTarget | null {
  // Approval retries can carry a request saved under the old tool schema.
  if ("folder_id" in input || "shared_drive" in input) return null;
  return typeof input.file_id === "string" && UUID.test(input.file_id) ? { artifactId: input.file_id } : null;
}

const refusal = "Only a person asking in agentes.chat who can share this file may confirm a public link.";

function approvedMinutes(input: Record<string, unknown>): DriveLinkMinutes {
  const saved = input.snapshot as Record<string, unknown> | undefined;
  // Pending approvals from before the 24-hour default promised one hour when the caller omitted minutes.
  if (saved?.minutes === "never") return "never";
  return Number(saved?.minutes ?? input.minutes ?? 60);
}

/** This is a request for one person's decision, even at the 'never ask' level. No standing grants or unattended runs. */
export function createDriveLinkToolSource(deps: PublicLinkDeps): ToolSource {
  const tool: ToolDefinition = {
    name: "request_public_link",
    description:
      "Ask the person to publish one Drive file as a read-only link. Anyone with the link can open the saved version without signing in. Returns a direct file URL (e.g. a .jpg for a connector) and a separate viewer URL. Give the direct URL when asked for the file itself. A new URL replaces any existing link for this file. Only the person whose message you answer decides, with their own access to the file: when someone else wants to decide it, call this again in their turn, which replaces the request still waiting.",
    scope: "drive:write",
    sensitive: true,
    external: true,
    inputSchema: {
      type: "object",
      properties: {
        file_id: { type: "string", minLength: 36, maxLength: 36 },
        minutes: {
          type: "integer",
          minimum: 1,
          maximum: DRIVE_LINK_MAX_MINUTES,
          description: "Duration in minutes, default 24 hours (1440 minutes), at most 7 days.",
        },
        never_expires: {
          type: "boolean",
          description: "Set true only if the person explicitly asks for a link with no expiration. Omit minutes.",
        },
      },
      required: ["file_id"],
      additionalProperties: false,
    },
    async approvers(input, ctx, requestedBy) {
      const chosen = target(input);
      if (!chosen) return { ok: false, message: "Choose one Drive file using file_id." };
      if (input.never_expires === true && input.minutes !== undefined)
        return { ok: false, message: "Choose either minutes or never_expires, not both." };
      if (!requestedBy || requestedBy !== (await typedPersonBehindCall(ctx))) return { ok: false, message: refusal };
      const result = await inspectDriveLink({ ...deps, db: ctx.db }, requestedBy, ctx.orgId, chosen, actor(ctx)).catch(
        () => null,
      );
      if (!result) return { ok: false, message: refusal };
      const [user] = await ctx.db
        .select({ name: schema.users.name })
        .from(schema.users)
        .where(eq(schema.users.id, requestedBy));
      if (!user) return { ok: false, message: refusal };
      return {
        ok: true,
        approvers: {
          userIds: [requestedBy],
          label: user.name,
          requestedBy,
          requesterDecides: true,
          required: true,
          personal: true,
        },
        snapshot: {
          digest: result.snapshot,
          // Older clients recognize 'title' and assume 60 minutes. Let them show the full server detail.
          name: result.title,
          count: result.count,
          replaces: Boolean(result.link),
          minutes: input.never_expires === true ? "never" : (input.minutes ?? DRIVE_LINK_DEFAULT_MINUTES),
        },
      };
    },
    describe(input) {
      const s = input.snapshot as Record<string, unknown> | undefined;
      const minutes = approvedMinutes(input);
      const duration =
        minutes === "never" ? "No expiration" : minutes === DRIVE_LINK_DEFAULT_MINUTES ? "24 hours" : `${minutes} min`;
      return {
        title: "Create a public link to a Drive file",
        detail: `${duration} · ${quotedUntrusted(String(s?.name ?? s?.title ?? "file"), 200)}. Anyone with the link can read and download without signing in.${s?.replaces ? " This replaces the current address." : ""}`,
      };
    },
    async execute(input, ctx) {
      const chosen = target(input);
      const snapshot = (input.snapshot as Record<string, unknown> | undefined)?.digest;
      if (
        !ctx.approved ||
        !ctx.approvedBy ||
        ctx.approvedBy !== (await typedPersonBehindCall(ctx)) ||
        !chosen ||
        typeof snapshot !== "string"
      )
        return { isError: true, content: refusal };
      try {
        const link = await createDriveLink(
          { ...deps, db: ctx.db },
          ctx.approvedBy,
          ctx.orgId,
          { ...chosen, minutes: approvedMinutes(input), snapshot },
          actor(ctx),
        );
        return {
          content: `Public viewer: ${link.viewUrl}\n${link.directUrl ? `Direct file URL: ${link.directUrl}\n` : ""}${link.expiresAt ? `Expires: ${link.expiresAt}` : "No expiration"}. Anyone with the link can open the saved content without signing in. The person can revoke it in Share.`,
          data: {
            url: link.directUrl ?? link.viewUrl,
            viewUrl: link.viewUrl,
            directUrl: link.directUrl,
            expiresAt: link.expiresAt,
          },
        };
      } catch {
        return {
          isError: true,
          content: "Nothing was published. The file or its access may have changed. Review it and ask again.",
        };
      }
    },
  };
  return { name: "drive-links", tools: async () => [tool] };
}
