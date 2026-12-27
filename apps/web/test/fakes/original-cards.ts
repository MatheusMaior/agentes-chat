import type { Message, ReplyRef } from "@agenteschat/client";
import { quoteLines } from "@agenteschat/client/lib/quotes";
import { ADA_ID, ATLAS_ID, ENG_ID, type FakeState, NOW } from "../fake-api";

const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

/** The id a message sent `minutes` ago has: a UUIDv7, whose first 12 digits are its time. */
export function idAt(minutes: number, n = 0): string {
  const ms = at(minutes).getTime().toString(16).padStart(12, "0");
  return `${ms.slice(0, 8)}-${ms.slice(8)}-7000-8000-${n.toString(16).padStart(12, "0")}`;
}

const ADA = { type: "agent", id: ADA_ID } as const;
const ATLAS = { type: "agent", id: ATLAS_ID } as const;
const JOAO = { type: "person", id: "u-joao" } as const;
const ME = { type: "person", id: "u-walter" } as const;
/** Someone who left: nobody the directory knows. */
const LEFT = { type: "person", id: null } as const;

const said = (minutes: number, author: Message["author"], body: string, meta: Record<string, unknown> = {}): Message =>
  ({
    id: idAt(minutes),
    channelId: ENG_ID,
    threadId: null,
    author,
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: at(minutes).toISOString(),
    meta,
  }) as Message;

const to = (messageId: string, author: ReplyRef["author"], authorName: string, excerpt: string, more: object = {}) => ({
  replyTo: { messageId, threadId: null, author, authorName, excerpt, ...more },
});
const passage = (
  messageId: string,
  author: ReplyRef["author"],
  authorName: string,
  text: string,
  more: object = {},
) => ({
  text,
  source: { kind: "message", messageId, threadId: null, author, authorName, ...more },
});

export const ORIGINAL = idAt(90);
export const PLAN = idAt(80);
const CAUSE = "The 401 is the clock: the token's expiry is in seconds and we compare it with milliseconds.";
const ORDER =
  "First the staging server, with the old key still valid, so nobody signed in is signed out. Then production in two halves, ten minutes apart, watching the error rate of each half before the next one goes.";
const NUMBERS =
  "Ask support for yesterday's numbers.\n\nWithout them we can't tell the clients how many were affected.";

export const CARD = {
  reply: idAt(60),
  mine: idAt(59),
  gone: idAt(58),
  quotes: idAt(50),
  mineQuotes: idAt(49),
  passageGone: idAt(48),
  passageEdited: idAt(47),
  unmatched: idAt(46),
  file: idAt(40),
  voice: idAt(39),
  gif: idAt(38),
  sticker: idAt(37),
  left: idAt(30),
  longWord: idAt(29),
  rightToLeft: idAt(28),
  outside: idAt(27),
} as const;

/** #eng with every message that answers or quotes another one. */
export function withOriginalCards(state: FakeState): FakeState {
  state.approvals = [];
  state.messages = [
    said(90, ADA, CAUSE),
    said(80, ATLAS, `${ORDER}\n\n${NUMBERS}`),
    said(60, JOAO, "Can you fix it today?", to(ORIGINAL, ADA, "Ada", CAUSE)),
    said(59, ME, "Yes, both halves before lunch.", to(PLAN, ATLAS, "Atlas", `${ORDER.slice(0, 198)}…`)),
    said(58, JOAO, "Never mind, I found it.", to(idAt(95), LEFT, "", "", { deleted: true })),
    said(50, JOAO, `${quoteLines(ORDER)}\nTen minutes is short.\n\n${quoteLines(NUMBERS)}\nI'll **ask** them.`, {
      quotes: [passage(PLAN, ATLAS, "Atlas", ORDER), passage(PLAN, ATLAS, "Atlas", NUMBERS)],
    }),
    said(49, ME, `Agreed.\n\n${quoteLines("Ten minutes is short.")}\nLet's say twenty.`, {
      quotes: [passage(idAt(50), JOAO, "João", "Ten minutes is short.")],
    }),
    said(48, JOAO, `${quoteLines("The key is in the shared note.")}\nWhich note?`, {
      quotes: [passage(idAt(94), JOAO, "João", "The key is in the shared note.", { deleted: true })],
    }),
    said(47, ME, `${quoteLines("We ship on Thursday.")}\nIs it still Thursday?`, {
      quotes: [passage(ORIGINAL, ADA, "Ada", "We ship on Thursday.", { editedSince: true })],
    }),
    said(46, JOAO, "> Something I read elsewhere.\nWorth a look.", {
      quotes: [passage(ORIGINAL, ADA, "Ada", "Other words")],
    }),
    said(40, JOAO, "This one is the final version.", to(ORIGINAL, JOAO, "João", "kitchen-plan-second-floor.png")),
    said(39, ME, "Heard it, thanks.", to(ORIGINAL, JOAO, "João", "", { mediaKind: "voice" })),
    said(38, JOAO, "Ha!", to(ORIGINAL, ME, "Walter", "", { mediaKind: "gif" })),
    said(37, ME, "Same here.", to(ORIGINAL, ADA, "Ada", "", { mediaKind: "sticker" })),
    said(30, JOAO, "Who has their notes?", to(ORIGINAL, LEFT, "Aleksandra Wiśniewska-Kowalczyk", "I can't.")),
    said(29, ME, "Opening it now.", {
      ...to(
        ORIGINAL,
        LEFT,
        "Donaudampfschifffahrtsgesellschaftskapitänsmütze",
        `https://preview.example.com/${"yearly-plan-".repeat(14)}`,
      ),
    }),
    said(
      28,
      JOAO,
      "شكرا",
      to(ORIGINAL, LEFT, "فاطمة الزهراء", "الاجتماع يوم الاثنين الساعة العاشرة، ونحتاج إلى الأرقام قبل ذلك."),
    ),
    said(27, ME, "Send it to Bea, please.", {
      outsideContext: [
        {
          kind: "quoted",
          author: "@someone_else",
          text: "Our launch is on Friday, and the page is already up for whoever wants to read it before.",
          url: "https://social.example.com/someone_else/status/900",
        },
      ],
    }),
  ];
  return state;
}
