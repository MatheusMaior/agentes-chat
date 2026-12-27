import { usdToNanoUsd } from "@agenteschat/providers";
import { z } from "zod";
import { askAdmins } from "../admin-asks";
import { redoAgentAction, undoAgentAction, undoMessageActions } from "../agent-undo";
import { COVER_MODES, endCover, getMyCovers, setMyCover } from "../approval-covers";
import { listApprovalRules, removeApprovalRule } from "../approval-rules";
import {
  type ApprovalView,
  cancelAheadApproval,
  decideApproval,
  decideApprovals,
  getApproval,
  listApprovals,
  runApprovalNow,
} from "../approvals";
import { memoryJudging } from "../context/summaries";
import { ValidationError } from "../errors";
import { shareLocation } from "../location-request";
import { answerQuestion, dismissQuestion } from "../questions";
import { getRightHandApprovals, setRightHandApprovals, undoRightHandDecision } from "../right-hand-approvals";
import { askToTalk, decideTalkAsk } from "../talk-asks";
import { askWorkspaceAction, decideWorkspaceAction } from "../workspace-actions";
import { setWorkspaceApprovalsLevel } from "../workspace-approvals";
import type { AppPrincipal } from "./grants";
import { type AppsToolDeps, AppToolError, cleanUntrusted, type RegisterTool } from "./tools";
import { appsUrls } from "./urls";
import { AGENT_REF, appWrites, ID, IDS, int, KEY, need, num, text } from "./writes";

/**
 * Approvals on `/mcp` (ADR 0119 addendum of 2026-12-08, which reverses §3): the person decides through their app with
 * their own permission, as on the card. Each decision keeps the app's name (`decidedVia`), which the card shows.
 */

export const APP_APPROVAL_TOOLS = { read_approvals: "read", approvals: "manage" } as const;

const ACTIONS = [
  "approve",
  "refuse",
  "approve_for_good",
  "withdraw",
  "run_now",
  "remove_rule",
  "set_cover",
  "end_cover",
  "right_hand",
  "undo_right_hand",
  "workspace_level",
  "undo_action",
  "redo_action",
  "undo_message_actions",
  "action_card",
  "answer_question",
  "share_location",
  "dismiss_question",
  "ask_to_talk",
  "decide_talk",
  "ask_admins",
] as const;

