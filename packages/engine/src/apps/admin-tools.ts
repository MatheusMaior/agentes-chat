import { PROVIDER_IDS, usdToNanoUsd } from "@agenteschat/providers";
import { z } from "zod";
import { addOwnDomain, checkOwnDomain, removeOwnDomain, setOwnDomainInUse } from "../agent-mail/domains";
import { updateWorkspaceEmail } from "../agent-mail/views";
import { removeOrgLogo, setOrgAccent, setOrgLogo } from "../avatars";
import { BILLING_FROM, mintBillingLink } from "../billing-link";
import { continueTasks } from "../continue-tasks";
import {
  checkCredential,
  createCredential,
  makeDefaultCredential,
  revokeCredential,
  rotateCredential,
} from "../credentials";
import { queueInvitationEmail } from "../email";
import { TooManyError } from "../errors";
import {
  approveJoinRequest,
  cancelSuggestion,
  createInviteLink,
  denyJoinRequest,
  editInviteLink,
  renewInviteLink,
  suggestPerson,
  turnOffInviteLink,
} from "../invite-requests";
import { getOrgSettings, orgSettingsFor, updateOrgSettings } from "../management";
import { AGENT_MEDIA_LEVELS, GIF_RATINGS } from "../media";
import {
  changeMemberRole,
  createInvitation,
  inviteLink,
  inviteMany,
  ONBOARDING_STEPS,
  removalPreview,
  removeMember,
  requirePermission,
  resendInvitation,
  revokeInvitation,
  saveOnboarding,
  updateInvitation,
  updateOrganization,
} from "../organizations";
import { memberPasswordLink } from "../password-link";
import { getPersonLimits, raisePersonLimit, refuseMoreUsage, requestMoreUsage, setPersonLimits } from "../person-usage";
import { mintReferralsLink } from "../referrals-link";
import { createRole, deleteRole, reorderRoles, setMemberRoles, setRowHolders, updateRole } from "../roles";
import { STORAGE_PROVIDERS, saveStorage, startMigration, testStorage } from "../storage";
import { canViewCost } from "../usage";
import {
  connectVaultSource,
  deleteVaultConnection,
  syncVaultConnection,
  updateVaultConnection,
} from "../vault/connections";
import { importVaultCsv } from "../vault/csv";
import {
  createVaultItem,
  deleteVaultItem,
  deleteVaultItems,
  moveVaultItem,
  setVaultItemsAccess,
  updateVaultItem,
} from "../vault/items";
import { importVaultKeys } from "../vault/keys";
import { publishWorkspaceMode, WORKSPACE_MODES } from "../workspace-mode";
import type { AppPrincipal } from "./grants";
import { type AppsToolDeps, AppToolError, type RegisterTool } from "./tools";
import { appsUrls } from "./urls";
import { appWrites, areaInput, asData, confirmed, fieldsOf, givenFields, needArgs, needKey, services } from "./writes";

/**
 * The workspace's settings, roles, people, invitations, usage limits, Vault and provider keys on `/mcp` (ADR 0119
 * addendum on parity), each through the engine call its app route makes with the route's own checks. Values sent in
 * (keys, Vault values, storage keys) are never answered, audited or put in an error.
 */

export const APP_ADMIN_TOOLS = { workspace_admin: "manage" } as const;

const ACTIONS = [
  "settings",
  "email_settings",
  "organization",
  "logo",
  "remove_logo",
  "accent",
  "onboarding",
  "storage_test",
  "storage_save",
  "storage_migrate",
  "role_create",
  "role_update",
  "role_delete",
  "roles_order",
  "member_roles",
  "row_holders",
  "member_role",
  "member_remove",
  "password_link",
  "invite",
  "invite_batch",
  "invite_resend",
  "invite_update",
  "invite_revoke",
  "link_create",
  "link_update",
  "link_off",
  "link_renew",
  "suggest",
  "cancel_suggestion",
  "join_approve",
  "join_deny",
  "limits",
  "raise",
  "refuse",
  "request_more",
  "continue_paused",
  "billing_link",
  "referrals_link",
  "vault_create",
  "vault_update",
  "vault_delete",
  "vault_bulk_delete",
  "vault_bulk_access",
  "vault_move",
  "vault_import",
  "vault_keys",
  "vault_source_connect",
  "vault_source_update",
  "vault_source_sync",
  "vault_source_delete",
  "credential_add",
  "credential_revoke",
  "credential_rotate",
  "credential_default",
  "credential_check",
  "email_domain",
] as const;

