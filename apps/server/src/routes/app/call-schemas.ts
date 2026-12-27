import { NO_AI_REASONS } from "@agenteschat/engine";
import { z } from "@hono/zod-openapi";

const Iso = z.string().max(40);
const Who = z.enum(["person", "agent"]);

/** How fast an agent speaks in calls. */
export const CallPace = z.enum(["slower", "normal", "faster"]);

export const CallMedia = z
  .object({
    micOn: z.boolean().nullable(),
    cameraOn: z.boolean().nullable(),
    screenOn: z.boolean().nullable(),
  })
  .openapi("CallMedia", {
    description: "What someone's device last said about its microphone, camera and shared screen (null: not said yet).",
  });

export const CallParticipant = z
  .object({
    kind: Who,
    id: z.string().max(64),
    state: z.enum(["ringing", "joining", "in", "left", "declined", "missed"]),
    joinedAt: Iso.nullable().openapi({
      description:
        "When they first came in, kept as they come back from a drop; null: not yet. An agent `joining` without it is still being called.",
    }),
    voice: z.enum(["on", "capped"]).nullable().openapi({
      description: "Agents only: `capped` once the workspace's voice time for the month is used up; it still listens.",
    }),
    office: z.string().max(64).nullable().optional().openapi({
      description:
        "Agents only: its office group. Agents of one group whose rooms are offices sit in one office on camera; null keeps its own room.",
    }),
    screenAsked: z.boolean().optional().openapi({
      description: "Agents only: someone asked for its screen, so it goes before one its work opened by itself.",
    }),
    controlledBy: z.string().max(64).nullable().optional().openapi({
      description: "Agents only: the person in control of its desktop from this call; null while nobody is.",
    }),
    ai: z
      .object({
        code: z.enum(["no_ai", "limit", "budget", "not_yours", "getting_ready", "offline", "failing"]),
        reason: z.enum(NO_AI_REASONS).optional(),
        resetsAt: Iso.optional(),
        people: z.array(z.string().max(64)).optional(),
      })
      .nullable()
      .optional()
      .openapi({
        description:
          "Agents only: why its AI can't answer in the call now; null while it can. `people`: the only ones it can't answer (absent: everyone).",
      }),
  })
  .extend({
    ...CallMedia.shape,
    guest: z.literal(true).optional().openapi({
      description: "A person brought into a direct conversation's call who isn't in the conversation.",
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
    startedBy: z
      .object({ kind: Who, id: z.string().max(64) })
      .nullable()
      .openapi({
        description:
          "Who started it; null when their account or agent is gone, or for a guest when they aren't in it now.",
      }),
    endedAt: Iso.nullable(),
    endReason: z.enum(["empty", "idle", "service", "deleted", "stale"]).nullable(),
    participants: z.array(CallParticipant).max(200),
    work: z
      .object({
        agentId: z.uuid(),
        fileId: z.uuid(),
        kind: z.enum(["spreadsheet", "slides", "canvas", "document"]),
      })
      .nullable()
      .openapi({ description: "The live file an agent in the call is working in, shown on the call's stage." }),
    recording: z
      .object({ id: z.uuid(), startedAt: Iso.nullable(), state: z.enum(["starting", "recording"]) })
      .nullable()
      .openapi({ description: "The recording running now (`startedAt`: when filming began); null: none." }),
    meetingId: z.uuid().nullable().openapi({
      description:
        "The call is this outside meeting (`GET /meetings/{meetingId}`), which people only watch; null: none.",
    }),
    guest: z.literal(true).optional().openapi({
      description:
        "You are a guest in this direct conversation's call: `channelId` opens nothing for you, and the call is gone for you once it ends.",
    }),
  })
  .openapi("Call");

export const CallRecording = z
  .object({
    id: z.uuid(),
    callId: z.uuid(),
    state: z.enum(["starting", "recording", "processing", "ready", "failed"]),
    startedBy: z.string().max(64).nullable(),
    startedAt: Iso.nullable(),
    stoppedAt: Iso.nullable(),
  })
  .openapi("CallRecording");

export const CallRecordingStart = z
  .object({
    captions: z.boolean().default(true).openapi({ description: "Show the call's captions in the video." }),
    theme: z.enum(["light", "dark"]).default("dark").openapi({ description: "The look the video is drawn in." }),
  })
  .openapi("CallRecordingStart");

const Expires = Iso.openapi({ description: "Ask for a new one with `POST /calls/{callId}/token` before then." });
const IceServer = z.object({
  urls: z.union([z.string().max(500), z.array(z.string().max(500)).max(10)]),
  username: z.string().max(500).optional(),
  credential: z.string().max(500).optional(),
});

export const CallJoin = z
  .object({
    kind: z.literal("sfu"),
    iceServers: z.array(IceServer).max(20).openapi({ description: "For the device's `RTCPeerConnection`." }),
    expiresAt: Expires,
  })
  .openapi("CallJoin", {
    description: "Standard WebRTC, each offer and answer through `POST /calls/{callId}/media/steps`.",
  });

/** The voice service's own cap (48 KiB), so a description core lets through is never refused there. */
const SDP_MAX = 48 * 1024;
const sdp = <T extends "offer" | "answer">(type: T) =>
  z.object({ type: z.literal(type), sdp: z.string().min(1).max(SDP_MAX) });
const AnySdp = z.object({ type: z.enum(["offer", "answer"]), sdp: z.string().max(SDP_MAX) });
const TrackName = z.enum(["mic", "camera", "screen"]);
const Layer = z.enum(["f", "h", "q"]);
const Mid = z.string().min(1).max(32);
const SessionId = z.string().min(1).max(128);
const Identity = z.string().regex(/^[ua]:[A-Za-z0-9_-]{1,64}$/);
const Published = z.object({ mid: Mid, name: TrackName, layers: z.array(Layer).max(3).optional() });

export const CallMediaRequest = z
  .discriminatedUnion("op", [
    z.object({
      op: z.literal("open"),
      sessionId: SessionId.optional().openapi({
        description: "The session this device is rebuilding. Leave it out when the device joins.",
      }),
      offer: sdp("offer").optional(),
      tracks: z.array(Published).max(3).optional(),
    }),
    z.object({
      op: z.literal("publish"),
      sessionId: SessionId,
      offer: sdp("offer"),
      tracks: z.array(Published).min(1).max(3),
    }),
    z.object({
      op: z.literal("unpublish"),
      sessionId: SessionId,
      offer: sdp("offer"),
      mids: z.array(Mid).min(1).max(3),
    }),
    z.object({
      op: z.literal("subscribe"),
      sessionId: SessionId,
      tracks: z
        .array(z.object({ identity: Identity, name: TrackName, layer: Layer.optional() }))
        .min(1)
        .max(64),
    }),
    z.object({ op: z.literal("answer"), sessionId: SessionId, answer: sdp("answer") }),
    z.object({ op: z.literal("unsubscribe"), sessionId: SessionId, mids: z.array(Mid).min(1).max(64) }),
    z.object({ op: z.literal("layer"), sessionId: SessionId, mid: Mid, layer: Layer }),
    z.object({
      op: z.literal("state"),
      sessionId: SessionId,
      mic: z.boolean(),
      camera: z.boolean(),
      screen: z.boolean(),
      hand: z
        .number()
        .int()
        .positive()
        .max(Number.MAX_SAFE_INTEGER)
        .nullable()
        .optional()
        .openapi({ description: "My raised hand: when it went up (ms since the epoch), null while down." }),
      weak: z.boolean().optional().openapi({ description: "My connection has been poor for a while." }),
    }),
    z.object({ op: z.literal("agent_camera"), sessionId: SessionId, agentId: z.uuid(), on: z.boolean() }).openapi({
      description: "Turns an agent's camera on or off for everyone in the call.",
    }),
    z.object({ op: z.literal("close"), sessionId: SessionId.optional() }),
  ])
  .openapi("CallMediaRequest");

const CallTrack = z.object({
  identity: Identity,
  name: TrackName,
  gen: z.number().int(),
  muted: z.boolean(),
  layers: z.array(Layer).max(3),
});
export const CallMarks = z
  .object({
    hand: z.number().nullable().optional().openapi({ description: "When the hand went up (ms), null while down." }),
    weak: z.boolean().optional().openapi({ description: "A person on a weak connection." }),
    quiet: z.boolean().optional().openapi({ description: "An agent stopped from speaking." }),
    screen: z.boolean().optional().openapi({ description: "An agent showing its computer's screen." }),
    camera: z.boolean().optional().openapi({ description: "An agent's camera: on unless turned off." }),
    scene: z.string().max(64).nullable().optional().openapi({ description: "The room an agent's camera moved to." }),
  })
  .openapi("CallMarks");
const MediaList = {
  version: z.number().int().openapi({ description: "Keep the list with the highest version." }),
  members: z.array(Identity).max(100),
  tracks: z.array(CallTrack).max(300),
  marks: z.record(Identity, CallMarks).optional().openapi({ description: "Each one's marks, by identity." }),
};

export const CallMediaResponse = z
  .discriminatedUnion("op", [
    z.object({ op: z.literal("open"), sessionId: SessionId, answer: AnySdp.nullable(), ...MediaList }),
    z.object({ op: z.literal("publish"), answer: AnySdp }),
    z.object({ op: z.literal("unpublish"), answer: AnySdp }),
    z.object({
      op: z.literal("subscribe"),
      offer: AnySdp.nullable(),
      tracks: z
        .array(
          z.object({ identity: Identity, name: TrackName, mid: Mid.nullable(), error: z.string().max(64).optional() }),
        )
        .max(64),
    }),
    z.object({ op: z.literal("state"), ...MediaList }),
    z.object({ op: z.literal("answer") }),
    z.object({ op: z.literal("unsubscribe") }),
    z.object({ op: z.literal("layer") }),
    z.object({ op: z.literal("agent_camera") }),
    z.object({ op: z.literal("close") }),
  ])
  .openapi("CallMediaResponse");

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

export const AgentCallClosed = z
  .object({ closed: z.boolean().openapi({ description: "False takes it back." }) })
  .openapi("AgentCallClosed");

const CallRing = z
  .object({
    ringId: z.uuid().openapi({
      description: "One ring of one person: being rung again is another. The ring's push has it as `notificationId`.",
    }),
    callId: z.uuid(),
    orgId: z.uuid(),
    orgName: z.string(),
    channelId: z.uuid().optional().openapi({ description: "Absent for a guest: the conversation isn't theirs." }),
    kind: z.enum(["dm", "channel"]),
    from: z.object({
      kind: Who,
      id: z.string().max(64),
      name: z.string(),
      image: z.string().nullable(),
      appearance: z.record(z.string(), z.string()).optional().openapi({
        description: "An agent's look, for an app that is in another workspace.",
      }),
    }),
    reason: z.string().optional().openapi({
      description: "Why, in the person's language: one line under the caller's name. Only when an agent calls.",
    }),
    endsAt: Iso.openapi({ description: "When it stops by itself, unanswered." }),
  })
  .openapi("CallRing");

export const CallsRinging = z
  .object({
    rings: z.array(CallRing),
    over: z
      .enum(["answered", "declined", "missed", "ended", "removed"])
      .nullable()
      .openapi({
        description:
          "How the ring asked about (`ring`) ended. Null: it goes on, or none was asked about. `ended`: the call was over " +
          "first, or no such ring is the person's.",
      }),
  })
  .openapi("CallsRinging");

export const CallsAvailable = z
  .object({
    available: z.boolean().openapi({
      description: "Calls can be started in this workspace now. False: hide every call button.",
    }),
    recording: z.boolean().openapi({ description: "Calls here can be recorded. False: hide Record." }),
    guests: z.boolean().openapi({
      description: "Anyone in the workspace can be brought into a direct call. False: only its conversation's people.",
    }),
    ownAi: z.boolean().openapi({
      description:
        "Agents here speak on their own AI in calls. False: one without AI answers there too, so don't say it won't.",
    }),
    agentCalls: z.boolean().openapi({
      description: "Agents here may call a person. False: hide the switches for it (`callPeople`, `agentCalls`).",
    }),
  })
  .openapi("CallsAvailable");

export const CallAgentInvite = z.object({ agentId: z.uuid() }).openapi("CallAgentInvite");
export const CallPersonInvite = z.object({ userId: z.string().min(1).max(64) }).openapi("CallPersonInvite");

export const CallAgentQuiet = z.object({ quiet: z.boolean() }).openapi("CallAgentQuiet");

export const CallUtterance = z
  .object({
    speaker: z.string().max(64),
    kind: Who,
    id: z.string().max(64),
    startMs: z.number().int(),
    endMs: z.number().int(),
    text: z.string().max(10_000),
    lang: z.string().max(16).nullable(),
    mark: z.enum(["cut", "hand", "hand_down"]).nullable().openapi({
      description:
        "`cut`: an agent's line cut short by someone talking (`text` is what played); `hand`, `hand_down`: a raised hand going up or down (`text` is empty).",
    }),
    name: z.string().max(80).optional().openapi({
      description: "In an outside meeting, the name it showed as this was said. Absent: nobody could tell who spoke.",
    }),
    outside: z.literal(true).optional().openapi({
      description: "Said by someone of that meeting who isn't known to be of the workspace.",
    }),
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
    outsiders: z
      .array(z.object({ name: z.string().max(80) }))
      .max(100)
      .optional()
      .openapi({
        description: "People of an outside meeting who aren't known to be of the workspace, by the name it showed.",
      }),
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
