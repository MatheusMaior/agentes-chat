import { MEETING_BRIEF_CHARS, MEETING_FILES, UTTERANCE_MARKS } from "@agenteschat/engine";
import { z } from "@hono/zod-openapi";
import { CallMarks, CallPace } from "../routes/app/call-schemas";
import { MEETING_REASONS, MEETING_STATES } from "../routes/app/meetings";

const Id = z.string().min(1).max(64);
const Iso = z.string().max(40);
const Identity = z
  .string()
  .regex(/^[ua]:[A-Za-z0-9_-]{1,64}$/)
  .openapi({ description: "`u:<userId>` for a person, `a:<agentId>` for an agent." });
/** Someone in an outside meeting, by their tile on its page. */
const Tile = z
  .string()
  .regex(/^p[0-9]{1,4}$/)
  .openapi({
    description:
      "In an outside meeting, whose tile was lit as this was said (`seat_people`'s `key`). Left out when it isn't known: this server decides who that is and what they may have. Ignored in any other call.",
  });
const TileName = z.string().max(80);

/** A person who spoke in the call. */
const Speaker = z.string().regex(/^u:[A-Za-z0-9_-]{1,64}$/);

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
  reason: z.string().max(40).optional().openapi({
    description: "Why it left. `asked_to_leave`: someone in the call told it to go, which ends an outside meeting.",
  }),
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
    screenAsked: z.boolean().optional().openapi({
      description:
        "An agent's screen is on, or off, because someone asked: on, it stays when its work ends, even if that work had opened it; off, its work doesn't turn it on again until someone asks for it.",
    }),
  })
  .openapi({ description: "What someone's microphone, camera and shared screen do now (an agent's, from its seat)." });
const Activity = z.object({ id: Id, type: z.literal("activity"), callId: z.uuid(), at: Iso });
/** How a line was spoken and carried, for the logs only: numbers and short names, never words. */
const LineStats = z
  .record(z.string().max(40), z.union([z.number(), z.string().max(80), z.null()]))
  .refine((r) => Object.keys(r).length <= 30, { message: "at most 30 numbers" })
  .openapi({
    description:
      "How the line was spoken and carried, logged by core with the call: an agent's voice, model, first audio and playout gaps; the media path's packets, loss, jitter and round trip.",
  });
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
        mark: z.enum(UTTERANCE_MARKS).optional().openapi({
          description:
            "`cut`: an agent's line cut short by someone talking (its text is what played); `hand`, `hand_down`: a raised hand going up or down (no text).",
        }),
        stats: LineStats.optional(),
        by: Tile.optional(),
        name: TileName.optional().openapi({
          description: "In an outside meeting, the speaker as its page names them.",
        }),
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

const Seat = z
  .object({
    id: Id,
    type: z.literal("seat"),
    callId: z.uuid(),
    seatId: z.uuid(),
    state: z.enum(MEETING_STATES),
    reason: z.enum(MEETING_REASONS).optional(),
    at: Iso,
  })
  .refine((e) => (e.state === "ended") === (e.reason !== undefined), {
    message: "`ended`, and only it, needs `reason`",
  })
  .openapi({
    description:
      "A guest in an outside meeting (`seatId`): `waiting` to be let in, `in` it, or `ended` with why. A state never goes back.",
  });
const SeatSpeakers = z
  .object({
    id: Id,
    type: z.literal("seat_speakers"),
    callId: z.uuid(),
    seatId: z.uuid(),
    items: z.array(z.object({ at: Iso, name: z.string().max(80) })).max(200),
  })
  .openapi({
    description: "Accepted and not kept: `seat_people` and each line's `by` say who speaks.",
  });
const SeatAsk = z
  .object({
    id: Id,
    type: z.literal("seat_ask"),
    callId: z.uuid(),
    seatId: z.uuid(),
    text: z.string().max(500),
    at: Iso,
  })
  .openapi({
    description: "Accepted and not kept: what is asked there is handed over (`/handoff`) with who asked.",
  });
const SeatPeople = z
  .object({
    id: Id,
    type: z.literal("seat_people"),
    callId: z.uuid(),
    seatId: z.uuid(),
    total: z.number().int().min(0).max(1000).openapi({
      description: "How many people are in besides the agent. Above the list: some of them aren't seen.",
    }),
    fresh: z.literal(true).optional().openapi({
      description:
        "No key here was ever another tile's, and a line with two voices in it has no `by`. Left out: this server takes nobody there for a member, whatever they say.",
    }),
    items: z
      .array(
        z.object({
          key: Tile,
          name: TileName,
          session: z.number().int().min(0).max(999_999_999).optional().openapi({
            description:
              "On Google Meet, the number the tile's own id ends in (`spaces/{space}/devices/{number}`): Google says whose account is behind it. Left out when its id isn't so: that tile is nobody's.",
          }),
        }),
      )
      .max(200),
  })
  .openapi({ description: "Everyone the meeting's page shows, whole, each time it changes." });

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
    Seat,
    SeatSpeakers,
    SeatAsk,
    SeatPeople,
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
      screen: z.boolean().openapi({
        description:
          "Its browser runs on its desktop, which its tile shows: what it does on its computer can show in the call.",
      }),
      camera: z
        .object({ scene: z.string().max(64), name: z.string().max(200), line: z.string().max(500) })
        .optional()
        .openapi({ description: "The room its camera shows in the call: its id, name and one line of what it shows." }),
      officeWith: z.array(z.string().max(80)).max(2).optional().openapi({
        description:
          "What links it to other agents in a shared office on camera: another agent of the call with one in common sits there with it, when both rooms are offices.",
      }),
      workWaits: z
        .object({ on: z.enum(["plan", "budget", "computer", "provider", "ai"]), until: Iso.optional() })
        .optional()
        .openapi({
          description:
            "Work asked of it in this call can't go on now: its plan's limit, its budget, its computer, its AI provider, or having no AI until someone puts right what the chat shows (`ai`), and when that ends, when known. Absent when none waits. The notes of each spoken answer (`/reply`) say it as it is then.",
        }),
      gender: z.string().max(200).optional().openapi({
        description: "In an outside meeting, how the agent speaks of itself in languages with grammatical gender.",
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
    hearingNames: z.array(z.string().max(200)).max(200).optional().openapi({
      description:
        "In an outside meeting, what the hearing leans toward: the workspace's people, agents and services. Never put in a prompt nor said there.",
    }),
    recentChat: z.array(z.object({ identity: Identity, text: z.string().max(4000), at: Iso })).max(20),
    outside: z
      .object({
        sender: z.string().max(200).openapi({ description: "The first name of who sent it; empty: gone since." }),
        language: z.string().max(16),
        brief: z.string().max(MEETING_BRIEF_CHARS),
        files: z.array(z.object({ title: z.string().max(200), text: z.string().max(20_000) })).max(MEETING_FILES),
      })
      .optional()
      .openapi({
        description:
          "The call is a meeting with people from outside: every field about the workspace is empty, and anyone there may ask for what is here. What a member of the workspace may have is added by `/reply` itself, on their turn alone.",
      }),
  })
  .openapi("VoiceContext");