/** What creates something new each time, or hands out a new secret: refused without an idempotency key. */
const CREATES = new Set<string>([
  "role_create",
  "password_link",
  "invite",
  "invite_batch",
  "invite_resend",
  "link_create",
  "suggest",
  "vault_create",
  "vault_import",
  "vault_keys",
  "vault_source_connect",
  "credential_add",
  "credential_rotate",
  "billing_link",
  "referrals_link",
]);

/** Per person, as the app's routes limit them (the same keys, so both count together). */
const LIMITS = {
  logo: { limit: 20, windowMs: 3600_000 },
  passwordLink: { limit: 20, windowMs: 3600_000 },
  suggest: { limit: 5, windowMs: 3600_000 },
  vaultImport: { limit: 10, windowMs: 60_000 },
  vaultSource: { limit: 10, windowMs: 60_000 },
  referrals: { limit: 10, windowMs: 3600_000 },
};

const ID = z.string().min(1).max(64);
const IDS = z.array(ID).max(200);
const VAULT_ACCESS = z
  .object({
    everyone: z.boolean(),
    roleIds: IDS,
    userIds: IDS,
    allAgents: z.boolean(),
    agentIds: IDS,
  })
  .strict();
const SCOPE = z.enum(["personal", "team"]);

/** Each action's fields, checked when it runs: `describe_actions` lists them, `tools/list` doesn't. */
export const ADMIN_FIELDS = z
  .object({
    settings: z
      .object({
        name: z.string().trim().min(1).max(100),
        context: z.string().max(20_000),
        defaultCredentialId: ID.nullable(),
        defaultCredentialIds: z.record(z.string(), ID.nullable()),
        routerModel: z.string().max(120).nullable(),
        summaryModel: z.string().max(120).nullable(),
        timezone: z.string().max(64),
        teamSize: z.enum(["solo", "small", "medium", "large"]).nullable(),
        defaultAgentBudgetUsd: z.number().positive().max(1_000_000),
        actionCheck: z.boolean(),
        autoModels: z.record(z.string(), z.record(z.string(), z.string().max(120).nullable())),
        voiceMessages: z.boolean(),
        gifs: z.boolean(),
        gifRating: z.enum(GIF_RATINGS),
        agentStickers: z.boolean(),
        agentMedia: z.enum(AGENT_MEDIA_LEVELS),
        mode: z.enum(WORKSPACE_MODES),
        teamWatch: z.boolean(),
        welcomePeople: z.boolean(),
        rightHandLearns: z.boolean(),
      })
      .partial()
      .strict()
      .optional(),
    new_agents: z.boolean().optional(),
    all_agents: z.literal(true).optional(),
    enabled: z.boolean().optional(),
    name: z.string().min(1).max(100).optional(),
    context: z.string().max(20_000).optional(),
    image_base64: z.string().max(3_000_000).optional(),
    mime: z.enum(["image/jpeg", "image/png", "image/webp"]).optional(),
    accent: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    step: z.enum(ONBOARDING_STEPS).optional(),
    finished: z.boolean().optional(),
    s3: z
      .object({
        provider: z.enum(STORAGE_PROVIDERS).optional(),
        endpoint: z.string().min(1).max(500),
        region: z.string().max(64),
        bucket: z.string().min(1).max(63),
        prefix: z.string().max(200).nullable(),
        pathStyle: z.boolean(),
        accessKeyId: z.string().max(200).optional(),
        secretAccessKey: z.string().max(500).optional(),
      })
      .strict()
      .optional(),
    storage: z.enum(["agentes", "platform", "s3"]).optional(),
    role_id: ID.optional(),
    icon: z.string().max(40).optional(),
    color: z.string().max(40).optional(),
    permissions: z.array(z.string().max(60)).max(60).optional(),
    mentionable: z.boolean().optional(),
    hoist: z.boolean().optional(),
    copy_from: ID.optional(),
    ids: IDS.optional(),
    row: z.string().max(60).optional(),
    everyone_level: z.number().int().min(0).max(4).optional(),
    levels: z
      .array(z.object({ id: ID, level: z.number().int().min(0).max(4) }).strict())
      .max(200)
      .optional(),
    user_id: ID.optional(),
    role: z.enum(["owner", "member"]).optional(),
    role_ids: IDS.optional(),
    channel_ids: IDS.optional(),
    agent_ids: IDS.optional(),
    email: z.email().max(254).optional(),
    emails: z.array(z.string().max(320)).min(1).max(100).optional(),
    note: z.string().max(500).optional(),
    invitation_id: ID.optional(),
    link_id: ID.optional(),
    max_uses: z.number().int().min(1).nullable().optional(),
    expires_in: z.string().max(20).optional(),
    request_id: ID.optional(),
    reason: z.string().max(500).optional(),
    limits: z
      .object({
        defaultUsd: z.number().positive().nullable(),
        roles: z.record(z.string(), z.number().positive().nullable()),
        people: z.record(z.string(), z.number().positive().nullable()),
        onLimit: z.enum(["block", "notify"]),
        warn: z.boolean(),
      })
      .partial()
      .strict()
      .optional(),
    amount_usd: z.number().positive().max(1_000_000).optional(),
    run_ids: z.array(ID).min(1).max(100).optional(),
    from: z.enum(BILLING_FROM).optional(),
    plan: z.string().max(80).optional(),
    item_id: ID.optional(),
    item: z
      .object({
        kind: z.enum(["login", "key", "contact"]),
        title: z.string().max(200),
        description: z.string().max(2000),
        website: z.string().max(500),
        username: z.string().max(500),
        keyName: z.string().max(200),
      })
      .partial()
      .strict()
      .optional(),
    value: z.string().max(10_000).optional(),
    access: VAULT_ACCESS.optional(),
    scope: SCOPE.optional(),
    csv: z.string().max(2_000_000).optional(),
    dry_run: z.boolean().optional(),
    keys: z
      .array(z.object({ keyName: z.string().max(200), secret: z.string().max(10_000), replace: z.boolean() }).strict())
      .max(500)
      .optional(),
    source: z.string().max(40).optional(),
    source_input: z.record(z.string().max(60), z.string().max(4000)).optional(),
    connection_id: ID.optional(),
    credential_id: ID.optional(),
    provider: z.enum(PROVIDER_IDS).optional(),
    label: z.string().min(1).max(80).optional(),
    key: z.string().min(8).max(500).optional(),
    make_default: z.boolean().optional(),
    op: z
      .enum(["add", "check", "use", "stop", "remove"])
      .optional()
      .describe(
        "The workspace's own domain for its agents' email: add answers the DNS records it needs (read_workspace email_domain reads them again), use puts the agents on it, stop takes them off",
      ),
    domain: z.string().min(1).max(300).optional().describe("Such as example.com (add)"),
  })
  .strict();

