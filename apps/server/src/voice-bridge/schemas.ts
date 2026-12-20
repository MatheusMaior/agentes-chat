import { z } from "@hono/zod-openapi";
import { CallMarks } from "../routes/app/call-schemas";

const Id = z.string().min(1).max(64);
const Iso = z.string().max(40);
const Identity = z
  .string()
  .regex(/^[ua]:[A-Za-z0-9_-]{1,64}$/)
  .openapi({ description: "`u:<userId>` for a person, `a:<agentId>` for an agent." });

const Participant = z.object({
  id: Id,
  type: z.literal("participant"),
  callId: z.uuid(),
  identity: Identity,
  joined: z.boolean(),
  at: Iso,
});
const AgentState = z.object({
  id: Id,
  type: z.literal("agent_state"),
  callId: z.uuid(),
  agentId: z.uuid(),
  state: z.enum(["joining", "joined", "left"]),
  voice: z.enum(["on", "capped"]),
});
const Media = z
  .object({
    id: Id,
    type: z.literal("media"),
    callId: z.uuid(),
    identity: Identity,
    micOn: z.boolean().nullable(),
    cameraOn: z.boolean().nullable(),
    screenOn: z.boolean().nullable(),
  })
  .openapi({ description: "What someone's microphone, camera and shared screen do now (an agent's, from its seat)." });
const Activity = z.object({ id: Id, type: z.literal("activity"), callId: z.uuid(), at: Iso });
const Utterances = z.object({
  id: Id,
  type: z.literal("utterances"),
  callId: z.uuid(),
  items: z
    .array(
      z.object({
        speaker: Identity,
        startMs: z.number().int().min(0).max(2_147_483_647),
        endMs: z.number().int().min(0).max(2_147_483_647),
        text: z.string().max(4000),
        lang: z.string().max(16).nullable(),
      }),
    )
    .max(200),
});
const TranscriptClosed = z.object({ id: Id, type: z.literal("transcript_closed"), callId: z.uuid() });
const RoomFinished = z.object({ id: Id, type: z.literal("room_finished"), callId: z.uuid() });
const RECORDING_FAILURES = ["no_start", "recorder", "upload", "disk"] as const;
const RECORDING_STOPS = ["ended", "max_length", "recorder"] as const;

