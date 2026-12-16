import { z } from "@hono/zod-openapi";

const Iso = z.string().max(40);
const Who = z.enum(["person", "agent"]);

export const CallParticipant = z
  .object({
    kind: Who,
    id: z.string().max(64),
    state: z.enum(["ringing", "joining", "in", "left", "declined", "missed"]),
    voice: z.enum(["on", "capped"]).nullable().openapi({
      description: "Agents only: `capped` once the workspace's voice time for the month is used up; it still listens.",
    }),
  })
  .openapi("CallParticipant");

export const CallView = z
  .object({
    id: z.uuid(),
    channelId: z.uuid(),
    kind: z.enum(["dm", "channel"]),
    state: z.enum(["live", "ended"]),
    startedAt: Iso,
    endedAt: Iso.nullable(),
    endReason: z.enum(["empty", "idle", "service", "deleted", "stale"]).nullable(),
    participants: z.array(CallParticipant).max(200),
  })
  .openapi("Call");

export const CallJoin = z
  .object({
    url: z.string().max(500).openapi({ description: "The media room's address." }),
    token: z.string().max(4000),
    expiresAt: Iso.openapi({ description: "Ask for a new one with `POST /calls/{callId}/token` before then." }),
  })
  .openapi("CallJoin");

export const CallStart = z
  .object({
    clientId: z
      .string()
      .min(1)
      .max(64)
      .openapi({ description: "The app's id for this press: a resend joins the same call." }),
  })
  .openapi("CallStart");

export const CallJoined = z.object({ call: CallView, join: CallJoin }).openapi("CallJoined");

export const CallPresence = z
  .object({
    kind: Who,
    id: z.string().max(64),
    channelId: z.uuid().nullable().openapi({
      description: "The call's channel, when the person reads it or may join it. Null for a DM or a private channel.",
    }),
  })
  .openapi("CallPresence");

export const CallsAvailable = z
  .object({
    available: z.boolean().openapi({
      description: "Calls can be started in this workspace now. False: hide every call button.",
    }),
  })
  .openapi("CallsAvailable");

export const CallAgentInvite = z.object({ agentId: z.uuid() }).openapi("CallAgentInvite");

export const CallUtterance = z
  .object({
    speaker: z.string().max(64),
    kind: Who,
    id: z.string().max(64),
    startMs: z.number().int(),
    endMs: z.number().int(),
    text: z.string().max(10_000),
    lang: z.string().max(16).nullable(),
  })
  .openapi("CallUtterance");

export const CallTranscript = z.object({ items: z.array(CallUtterance).max(20_000) }).openapi("CallTranscript");

const Owner = z.object({ kind: Who, id: z.string().max(64) });

export const CallRecapCard = z
  .object({
    v: z.literal(1),
    callId: z.uuid(),
    title: z.string().max(200),
    startedAt: Iso,
    endedAt: Iso,
    durationMs: z.number().int(),
    participants: z.array(z.object({ kind: Who, id: z.string().max(64), name: z.string().max(200) })).max(200),
    actionItems: z
      .array(
        z.object({
          id: z.string().max(64),
          text: z.string().max(1000),
          owner: Owner.nullable(),
          due: z.string().max(40).nullable(),
          taskNumber: z.number().int().nullable(),
        }),
      )
      .max(50),
    decisions: z.array(z.string().max(1000)).max(50),
    sections: z
      .array(z.object({ title: z.string().max(200), text: z.string().max(4000), atMs: z.number().int().nullable() }))
      .max(30),
    words: z.number().int(),
    state: z.enum(["writing", "posted", "tasks_made", "failed"]),
  })
  .openapi("CallRecapCard");

export const VoiceWord = z
  .object({
    id: z.string().max(64),
    word: z
      .string()
      .max(32)
      .openapi({ description: "Key under `call.voiceWords` (clear, warm, bright and the rest)." }),
    also: z
      .array(z.string().max(64))
      .max(200)
      .optional()
      .openapi({ description: "Other voices that sound as this one does: an agent with one of them has this voice." }),
  })
  .openapi("VoiceWord");