export function registerAdminTools(deps: AppsToolDeps, p: AppPrincipal, tool: RegisterTool) {
  const issuer = appsUrls(deps.publicUrl).issuer;
  const { act } = appWrites(deps, p);
  const svc = () => services(deps);
  const limited = async (key: string, rule: { limit: number; windowMs: number }) => {
    if (!(await deps.rateLimiter.consume(key, rule)).allowed) throw new TooManyError("Too many tries.");
  };
  const data = (value: unknown, extra: Record<string, unknown> = {}) => {
    const d = asData(value);
    return {
      ...(d && typeof d === "object" && !Array.isArray(d) ? (d as Record<string, unknown>) : { result: d }),
      ...extra,
    };
  };
  const inviteUrl = (token: string) => `${issuer}/invite/${token}`;
  const notices = { db: deps.db, pubsub: deps.pubsub };

  tool(
    "workspace_admin",
    {
      scope: "manage",
      title: "Administer the workspace",
      description: `Workspace settings, roles, people, invitations, invite links, join requests, usage limits, the Vault and provider keys, with ${p.personName}'s own permission. role_*: role_id, name, permissions. member_*: user_id. invite: email; invite_batch: emails. invite_* and link_*: invitation_id or link_id. join_*: request_id. Vault: item_id, item, value, access, scope. credential_*: credential_id, provider, key. Values sent in stay out of every answer. password_link, invite and invite_batch answer their link once. Deletes, removals and join_deny need confirm. Each action's fields go in fields, listed by describe_actions.`,
      input: areaInput(ACTIONS),
      readOnly: false,
      destructive: true,
      idempotent: false,
      openWorld: true,
    },
    async (raw) => {
      const args = {
        ...fieldsOf(ADMIN_FIELDS, raw.fields),
        action: raw.action,
        confirm: raw.confirm,
        idempotency_key: raw.idempotency_key,
      };
      const a = args.action;
      const creates = CREATES.has(a);
      if (creates) needKey(args, a);
      const kind = a.split("_")[0] ?? a;
      const user = () => needArgs(args, a, "user_id").user_id;
      const role = () => needArgs(args, a, "role_id").role_id;
      const item = () => needArgs(args, a, "item_id").item_id;
      const connection = () => needArgs(args, a, "connection_id").connection_id;
      const credential = () => needArgs(args, a, "credential_id").credential_id;
      const linkChoices = () => ({
        roleIds: args.role_ids,
        channelIds: args.channel_ids,
        agentIds: args.agent_ids,
        ...(args.max_uses !== undefined ? { maxUses: args.max_uses } : {}),
        ...(args.expires_in ? { expiresIn: args.expires_in } : {}),
      });
      return act(
        { scope: "manage", kind, action: a, creates, fields: givenFields(args), key: args.idempotency_key },
        async () => {
          switch (a) {
            case "settings": {
              const { defaultAgentBudgetUsd, ...input } = needArgs(args, a, "settings").settings;
              const saved = await updateOrgSettings(deps.db, p.userId, p.orgId, {
                ...input,
                ...(defaultAgentBudgetUsd !== undefined
                  ? { defaultAgentBudgetNanoUsd: usdToNanoUsd(defaultAgentBudgetUsd) }
                  : {}),
              });
              if (input.mode !== undefined) await publishWorkspaceMode(deps.pubsub, p.orgId, saved.mode);
              return data(orgSettingsFor(saved, await canViewCost(deps.db, p.userId, p.orgId), true));
            }
            // Agents' own addresses: whether new agents get one, and the switch of agent_ids or all_agents.
            case "email_settings": {
              const { changed: _, ...email } = await updateWorkspaceEmail(
                deps.db,
                p.userId,
                p.orgId,
                {
                  newAgents: args.new_agents,
                  agentIds: args.all_agents ? "all" : args.agent_ids,
                  enabled: args.enabled,
                },
                deps.pubsub,
              );
              return data(email);
            }
            case "organization":
              await updateOrganization(deps.db, p.userId, p.orgId, { name: args.name, context: args.context });
              return data(orgSettingsFor(await getOrgSettings(deps.db, p.userId, p.orgId), false, true));
            case "logo": {
              const n = needArgs(args, a, "image_base64", "mime");
              await requirePermission(deps.db, p.userId, p.orgId, "configure");
              await limited(`org-logo:${p.orgId}`, LIMITS.logo);
              return data(
                await setOrgLogo({ db: deps.db, blobs: svc().platformBlobs, pubsub: deps.pubsub }, p.userId, p.orgId, {
                  imageBase64: n.image_base64,
                  contentType: n.mime,
                }),
              );
            }
            case "remove_logo":
              await removeOrgLogo({ db: deps.db, blobs: svc().platformBlobs, pubsub: deps.pubsub }, p.userId, p.orgId);
              return { logo: null };
            case "accent":
              await requirePermission(deps.db, p.userId, p.orgId, "configure");
              await limited(`org-accent:${p.orgId}`, LIMITS.logo);
              return data(
                await setOrgAccent({ db: deps.db, pubsub: deps.pubsub }, p.userId, p.orgId, args.accent ?? null),
              );
            case "onboarding":
              return data(
                await saveOnboarding(deps.db, p.userId, p.orgId, {
                  step: args.step,
                  ...(args.finished ? { finished: true } : {}),
                }),
              );
            case "storage_test":
              return data(await testStorage(svc().storage(), p.userId, p.orgId, needArgs(args, a, "s3").s3));
            case "storage_save": {
              const kind = needArgs(args, a, "storage").storage;
              return data(
                await saveStorage(
                  svc().storage(),
                  p.userId,
                  p.orgId,
                  kind === "s3" ? { kind, s3: needArgs(args, a, "s3").s3 } : { kind },
                ),
              );
            }
            case "storage_migrate": {
              const migration = await startMigration(svc().storage(), p.userId, p.orgId);
              deps.wakeWorkers?.();
              return data(migration);
            }
            case "role_create": {
              const made = await createRole(
                deps.db,
                p.userId,
                p.orgId,
                {
                  name: needArgs(args, a, "name").name,
                  icon: args.icon,
                  color: args.color,
                  permissions: args.permissions,
                  mentionable: args.mentionable,
                  hoist: args.hoist,
                  copyFrom: args.copy_from,
                },
                { pubsub: deps.pubsub },
              );
              return { id: made.id };
            }
            case "role_update":
              await updateRole(
                deps.db,
                p.userId,
                p.orgId,
                role(),
                {
                  name: args.name,
                  icon: args.icon,
                  color: args.color,
                  permissions: args.permissions,
                  mentionable: args.mentionable,
                  hoist: args.hoist,
                },
                { pubsub: deps.pubsub },
              );
              return { id: role(), updated: true };
            case "role_delete":
              confirmed(args, "Deleting a role takes it, and what it lets do, from everyone who has it.");
              await deleteRole(deps.db, p.userId, p.orgId, role(), { pubsub: deps.pubsub });
              return { id: role(), deleted: true };
            case "roles_order":
              await reorderRoles(deps.db, p.userId, p.orgId, needArgs(args, a, "ids").ids, { pubsub: deps.pubsub });
              return { order: args.ids };
            case "member_roles":
              return {
                user_id: user(),
                role_ids: await setMemberRoles(
                  deps.db,
                  p.userId,
                  p.orgId,
                  user(),
                  needArgs(args, a, "role_ids").role_ids,
                  {
                    pubsub: deps.pubsub,
                  },
                ),
              };
            case "row_holders": {
              const n = needArgs(args, a, "row", "everyone_level");
              await setRowHolders(
                deps.db,
                p.userId,
                p.orgId,
                n.row,
                { everyone: n.everyone_level, roles: args.levels ?? [] },
                { pubsub: deps.pubsub },
              );
              return { row: n.row, updated: true };
            }
            case "member_role":
              await changeMemberRole(deps.db, p.userId, p.orgId, user(), needArgs(args, a, "role").role, {
                pubsub: deps.pubsub,
              });
              return { user_id: user(), role: args.role };
            case "member_remove": {
              const preview = await removalPreview(deps.db, p.userId, p.orgId, user());
              if (!preview) throw new AppToolError("That person is not a member of this workspace.");
              confirmed(
                args,
                `Removing them: ${preview.agents.length} agent(s) they answer for go to ${preview.heir?.name ?? "an owner"}, ${preview.computers.length} computer(s) they connected are removed, ${preview.routines} routine(s) of theirs pause, and ${preview.losePlan.length} agent(s) on their AI plan go back to the API.`,
              );
              await removeMember(deps.db, p.userId, p.orgId, user(), { pubsub: deps.pubsub });
              return { user_id: user(), removed: true };
            }
            case "password_link": {
              await limited(`password-link:${p.userId}`, LIMITS.passwordLink);
              const link = await memberPasswordLink(
                deps.db,
                { publicUrl: deps.publicUrl, emailDelivers: svc().emailDelivers },
                p.userId,
                p.orgId,
                user(),
              );
              return { user_id: user(), url: link.url, expires_at: link.expiresAt.toISOString(), shown_once: true };
            }
            case "invite": {
              const { invitation, token } = await createInvitation(deps.db, p.userId, p.orgId, {
                email: needArgs(args, a, "email").email,
                role: args.role,
                roleIds: args.role_ids,
                channelIds: args.channel_ids,
                agentIds: args.agent_ids,
                secret: svc().secret,
              });
              await queueInvitationEmail(deps.db, {
                orgId: p.orgId,
                invitationId: invitation.id,
                email: invitation.email,
                role: invitation.role,
                url: inviteUrl(token),
                inviterId: p.userId,
                secret: svc().secret,
              });
              deps.wakeWorkers?.();
              return {
                id: invitation.id,
                email: invitation.email,
                expires_at: invitation.expiresAt.toISOString(),
                emailed: svc().emailDelivers,
                url: inviteUrl(token),
                shown_once: true,
              };
            }
            case "invite_batch": {
              const results = await inviteMany(deps.db, p.userId, p.orgId, {
                emails: needArgs(args, a, "emails").emails,
                roleIds: args.role_ids,
                channelIds: args.channel_ids,
                agentIds: args.agent_ids,
                note: args.note,
                secret: svc().secret,
              });
              for (const r of results) {
                if (r.status !== "invited") continue;
                await queueInvitationEmail(deps.db, {
                  orgId: p.orgId,
                  invitationId: r.invitationId,
                  email: r.email,
                  role: "member",
                  url: inviteUrl(r.token),
                  inviterId: p.userId,
                  secret: svc().secret,
                });
              }
              deps.wakeWorkers?.();
              return {
                results: results.map((r) =>
                  r.status === "invited"
                    ? { email: r.email, status: r.status, id: r.invitationId, url: inviteUrl(r.token) }
                    : { email: r.email, status: r.status },
                ),
                shown_once: true,
              };
            }
            case "invite_resend": {
              const id = needArgs(args, a, "invitation_id").invitation_id;
              const { invitation, token, unsuppress } = await resendInvitation(
                deps.db,
                p.userId,
                p.orgId,
                id,
                new Date(),
                svc().secret,
              );
              await queueInvitationEmail(deps.db, {
                orgId: p.orgId,
                invitationId: id,
                email: invitation.email,
                role: invitation.role,
                url: inviteUrl(token),
                inviterId: p.userId,
                secret: svc().secret,
                unsuppress,
              });
              deps.wakeWorkers?.();
              return { id, expires_at: invitation.expiresAt.toISOString(), resent: true };
            }
            case "invite_update":
              return data(
                await updateInvitation(deps.db, p.userId, p.orgId, needArgs(args, a, "invitation_id").invitation_id, {
                  roleIds: args.role_ids,
                  channelIds: args.channel_ids,
                  agentIds: args.agent_ids,
                }),
              );
            case "invite_revoke":
              await revokeInvitation(deps.db, p.userId, p.orgId, needArgs(args, a, "invitation_id").invitation_id);
              return { id: args.invitation_id, revoked: true };
            case "link_create": {
              const choices = Object.fromEntries(Object.entries(linkChoices()).filter(([, v]) => v !== undefined));
              const { link, token } =
                Object.keys(choices).length > 0
                  ? await createInviteLink(deps.db, svc().secret, p.userId, p.orgId, choices)
                  : await inviteLink(deps.db, svc().secret, p.userId, p.orgId);
              return {
                id: link.id,
                expires_at: link.expiresAt.toISOString(),
                url: `${issuer}/invite/${token}`,
                shown_once: true,
              };
            }
            case "link_update": {
              const link = await editInviteLink(
                deps.db,
                p.userId,
                p.orgId,
                needArgs(args, a, "link_id").link_id,
                linkChoices(),
              );
              return { id: link.id, expires_at: link.expiresAt.toISOString(), updated: true };
            }
            case "link_off":
              await turnOffInviteLink(notices, p.userId, p.orgId, needArgs(args, a, "link_id").link_id);
              return { id: args.link_id, off: true };
            case "link_renew": {
              const { expiresAt } = await renewInviteLink(
                deps.db,
                p.userId,
                p.orgId,
                needArgs(args, a, "link_id").link_id,
              );
              return { id: args.link_id, expires_at: expiresAt.toISOString() };
            }
            case "suggest":
              await limited(`suggest:${p.orgId}:${p.userId}`, LIMITS.suggest);
              return data(
                await suggestPerson(notices, p.userId, p.orgId, {
                  email: needArgs(args, a, "email").email,
                  note: args.note,
                }),
              );
            case "cancel_suggestion":
              await cancelSuggestion(notices, p.userId, p.orgId, needArgs(args, a, "request_id").request_id);
              return { id: args.request_id, canceled: true };
            case "join_approve": {
              const result = await approveJoinRequest(
                { ...notices, secret: svc().secret },
                deps.publicUrl,
                p.userId,
                p.orgId,
                needArgs(args, a, "request_id").request_id,
                args.role_ids ?? [],
                new Date(),
                { channelIds: args.channel_ids, agentIds: args.agent_ids },
              );
              deps.wakeWorkers?.();
              // The invitation's link goes to the address that asked, not to the app.
              return { id: args.request_id, outcome: result.outcome, emailed: svc().emailDelivers };
            }
            case "join_deny":
              confirmed(args, "Refusing tells the person who asked that they won't join.");
              await denyJoinRequest(
                notices,
                p.userId,
                p.orgId,
                needArgs(args, a, "request_id").request_id,
                args.reason,
              );
              deps.wakeWorkers?.();
              return { id: args.request_id, denied: true };
            case "limits": {
              const now = await getPersonLimits(deps.db, p.userId, p.orgId);
              const given = needArgs(args, a, "limits").limits;
              const nano = (v: number | null) => (v === null ? null : usdToNanoUsd(v));
              const map = (o: Record<string, number | null>) =>
                Object.fromEntries(Object.entries(o).map(([k, v]) => [k, nano(v)]));
              return data(
                await setPersonLimits(deps.db, p.userId, p.orgId, {
                  default: given.defaultUsd !== undefined ? nano(given.defaultUsd) : now.default,
                  roles: given.roles ? map(given.roles) : now.roles,
                  people: given.people ? map(given.people) : now.people,
                  onLimit: given.onLimit ?? now.onLimit,
                  warn: given.warn ?? now.warn,
                }),
              );
            }
            case "raise":
              await raisePersonLimit(
                notices,
                p.userId,
                p.orgId,
                user(),
                usdToNanoUsd(needArgs(args, a, "amount_usd").amount_usd),
              );
              return { user_id: user(), raised: true };
            case "refuse":
              await refuseMoreUsage(notices, p.userId, p.orgId, user());
              return { user_id: user(), refused: true };
            case "request_more":
              return data(await requestMoreUsage(notices, p.userId, p.orgId));
            case "continue_paused": {
              const out = await continueTasks(
                { ...svc().ai(), ...notices },
                p.userId,
                p.orgId,
                needArgs(args, a, "run_ids").run_ids,
              );
              if (out.continued > 0) deps.wakeWorkers?.();
              return data(out);
            }
            case "billing_link": {
              const billing = svc().billing;
              if (!billing) throw new AppToolError("This server has no billing service.");
              const link = await mintBillingLink(deps.db, {
                secret: billing.secret,
                baseUrl: billing.baseUrl,
                userId: p.userId,
                orgId: p.orgId,
                from: args.from ?? BILLING_FROM[0],
                plan: args.plan,
              });
              return { url: link.url, expires_at: link.expiresAt.toISOString(), shown_once: true };
            }
            case "referrals_link": {
              const referrals = svc().referrals;
              if (!referrals) throw new AppToolError("This server has no referral service.");
              await limited(`referrals-link:${p.userId}`, LIMITS.referrals);
              const link = await mintReferralsLink(deps.db, {
                secret: referrals.secret,
                baseUrl: referrals.baseUrl,
                userId: p.userId,
              });
              return { url: link.url, expires_at: link.expiresAt.toISOString(), shown_once: true };
            }
            case "vault_create": {
              const n = needArgs(args, a, "item", "scope");
              return data(
                await createVaultItem(svc().vault, p.userId, p.orgId, {
                  kind: needArgs(n.item, a, "kind").kind,
                  title: needArgs(n.item, a, "title").title,
                  scope: n.scope,
                  description: n.item.description,
                  website: n.item.website,
                  username: n.item.username,
                  keyName: n.item.keyName,
                  secret: args.value,
                  access: args.access,
                }),
              );
            }
            case "vault_update":
              return data(
                await updateVaultItem(svc().vault, p.userId, p.orgId, item(), {
                  title: args.item?.title,
                  description: args.item?.description,
                  website: args.item?.website,
                  username: args.item?.username,
                  keyName: args.item?.keyName,
                  secret: args.value,
                  access: args.access,
                }),
              );
            case "vault_delete":
              confirmed(args, "Deleting a Vault item removes its value for good; agents that used it lose it.");
              await deleteVaultItem(svc().vault, p.userId, p.orgId, item());
              return { id: item(), deleted: true };
            case "vault_bulk_delete":
              confirmed(
                args,
                "Deleting these Vault items removes their values for good; agents that used them lose them.",
              );
              return data(await deleteVaultItems(svc().vault, p.userId, p.orgId, needArgs(args, a, "ids").ids));
            case "vault_bulk_access": {
              const n = needArgs(args, a, "ids", "access");
              return data(await setVaultItemsAccess(svc().vault, p.userId, p.orgId, n.ids, n.access));
            }
            case "vault_move":
              return data(
                await moveVaultItem(svc().vault, p.userId, p.orgId, item(), needArgs(args, a, "scope").scope),
              );
            case "vault_import": {
              const n = needArgs(args, a, "csv", "scope");
              await limited(`vault-import:${p.userId}`, LIMITS.vaultImport);
              return data(
                await importVaultCsv(svc().vault, p.userId, p.orgId, {
                  csv: n.csv,
                  scope: n.scope,
                  dryRun: args.dry_run ?? false,
                  access: args.access,
                }),
              );
            }
            case "vault_keys": {
              const n = needArgs(args, a, "keys", "scope");
              await limited(`vault-import:${p.userId}`, LIMITS.vaultImport);
              return data(
                await importVaultKeys(svc().vault, p.userId, p.orgId, {
                  keys: n.keys,
                  scope: n.scope,
                  access: args.access,
                }),
              );
            }
            case "vault_source_connect": {
              const n = needArgs(args, a, "source", "scope", "source_input");
              await limited(`vault-source:${p.userId}`, LIMITS.vaultSource);
              return data(
                await connectVaultSource(svc().vault, p.userId, p.orgId, {
                  kind: n.source,
                  scope: n.scope,
                  input: n.source_input,
                  access: args.access,
                }),
              );
            }
            case "vault_source_update":
              if (args.source_input) await limited(`vault-source:${p.userId}`, LIMITS.vaultSource);
              return data(
                await updateVaultConnection(svc().vault, p.userId, p.orgId, connection(), {
                  access: args.access,
                  input: args.source_input,
                }),
              );
            case "vault_source_sync":
              await limited(`vault-source:${p.userId}`, LIMITS.vaultSource);
              return data(await syncVaultConnection(svc().vault, p.userId, p.orgId, connection()));
            case "vault_source_delete":
              confirmed(args, "Disconnecting a password manager removes the items it brought in.");
              await deleteVaultConnection(svc().vault, p.userId, p.orgId, connection());
              return { id: connection(), deleted: true };
            case "credential_add": {
              const n = needArgs(args, a, "provider", "label", "key");
              const check = await svc().keyCheck(p.userId);
              const row = await createCredential(
                deps.db,
                svc().keyWrapper,
                p.userId,
                p.orgId,
                { provider: n.provider, label: n.label, apiKey: n.key, makeDefault: args.make_default },
                { fetch: check.fetch, net: check.net, verify: check.verify, keyWrappers: svc().keyWrappers },
              );
              return { id: row.id, provider: row.provider, label: row.label };
            }
            case "credential_rotate": {
              const check = await svc().keyCheck(p.userId);
              const row = await rotateCredential(
                deps.db,
                svc().keyWrapper,
                p.userId,
                p.orgId,
                credential(),
                { apiKey: needArgs(args, a, "key").key, label: args.label },
                { fetch: check.fetch, verify: check.verify },
              );
              return { id: row.id, provider: row.provider, label: row.label };
            }
            case "credential_default": {
              const row = await makeDefaultCredential(deps.db, p.userId, p.orgId, credential());
              return { id: row.id, provider: row.provider, label: row.label, default: true };
            }
            case "credential_revoke":
              confirmed(args, "Revoking a key stops every agent that thinks with it until another key is picked.");
              await revokeCredential(deps.db, p.userId, p.orgId, credential());
              return { id: credential(), revoked: true };
            case "credential_check": {
              const gateway = (await svc().keyCheck(p.userId)).gateway;
              if (!gateway) return { id: credential(), check: "unchecked" };
              return {
                id: credential(),
                check: await checkCredential(deps.db, gateway, p.userId, p.orgId, credential()),
              };
            }
            case "email_domain":
              switch (needArgs(args, a, "op").op) {
                case "add":
                  return data(await addOwnDomain(deps.db, p.userId, p.orgId, needArgs(args, a, "domain").domain));
                case "check":
                  return data(await checkOwnDomain(deps.db, p.userId, p.orgId));
                case "use":
                  return data(await setOwnDomainInUse(deps.db, p.userId, p.orgId, true));
                case "stop":
                  return data(await setOwnDomainInUse(deps.db, p.userId, p.orgId, false));
                case "remove":
                  confirmed(
                    args,
                    "Removing it deletes the inboxes on it, and nobody can answer in their conversations.",
                  );
                  await removeOwnDomain(deps.db, p.userId, p.orgId);
                  return { domain: null };
              }
          }
        },
      );
    },
  );
}