const Recording = z
  .object({
    id: Id,
    type: z.literal("recording"),
    callId: z.uuid(),
    recordingId: z.uuid(),
    state: z.enum(["recording", "stopped", "uploaded", "failed"]),
    at: Iso.nullish().openapi({ description: "`recording`: when filming began; `stopped`: when it ended." }),
    size: z.number().int().min(1).max(5_000_000_000).optional(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    durationMs: z.number().int().min(0).max(2_147_483_647).optional(),
    width: z.number().int().min(1).max(8192).optional(),
    height: z.number().int().min(1).max(8192).optional(),
    contentType: z.literal("video/mp4").optional(),
    reason: z.enum([...RECORDING_FAILURES, "ended", "max_length"]).optional(),
  })
  .refine((e) => e.state !== "recording" || typeof e.at === "string", { message: "`recording` needs `at`" })
  .refine(
    (e) =>
      e.state !== "uploaded" ||
      (e.size !== undefined &&
        e.sha256 !== undefined &&
        e.durationMs !== undefined &&
        e.width !== undefined &&
        e.height !== undefined),
    { message: "`uploaded` needs size, sha256, durationMs, width and height" },
  )
  .refine((e) => e.state !== "failed" || RECORDING_FAILURES.some((r) => r === e.reason), {
    message: "`failed` needs `reason`: no_start, recorder, upload or disk",
  })
  .refine((e) => e.state !== "stopped" || RECORDING_STOPS.some((r) => r === e.reason), {
    message: "`stopped` needs `reason`: ended, max_length or recorder",
  })
  .openapi({
    description:
      "A recording the service films: `recording` once filming began, `stopped` when filming ended by itself (the " +
      "view saw the call end, the length limit, or the recorder broke; the file still uploads), `uploaded` once the " +
      "video is in the bucket (`POST /recordings/{id}/upload`), `failed` with why. A state never goes back.",
  });

const Layer = z.enum(["f", "h", "q"]);
// The same `type` as a seat's `Media`, told apart by its `list`: the media list of an `sfu` call.
const MediaList = z.object({
  id: Id,
  type: z.literal("media"),
  callId: z.uuid(),
  list: z.object({
    version: z.number().int().min(0),
    members: z.array(Identity).max(100),
    tracks: z
      .array(
        z.object({
          identity: Identity,
          name: z.enum(["mic", "camera", "screen"]),
          gen: z.number().int().min(0),
          muted: z.boolean(),
          layers: z.array(Layer).max(3),
        }),
      )
      .max(300),
    marks: z.record(Identity, CallMarks).optional(),
  }),
});

const Speech = z
  .object({
    id: z.uuid().openapi({ description: "The usage row's own id: the same event twice writes one row." }),
    type: z.literal("speech"),
    callId: z.uuid(),
    agentId: z.uuid(),
    provider: z.string().regex(/^[a-z0-9-]{1,40}$/),
    model: z.string().regex(/^[A-Za-z0-9._:-]{1,80}$/),
    characters: z.number().int().min(0).max(10_000_000),
    costNanoUsd: z.number().int().min(0).max(1_000_000_000_000),
  })
  .openapi({
    description:
      "What an agent's speech cost on a hosted voice: characters spoken at the service's price, recorded as a voice usage row.",
  });

export const VoiceEventSchema = z
  .union([
    z.discriminatedUnion("type", [
      Participant,
      AgentState,
      Activity,
      Utterances,
      TranscriptClosed,
      RoomFinished,
      Speech,
    ]),
    Media,
    MediaList,
    Recording,
  ])
  .openapi("VoiceEvent");

export const VoiceRecordingUpload = z
  .object({ size: z.number().int().min(1).max(5_000_000_000), contentType: z.literal("video/mp4") })
  .openapi("VoiceRecordingUpload");

export const VoiceRecordingUploadUrl = z
  .object({
    url: z.string().max(8000),
    method: z.literal("PUT"),
    headers: z.record(z.string(), z.string()).openapi({ description: "Send these headers as they are." }),
    expiresAt: Iso,
  })
  .openapi("VoiceRecordingUploadUrl");

const AgentIdentity = z.string().regex(/^a:[A-Za-z0-9_-]{1,64}$/);
const Face = z.discriminatedUnion("k", [
  z.object({ k: z.literal("gaze"), to: z.string().max(70).nullable() }),
  z.object({ k: z.literal("nod"), amp: z.number().min(-1).max(1) }),
  z.object({ k: z.literal("speak"), p: z.enum(["pre", "start", "end"]) }),
  z.object({ k: z.literal("expr"), e: z.literal("happy"), ms: z.number().min(0).max(60_000) }),
  z.object({ k: z.literal("react"), r: z.string().regex(/^[a-z0-9_-]{1,32}$/) }),
  z.object({ k: z.literal("walk"), to: AgentIdentity.nullable(), at: z.number().int().positive() }).openapi({
    description:
      "It walks over to another agent's desk in their shared office from `at` (ms since the epoch), or, `to` null, starts back to its own.",
  }),
]);
const Caption = z.object({
  id: z.string().min(1).max(128),
  speaker: Identity,
  text: z.string().max(2000),
  final: z.boolean(),
  lang: z.string().max(16).nullable(),
});
const RoomEvent = z.discriminatedUnion("kind", [
  z.object({ from: AgentIdentity, kind: z.literal("face"), face: Face }),
  z.object({ from: AgentIdentity, kind: z.literal("caption"), caption: Caption }),
  z.object({
    from: AgentIdentity,
    kind: z.literal("activity"),
    activity: z.enum(["listening", "addressed", "thinking", "working", "speaking"]),
  }),
]);

export const VoiceRoom = z.object({ callId: z.uuid(), events: z.array(RoomEvent).min(1).max(50) }).openapi("VoiceRoom");

export const VoiceEvents = z.object({ events: z.array(VoiceEventSchema).max(200) }).openapi("VoiceEvents");

export const VoiceOk = z.object({ ok: z.literal(true) }).openapi("VoiceOk");

export const VoiceContext = z
  .object({
    call: z.object({
      orgId: z.uuid(),
      channelId: z.uuid(),
      kind: z.enum(["dm", "channel"]),
      title: z.string().max(200),
      recording: z.boolean().openapi({ description: "The call is being filmed now; everyone in it was told." }),
    }),
    agent: z.object({
      name: z.string().max(200),
      role: z.string().max(500),
      persona: z.string().max(20_000),
      computer: z.boolean().openapi({ description: "It has a computer whose screen it may show in the call." }),
      camera: z
        .object({ scene: z.string().max(64), name: z.string().max(200), line: z.string().max(500) })
        .optional()
        .openapi({ description: "The room its camera shows in the call: its id, name and one line of what it shows." }),
      officeWith: z.array(z.string().max(80)).max(2).optional().openapi({
        description:
          "What links it to other agents in a shared office on camera: another agent of the call with one in common sits there with it, when both rooms are offices.",
      }),
    }),
    org: z.object({ name: z.string().max(200), context: z.string().max(20_000) }),
    cameraRooms: z
      .array(
        z.object({
          id: z.string().max(64),
          name: z.string().max(200),
          line: z.string().max(500),
          office: z.boolean().optional().openapi({ description: "An office, which agents may share on camera." }),
        }),
      )
      .max(200)
      .optional()
      .openapi({ description: "Every room an agent's camera can show, for it to move to one when asked in the call." }),
    roster: z
      .array(z.object({ identity: Identity, name: z.string().max(200), kind: z.enum(["person", "agent"]) }))
      .max(200),
    /** The workspace's people and agents, those in the call first: what the hearing leans toward. */
    names: z.array(z.string().max(200)).max(200),
    recentChat: z.array(z.object({ identity: Identity, text: z.string().max(4000), at: Iso })).max(20),
  })
  .openapi("VoiceContext");

/** About 2 MB of picture: a screen at 1280 px wide, compressed. */
const SCREEN_CHARS = 2_800_000;

const Screen = z
  .object({
    speaker: z.string().regex(/^u:[A-Za-z0-9_-]{1,64}$/),
    mediaType: z.enum(["image/png", "image/jpeg"]),
    data: z.base64().max(SCREEN_CHARS),
  })
  .openapi("VoiceScreen", {
    description:
      "The latest picture of the screen a person (`speaker`) shares in the call, base64. A spoken answer sees it and keeps nothing; handed-over work keeps it as a file only when it is the speaker's own.",
  });

export const VoiceReply = z
  .object({
    callId: z.uuid(),
    agentId: z.uuid(),
    system: z.string().max(40_000),
    messages: z
      .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(8000) }))
      .min(1)
      .max(40),
    notes: z.string().max(8000).optional(),
    maxTokens: z.number().int().min(1).max(300),
    screen: Screen.optional(),
    speaker: z
      .string()
      .regex(/^u:[A-Za-z0-9_-]{1,64}$/)
      .optional()
      .openapi({ description: "The person whose turn this answers: the turn's date and time are in their zone." }),
  })
  .openapi("VoiceReply");