/** About 2 MB of picture: a screen at 1280 px wide, compressed. */
const SCREEN_CHARS = 2_800_000;

const Screen = z
  .object({
    speaker: z.string().regex(/^u:[A-Za-z0-9_-]{1,64}$/),
    mediaType: z.enum(["image/png", "image/jpeg"]),
    data: z.base64().max(SCREEN_CHARS),
    name: TileName.optional().openapi({
      description: "In an outside meeting, whose it is as its page names them.",
    }),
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
    camera: Screen.optional().openapi({
      description: "The speaker's camera as they started speaking, while it is on: the answer to them sees it.",
    }),
    speaker: z
      .string()
      .regex(/^u:[A-Za-z0-9_-]{1,64}$/)
      .optional()
      .openapi({
        description:
          "The person whose turn this answers: the turn's date and time are in their zone. In an outside meeting, left out for a line of the meeting's own chat, and only for one: nobody is asked to say that again.",
      }),
    by: Tile.optional(),
    memberNotes: z.string().max(8000).optional().openapi({
      description:
        "In an outside meeting, the notes only a member of the workspace may have (their work, answers not said yet): read when the turn is one's, else dropped.",
    }),
    lang: z.string().max(20).optional().openapi({
      description:
        "The language the call is in (`pt`, `en`), for the line an agent says when its AI can't answer. Without it, the speaker's.",
    }),
  })
  .openapi("VoiceReply");

export const VoiceWarm = z
  .object({
    callId: z.uuid(),
    agentId: z.uuid(),
    system: z.string().max(40_000).default("").openapi({ description: "As in its answers." }),
    own: z.string().max(40_000).optional().openapi({
      description: "The agent's own prompt, the first of its answers' messages. Left out in an outside meeting.",
    }),
    end: z.boolean().optional().openapi({ description: "The agent left the call: what was made ready is closed." }),
  })
  .openapi("VoiceWarm");

export const VoiceHandoff = z
  .object({
    callId: z.uuid(),
    agentId: z.uuid(),
    speaker: z.string().regex(/^u:[A-Za-z0-9_-]{1,64}$/),
    text: z.string().min(1).max(4000).openapi({ description: "What the person said." }),
    task: z.string().max(1000).optional().openapi({ description: "What the voice took it to mean, in one sentence." }),
    screen: Screen.optional(),
    by: Tile.optional(),
  })
  .openapi("VoiceHandoff");

export const VoiceChat = z
  .object({
    callId: z.uuid(),
    agentId: z.uuid(),
    text: z.string().min(1).max(4000),
    speaker: Speaker.optional().openapi({
      description: "Whom it is for: a guest reads it in their own conversation with the agent. Absent: the call's.",
    }),
  })
  .openapi("VoiceChat");

export const VoiceControl = z
  .object({
    callId: z.uuid(),
    agentId: z.uuid(),
    speaker: Speaker.openapi({
      description: "The person who asked: the control moves as them, with their permissions.",
    }),
    action: z.enum(["record", "stop_recording", "invite", "stop_work", "show", "pace"]).openapi({
      description:
        "`stop_work`: what the agent does for this call, asked by them (or by anyone, when they may stop it). `show`: the agent's own screen, on an outside meeting's shared window. `pace`: keep the agent's `pace` for every call, never from an outside meeting.",
    }),
    by: Tile.optional(),
    name: z.string().min(1).max(200).optional().openapi({ description: "`invite`: whom, as said aloud." }),
    pace: CallPace.optional().openapi({ description: "`pace`: how fast the agent speaks from now on." }),
  })
  .refine((v) => v.action !== "pace" || v.pace, { path: ["pace"], message: "Needed for `pace`" })
  .openapi("VoiceControl");

/** `pace` alone answers this: whether who asked may change the agent, so it was saved. */
export const VoiceKept = z.object({ kept: z.boolean() }).openapi("VoiceKept");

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
    aside: z.boolean().optional().openapi({
      description:
        "True: the turn keeps the agents out (told to stop, or people talking among themselves). Nobody answers it, and the service holds no agent answers until one is called by name.",
    }),
    reason: z.string(),
  })
  .openapi("VoiceWhoAnswer");