export function registerApprovalTools(deps: AppsToolDeps, p: AppPrincipal, tool: RegisterTool) {
  const base = `${appsUrls(deps.publicUrl).issuer}/org/${p.orgId}`;
  const w = appWrites(deps, p);
  const ev = { db: deps.db, pubsub: deps.pubsub, services: { routines: deps.routines } };
  /** An approval as data, its words written by the agent fenced as content. */
  const approvalOut = (a: ApprovalView) => ({
    id: a.id,
    agent_id: a.agentId,
    status: a.status,
    tool: a.tool,
    title: a.title,
    untrusted_text: cleanUntrusted([a.why, a.detail].filter(Boolean).join("\n\n"), 4_000).text,
    params: a.params,
    ...(a.email?.files && { files: a.email.files.map((file) => cleanUntrusted(file.name, 300).text) }),
    connector: a.connector,
    can_decide: a.canDecide,
    read_first: a.readFirst,
    approve_always: a.approveAlways !== null,
    decided_by_user_id: a.decidedByUserId,
    decided_at: a.decidedAt,
    expires_at: a.expiresAt,
    url: `${base}/c/${a.channelId}${a.messageId ? `?m=${a.messageId}` : ""}`,
  });

  tool(
    "read_approvals",
    {
      scope: "read",
      title: "Read approvals",
      description:
        "Approvals as this person sees them: pending (default), decided, one (approval_id), covers, right_hand, rules (agent).",
      input: z
        .object({
          what: z.enum(["pending", "decided", "one", "covers", "right_hand", "rules"]).optional(),
          approval_id: ID.optional(),
          agent: AGENT_REF.optional(),
          limit: int(1, 100).optional(),
        })
        .strict(),
      readOnly: true,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
    async (args) => {
      const what = args.what ?? "pending";
      if (what === "one")
        return approvalOut(await getApproval(deps.db, p.userId, p.orgId, need(what, "approval_id", args.approval_id)));
      if (what === "covers") return { covers: await getMyCovers(deps.db, p.userId, p.orgId) };
      if (what === "right_hand") return { right_hand: await getRightHandApprovals(deps.db, p.userId, p.orgId) };
      const agentId = args.agent ? (await w.agentByRef(args.agent)).id : undefined;
      if (what === "rules")
        return { rules: await listApprovalRules(deps.db, p.userId, p.orgId, need(what, "agent", agentId)) };
      const list = await listApprovals(deps.db, p.userId, p.orgId, { status: what, agentId, limit: args.limit ?? 25 });
      return { approvals: list.map(approvalOut) };
    },
  );

  tool(
    "approvals",
    {
      scope: "manage",
      title: "Decide approvals",
      description: `Decides approvals and agents' asks as ${p.personName}, marked as through this app. approve, refuse: approval_ids; approve_for_good, withdraw, run_now: approval_id; remove_rule: agent, rule_id; set_cover, end_cover: user_id; undo_right_hand: decision_id; workspace_level: level; undo_action, redo_action: action_id; undo_message_actions: message_id; action_card: message_id, decision; *_question: question_id; ask_to_talk: message_id, agent; decide_talk: talk_ask_id, decision; ask_admins: ask.`,
      input: z
        .object({
          action: z.enum(ACTIONS),
          approval_ids: IDS.optional(),
          approval_id: ID.optional(),
          reason: text(2_000).optional(),
          agent: AGENT_REF.optional(),
          rule_id: ID.optional(),
          user_id: text(200).optional(),
          mode: z.enum(COVER_MODES).optional(),
          risky: z.boolean().optional(),
          ends_at: text(40).nullable().optional(),
          on: z.boolean().optional(),
          new_agents: z.boolean().optional(),
          agent_changes: z.boolean().optional(),
          budget_cap_usd: num(0).optional(),
          guidance: text(2_000).optional(),
          decision_id: ID.optional(),
          level: z.enum(["always", "risky", "never"]).optional(),
          every_agent: z.boolean().optional(),
          action_id: ID.optional(),
          message_id: ID.optional(),
          decision: z.enum(["apply", "dismiss", "ask", "once", "always", "denied"]).optional(),
          question_id: ID.optional(),
          choice: text(200).optional(),
          text: text(8_000).optional(),
          latitude: num(-90, 90).optional(),
          longitude: num(-180, 180).optional(),
          accuracy: num(0, 1_000_000).optional(),
          talk_ask_id: ID.optional(),
          ask: z.enum(["channel_agent", "create_agents", "webhook", "voice", "connector"]).optional(),
          channel_id: ID.optional(),
          provider: z.enum(["github", "sentry"]).optional(),
          idempotency_key: KEY,
        })
        .strict(),
      readOnly: false,
      destructive: true,
      idempotent: false,
      openWorld: true,
    },
    async (args) => {
      const a = args.action;
      if ((a === "ask_to_talk" || a === "ask_admins") && !args.idempotency_key)
        throw new ValidationError(`${a} needs idempotency_key.`);
      const decide = {
        ...ev,
        memory: deps.context ? memoryJudging(deps.context) : undefined,
      };
      const agentId = async () => (await w.agentByRef(need(a, "agent", args.agent))).id;
      return w.once(`approval.${a}`, args.idempotency_key, async () => {
        await w.allow();
        const out = async (): Promise<Record<string, unknown>> => {
          switch (a) {
            case "approve":
            case "refuse": {
              const ids = args.approval_ids ?? (args.approval_id ? [args.approval_id] : null);
              if (!ids?.length) throw new ValidationError(`${a} needs approval_ids.`);
              const decision = a === "approve" ? "approve" : "refuse";
              const r =
                ids.length === 1
                  ? {
                      approvals: [
                        await decideApproval(decide, p.userId, p.orgId, ids[0] as string, {
                          decision,
                          reason: args.reason,
                          app: p.app.name,
                          files: true,
                        }),
                      ],
                      skipped: [] as string[],
                    }
                  : await decideApprovals(decide, p.userId, p.orgId, {
                      ids,
                      decision,
                      reason: args.reason,
                      app: p.app.name,
                      files: true,
                    });
              deps.wakeWorkers?.();
              return {
                approvals: r.approvals.map(approvalOut),
                skipped: r.skipped,
                ...(a === "approve" &&
                  r.skipped.length > 0 && {
                    skipped_note:
                      "Not approved. One with read_first is approved only in agentes.chat: the person opens it there and reads all of it. One that uses a certificate is approved by itself. Any other was decided already or isn't this person's to decide.",
                  }),
              };
            }
            case "approve_for_good": {
              const id = need(a, "approval_id", args.approval_id ?? args.approval_ids?.[0]);
              const view = await decideApproval(decide, p.userId, p.orgId, id, {
                decision: "approve",
                always: true,
                reason: args.reason,
                app: p.app.name,
                files: true,
              });
              deps.wakeWorkers?.();
              return approvalOut(view);
            }
            case "withdraw":
            case "run_now": {
              const id = need(a, "approval_id", args.approval_id);
              const view =
                a === "withdraw"
                  ? await cancelAheadApproval(ev, p.userId, p.orgId, id)
                  : await runApprovalNow(ev, p.userId, p.orgId, id);
              deps.wakeWorkers?.();
              return approvalOut(view);
            }
            case "remove_rule":
              await removeApprovalRule(deps.db, p.userId, p.orgId, await agentId(), need(a, "rule_id", args.rule_id));
              return { removed: args.rule_id };
            case "set_cover":
              return {
                covers: await setMyCover(ev, p.userId, p.orgId, {
                  userId: need(a, "user_id", args.user_id),
                  mode: need(a, "mode", args.mode),
                  risky: args.risky ?? false,
                  endsAt: args.ends_at ?? null,
                }),
              };
            case "end_cover":
              await endCover(ev, p.userId, p.orgId, need(a, "user_id", args.user_id));
              return { ended: args.user_id };
            case "right_hand":
              return {
                right_hand: await setRightHandApprovals(ev, p.userId, p.orgId, {
                  ...(args.on !== undefined ? { enabled: args.on } : {}),
                  ...(args.new_agents !== undefined ? { newAgents: args.new_agents } : {}),
                  ...(args.agent_changes !== undefined ? { agentChanges: args.agent_changes } : {}),
                  ...(args.budget_cap_usd !== undefined ? { budgetCapNanoUsd: usdToNanoUsd(args.budget_cap_usd) } : {}),
                  ...(args.guidance !== undefined ? { guidance: args.guidance } : {}),
                }),
              };
            case "undo_right_hand":
              await undoRightHandDecision(ev, p.userId, p.orgId, need(a, "decision_id", args.decision_id));
              return { undone: args.decision_id };
            case "workspace_level":
              return setWorkspaceApprovalsLevel(deps.db, p.userId, p.orgId, need(a, "level", args.level), {
                everyAgent: args.every_agent,
                pubsub: deps.pubsub,
              });
            case "undo_action":
              return { action: await undoAgentAction(ev, p.userId, p.orgId, need(a, "action_id", args.action_id)) };
            case "redo_action":
              return { action: await redoAgentAction(ev, p.userId, p.orgId, need(a, "action_id", args.action_id)) };
            case "undo_message_actions":
              return undoMessageActions(ev, p.userId, p.orgId, need(a, "message_id", args.message_id));
            case "action_card": {
              const cards = deps.services?.cards;
              if (!cards) throw new AppToolError("This server doesn't offer this through apps.");
              const id = need(a, "message_id", args.message_id);
              const decision = need(a, "decision", args.decision);
              if (decision !== "apply" && decision !== "dismiss" && decision !== "ask")
                throw new ValidationError("action_card takes decision apply, dismiss or ask.");
              const card =
                decision === "ask"
                  ? await askWorkspaceAction(cards, p.userId, p.orgId, id)
                  : await decideWorkspaceAction(cards, p.userId, p.orgId, id, decision);
              if (decision === "apply") deps.wakeWorkers?.();
              return { card };
            }
            case "answer_question":
              if (args.choice === undefined && args.text === undefined)
                throw new ValidationError("answer_question needs choice or text.");
              return {
                question: await answerQuestion(ev, p.userId, p.orgId, need(a, "question_id", args.question_id), {
                  choice: args.choice,
                  text: args.text,
                }),
              };
            case "share_location":
              return {
                question: await shareLocation(ev, p.userId, p.orgId, need(a, "question_id", args.question_id), {
                  latitude: need(a, "latitude", args.latitude),
                  longitude: need(a, "longitude", args.longitude),
                  accuracy: need(a, "accuracy", args.accuracy),
                }),
              };
            case "dismiss_question":
              return {
                question: await dismissQuestion(ev, p.userId, p.orgId, need(a, "question_id", args.question_id)),
              };
            case "ask_to_talk":
              return {
                ask: await askToTalk(ev, p.userId, p.orgId, {
                  messageId: need(a, "message_id", args.message_id),
                  agentId: await agentId(),
                }),
              };
            case "decide_talk": {
              const decision = need(a, "decision", args.decision);
              if (decision !== "once" && decision !== "always" && decision !== "denied")
                throw new ValidationError("decide_talk takes decision once, always or denied.");
              return {
                ask: await decideTalkAsk(ev, p.userId, p.orgId, need(a, "talk_ask_id", args.talk_ask_id), decision),
              };
            }
            case "ask_admins": {
              const what = need(a, "ask", args.ask);
              const ask =
                what === "channel_agent"
                  ? { what, channelId: need(a, "channel_id", args.channel_id), agentId: await agentId() }
                  : what === "webhook"
                    ? { what, provider: need(a, "provider", args.provider) }
                    : what === "connector"
                      ? { what, messageId: need(a, "message_id", args.message_id) }
                      : { what };
              return askAdmins(ev, p.userId, p.orgId, ask);
            }
          }
        };
        const id = args.approval_id ?? args.approval_ids?.[0] ?? null;
        return { target: { type: "approval", id }, result: { ...(id ? { id } : {}), ...(await out()) } };
      });
    },
  );
}