export const VoiceHandoff = z
  .object({
    callId: z.uuid(),
    agentId: z.uuid(),
    speaker: z.string().regex(/^u:[A-Za-z0-9_-]{1,64}$/),
    text: z.string().min(1).max(4000).openapi({ description: "What the person said." }),
    task: z.string().max(1000).optional().openapi({ description: "What the voice took it to mean, in one sentence." }),
    screen: Screen.optional(),
  })
  .openapi("VoiceHandoff");

export const VoiceChat = z
  .object({ callId: z.uuid(), agentId: z.uuid(), text: z.string().min(1).max(4000) })
  .openapi("VoiceChat");

export const VoiceControl = z
  .object({
    callId: z.uuid(),
    agentId: z.uuid(),
    speaker: z
      .string()
      .regex(/^u:[A-Za-z0-9_-]{1,64}$/)
      .openapi({ description: "The person who asked: the control moves as them, with their permissions." }),
    action: z.enum(["record", "stop_recording", "invite"]),
    name: z.string().min(1).max(200).optional().openapi({ description: "`invite`: whom, as said aloud." }),
  })
  .openapi("VoiceControl");

export const VoicePosted = z.object({ messageId: z.uuid() }).openapi("VoicePosted");

const Name = z.string().max(200);

export const VoiceWho = z
  .object({
    callId: z.uuid(),
    agentId: z.uuid().openapi({ description: "The agent the service expects to answer: the usage row's agent." }),
    speaker: Name,
    turn: z.string().min(1).max(2000),
    recent: z
      .array(z.object({ from: Name, text: z.string().max(1000) }))
      .max(8)
      .openapi({ description: "What was said before the turn, oldest first." }),
    agents: z
      .array(
        z.object({
          agentId: z.uuid(),
          name: Name,
          role: z.string().max(300),
        }),
      )
      .min(1)
      .max(12)
      .openapi({ description: "The agents in the call, in the order they joined." }),
    people: z.array(Name).max(50),
    possiblySaid: Name.optional().openapi({
      description: "The agent whose name was heard in the turn, misheard or not: a hint for the judge.",
    }),
  })
  .openapi("VoiceWho");

export const VoiceWhoAnswer = z
  .object({
    answer: z.array(z.uuid()).openapi({ description: "The agents that answer, in order; empty: nobody." }),
    reason: z.string(),
  })
  .openapi("VoiceWhoAnswer");
