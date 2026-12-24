import {
  type AgentProposalCard,
  type Approval,
  type BrowserHandoff,
  browserHandoffOf,
  handoffIsMine,
  handoffScreen,
  type LiveConsult,
  type LiveRun,
  type Message,
  type SecretRequest,
  useApprovals,
  useBrowserHandoff,
  useCardProposals,
  useChatApprovalCard,
} from "@agenteschat/client";
import { agentProposalOf, proposalStatus } from "@agenteschat/client/lib/action-cards";
import { questionWaitsOn } from "@agenteschat/client/lib/agent-questions";
import { askKindWords } from "@agenteschat/client/lib/approval-words";
import { useWaitOrigin, useWaitSelection } from "@agenteschat/client/lib/conversation-waits";
import { can } from "@agenteschat/client/lib/permissions";
import { changeAskWhat, proposerOf } from "@agenteschat/client/lib/proposals";
import { secretLabel } from "@agenteschat/client/lib/secret-requests";
import type { ConversationWait } from "@agenteschat/client/lib/waiting";
import type { TFunction } from "i18next";
import {
  type ComponentRef,
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Platform,
  Pressable,
  Text as RNText,
  ScrollView,
  type StyleProp,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import Animated, { FadeIn, LayoutAnimationConfig } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import { Dither } from "@/sky/Dither";
import { fromSurface } from "@/sky/math";
import {
  CHROME_MAX_SCALE,
  DECISION_CLEAR,
  DecisionEdges,
  DecisionKeys,
  DecisionRow,
  EventPill,
  EventPillAction,
  EventPillText,
  FADE_OUT,
  Icon,
  IconButton,
  type IconName,
  InfoHint,
  LineIcon,
  MESSAGE_CARD_X,
  motion,
  PressScale,
  Text,
  TOUCH,
  useReducedMotion,
  useTheme,
} from "@/ui";
import { controlRadius } from "@/ui/radius";
import { CHAT_CARD_EDGES, SPACE } from "@/ui/rhythm";
import { rippleOf } from "@/ui/ripple";
import { SparkCheck } from "@/ui/SparkCheck";
import { os } from "@/ui/Text";
import { weightOn, weights } from "@/ui/type-scale";
import { approvalTitleText } from "../approvals/parts";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { ownsIn } from "../shared/owner";
import { showActionSheet } from "../shared/PickerSheet";
import { tapHaptic } from "../shared/parts";
import { AskDockControls, AskStub, useDockedHere, useDockState, useInDock } from "./ask-dock-parts";
import {
  type AskKind,
  type AskStore,
  type AwayAsk,
  approvalMayWait,
  cardShows,
  changeCardsOf,
  type Measurable,
  mayAsk,
  type PendingAsk,
  secretRequestOf,
  timerDelay,
} from "./ask-store";
import { useRowGrows } from "./ClippedMessage";
import { LineStop } from "./LiveRows";
import {
  approvalIdOf,
  askKey,
  askReasonLines,
  askTitleOf,
  askWaitingLine,
  awayAskNotice,
  CHAT_TEXT_MAX_SCALE,
  chatQuietOf,
  chatTitleOf,
  foldsToReceipt,
  lineStops,
  markedParts,
  parseInline,
  questionOf,
  waitingNotice,
  workingEntries,
} from "./logic";
import {
  RowPartContext,
  useCardPlace,
  useCardTop,
  useMessageCardCorners,
  useMessageCardFrame,
  useOwnTop,
  useRowLook,
} from "./look";
import { Spans } from "./MessageSpans";
import { useRowDirectory } from "./row-data";
import { withOpacity } from "./turn";
import { WaitMark } from "./WaitMark";

/**
 * A request in the conversation (an approval, a secret, a question, the person's location, help in the agent's
 * browser or on its computer, a proposal) is one card for all, read like a message: the agent's face and what it asks
 * in words, the agent's own words at the conversation's size, what it asks for under them, quieter, then the decision.
 * Nothing counts down on it (ADR 0273). Decided, the card keeps what was asked and one result line takes the buttons'
 * place (or, for some kinds, it is one quiet pill: `AskDone`). While one waits out of view, the line above the composer
 * says so and takes the person to it. What waits and what shows is kept in `ask-store.ts`.
 */

const AskStoreContext = createContext<AskStore | null>(null);

const ANDROID = Platform.OS === "android";

export function AskStoreProvider({ store, children }: { store: AskStore; children: ReactNode }) {
  return <AskStoreContext.Provider value={store}>{children}</AskStoreContext.Provider>;
}

/** The conversation's requests (null outside a conversation: a card elsewhere reports nothing). */
export const useAskStore = () => useContext(AskStoreContext);

/**
 * How a card or a pill comes in where it loads on its own (a mission's page, an agent's screen): it fades in. In a
 * conversation it never does: the list mounts its rows again as they scroll back into view, and a new row already
 * rises in once when it arrives (`ChatScreen`'s fresh rows), so a fade of its own replayed on every scroll.
 */
const CARD_IN = FadeIn.duration(300);
const PILL_IN = FadeIn.duration(160);
/** What a card or a pill shows later, on screen (its details opened, how it ended): it fades in where it stands. */
const PART_IN = FadeIn.duration(220);
/*
 * A card deciding (as the web's `useMorph`): its buttons fade out where they were and how it ended fades in 70ms later.
 * Its height doesn't glide: the list sizes the row.
 */
const ANSWER_IN = FadeIn.duration(motion.base).delay(70);

/** The entrance of a card or a pill: none in a conversation (see `CARD_IN`) or with reduced motion. */
function useEntrance(entering: typeof CARD_IN) {
  const reduced = useReducedMotion();
  const inConversation = useAskStore() !== null;
  return reduced || inConversation ? undefined : entering;
}

/** The first request waiting out of view, redrawn only when that changes. */
export function useAwayAsk(store: AskStore): AwayAsk | null {
  return useSyncExternalStore(store.subscribe, store.getAway, store.getAway);
}

/** Whether `at` has passed, turning true right at that moment: one timer to it, no polling. */
export function useExpired(at: string | null | undefined): boolean {
  const ms = at ? Date.parse(at) : Number.NaN;
  const [now, setNow] = useState(Date.now);
  const expired = Number.isFinite(ms) && now >= ms;
  useEffect(() => {
    if (!Number.isFinite(ms) || expired) return;
    let timer: ReturnType<typeof setTimeout>;
    // A time farther away than a timer reaches is waited for in steps.
    const wait = () => {
      timer = setTimeout(() => (Date.now() >= ms ? setNow(Date.now()) : wait()), timerDelay(ms, Date.now()));
    };
    wait();
    return () => clearTimeout(timer);
  }, [ms, expired]);
  return expired;
}

// ── Which requests wait here ─────────────────────────────────────────────────

/**
 * Reads which of the conversation's requests wait on the person, from every loaded message (not only the
 * rows on screen, which the list unmounts as they scroll away), with the same queries the cards use. The scan
 * reads keys only; a message's probe draws again only when the message or its place changes, not on every
 * word an agent streams.
 */
export function AskProbes({ messages }: { messages: Message[] }) {
  const asking = useMemo(() => messages.flatMap((m, order) => (mayAsk(m) ? [{ m, order }] : [])), [messages]);
  return (
    <>
      {asking.map(({ m, order }) => (
        <AskProbe key={m.id} message={m} order={order} />
      ))}
    </>
  );
}

const AskProbe = memo(function AskProbe({ message: m, order }: { message: Message; order: number }) {
  const meId = useMeId();
  const approvalId = approvalIdOf(m.meta);
  const question = questionOf(m.meta);
  const secret = secretRequestOf(m.meta);
  const handoff = browserHandoffOf(m.meta);
  const proposal = agentProposalOf(m.meta);
  const asked: PendingAsk | null =
    question?.status === "open" && questionWaitsOn(question, meId)
      ? {
          id: question.id,
          kind: question.kind === "location" ? "location" : "question",
          agentId: question.agentId,
          what: question.text,
          messageId: m.id,
          order,
        }
      : null;
  return (
    <>
      {approvalId ? <ApprovalProbe id={approvalId} messageId={m.id} askedAt={m.createdAt} order={order} /> : null}
      {question ? <Report id={question.id} ask={asked} /> : null}
      {secret ? <SecretProbe request={secret} messageId={m.id} order={order} /> : null}
      {/* The card's own copy says when a request ended (the server keeps it, and live events patch it): only an
          open one is asked about. */}
      {handoff?.status === "pending" ? (
        <HandoffProbe id={handoff.id} fallback={handoff} messageId={m.id} order={order} />
      ) : null}
      {proposal && m.author.id ? (
        <ProposalProbe card={proposal} agentId={m.author.id} messageId={m.id} order={order} />
      ) : null}
      {changeCardsOf(m.meta).map((ids) => (
        <ChangeProbe key={ids.join(",")} ids={ids} messageId={m.id} order={order} />
      ))}
    </>
  );
});

/** Puts the request in the store while it waits on the person; takes it out when it doesn't (or unmounts). */
function Report({ id, ask }: { id: string; ask: PendingAsk | null }) {
  const store = useAskStore();
  const key = ask ? `${ask.kind}|${ask.agentId}|${ask.what}|${ask.messageId}|${ask.order}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the request's fields
  useEffect(() => {
    if (!store) return;
    if (ask) store.put(ask);
    else store.drop(id);
  }, [store, id, key]);
  useEffect(() => () => store?.drop(id), [store, id]);
  return null;
}

/**
 * An approval expires in a day, so an older message's own can't wait any more and isn't read, unless the list holds a
 * request that joined its card later and still waits.
 */
function ApprovalProbe({ askedAt, ...card }: { id: string; messageId: string; askedAt: string; order: number }) {
  const known = useApprovals(useOrgId()).data;
  const joined = known?.some((a) => a.messageId === card.messageId && a.status === "pending");
  return joined || approvalMayWait(askedAt, Date.now()) ? <ApprovalCardProbe {...card} /> : null;
}

/** Every request on the card: one decided leaves the others waiting. */
function ApprovalCardProbe({ id, messageId, order }: { id: string; messageId: string; order: number }) {
  const { items } = useChatApprovalCard(useOrgId(), id, messageId);
  return items.map((a) => <ApprovalItemProbe key={a.id} approval={a} messageId={messageId} order={order} />);
}

function ApprovalItemProbe({
  approval: a,
  messageId,
  order,
}: {
  approval: Approval;
  messageId: string;
  order: number;
}) {
  const { t } = useTranslation();
  const expired = useExpired(a.expiresAt);
  const ask =
    a.status === "pending" && a.canDecide && !expired
      ? { id: a.id, kind: "approval" as const, agentId: a.agentId, what: approvalTitleText(t, a), messageId, order }
      : null;
  return <Report id={a.id} ask={ask} />;
}

function SecretProbe({ request: s, messageId, order }: { request: SecretRequest; messageId: string; order: number }) {
  const { t } = useTranslation();
  const meId = useMeId();
  const dir = useDirectory();
  const expired = useExpired(s.expiresAt);
  const waits = s.status === "pending" && !expired && s.requestedForUserId === meId;
  const agent = dir.anyAgent(s.agentId)?.name ?? t("channel.unknownAgent");
  const what = secretLabel(t, s, agent);
  const ask = waits ? { id: s.id, kind: "secret" as const, agentId: s.agentId, what, messageId, order } : null;
  return <Report id={s.id} ask={ask} />;
}

function HandoffProbe({
  id,
  fallback,
  messageId,
  order,
}: {
  id: string;
  fallback: BrowserHandoff;
  messageId: string;
  order: number;
}) {
  const { orgId, org } = useOrg();
  const meId = useMeId();
  const dir = useDirectory();
  const h = useBrowserHandoff(orgId, id).data ?? fallback;
  const expired = useExpired(h.expiresAt);
  // The same rule as its card (`HandoffCard`): by ids, never by a name that may not have loaded. One who holds the
  // role that answers for it helps as its owner (ADR 0085, addendum of 2026-11-21).
  const agent = dir.agentById.get(h.agentId);
  const owner = ownsIn(dir.memberById, meId, agent) ? meId : agent?.ownerUserId;
  const mine = meId !== null && handoffIsMine(h, meId, owner, org);
  const ask =
    h.status === "pending" && h.kind === "ask" && !expired && mine
      ? {
          id,
          kind: handoffScreen(h) === "desktop" ? ("desktop" as const) : ("browser" as const),
          agentId: h.agentId,
          what: h.instructions,
          messageId,
          order,
        }
      : null;
  return <Report id={id} ask={ask} />;
}

/** An agent's proposal of a new agent: who may create agents decides it until it expires. */
function ProposalProbe({
  card,
  agentId,
  messageId,
  order,
}: {
  card: AgentProposalCard;
  agentId: string;
  messageId: string;
  order: number;
}) {
  const { org } = useOrg();
  const expired = useExpired(card.expiresAt);
  const ask =
    !expired && proposalStatus(card) === "open" && can(org, "create_agents")
      ? { id: messageId, kind: "agent" as const, agentId, what: card.params.draft.name, messageId, order }
      : null;
  return <Report id={messageId} ask={ask} />;
}

/**
 * A card of changes that asks the person to make the rows theirs to make (ADR 0092, amendment of 2026-12-08): one
 * request, by its first such row (the id its question registers), what it changes as what it asks.
 */
function ChangeProbe({ ids, messageId, order }: { ids: string[]; messageId: string; order: number }) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const dir = useDirectory();
  const asking = useCardProposals(orgId, ids).filter((p) => p.applicable);
  const first = asking[0];
  const agentName = (id: string) => dir.anyAgent(id)?.name || t("channel.unknownAgent");
  const what = first ? changeAskWhat(t, i18n.language, asking, agentName, org ?? "") : "";
  // A report per row, so the one that asks is taken back by its own id once it's made.
  return (
    <>
      {ids.map((id) => (
        <Report
          key={id}
          id={id}
          ask={first?.id === id ? { id, kind: "proposal", agentId: proposerOf(first), what, messageId, order } : null}
        />
      ))}
    </>
  );
}

// ── What shows ───────────────────────────────────────────────────────────────

/** What the conversation tells the requests' watch about its list. */
export interface AskView {
  /** The view the list fills: the band is measured from its frame in the window. */
  frame: () => Measurable | null;
  /** The band inside that frame, from its top and from its bottom (the header, the composer); null until placed. */
  insets: () => { top: number; bottom: number } | null;
  /** Whether the list draws this message's row now: a card it doesn't draw is out of view. */
  drawn: (messageId: string) => boolean;
}

/**
 * While the list moves, how often its waiting requests are measured at most (ms): each look measures the list's frame
 * and every waiting card in the window, and a scroll asks every frame. A few frames apart, the line above the composer
 * still follows a card leaving the screen as it goes.
 */
const ASK_LOOK_MS = 80;

/**
 * Which waiting requests are out of view, for the line above the composer (the web's rule): a request shows while
 * 40 points of its card do, between the floating header and the composer. A look is asked for on a scroll (one every
 * `ASK_LOOK_MS` at most, and one after the last), on layout and when the list's size changes; it measures only the
 * waiting requests' cards, and the store publishes only when the set changes. Nothing runs while no request waits.
 * Returns the call that asks for a look.
 */
export function useAskWatch(store: AskStore, view: AskView): () => void {
  const viewRef = useRef(view);
  viewRef.current = view;
  const frame = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastLook = useRef(0);
  const look = useRef(0);
  const watch = useCallback(() => {
    if (frame.current !== null || timer.current !== null || !store.hasWaiting()) return;
    const lookNow = () => {
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        lastLook.current = Date.now();
        look.current += 1;
        lookAtAsks(store, viewRef.current, look.current, () => look.current);
      });
    };
    // While the list moves, a look at most every `ASK_LOOK_MS`; the last ask always gets one.
    const wait = lastLook.current + ASK_LOOK_MS - Date.now();
    if (wait <= 0) lookNow();
    else
      timer.current = setTimeout(() => {
        timer.current = null;
        lookNow();
      }, wait);
  }, [store]);
  // A request came, or its card was drawn or went.
  useEffect(() => store.watch(watch), [store, watch]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `view.insets` changes when the band's edges move
  useEffect(() => {
    watch();
  }, [watch, view.insets]);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return watch;
}

/** One look at the waiting requests' cards against the list's band; a newer look drops an older one's answers. */
function lookAtAsks(store: AskStore, view: AskView, look: number, latest: () => number) {
  const waiting = store.waiting();
  const insets = view.insets();
  const box = view.frame();
  if (waiting.length === 0 || !insets || !box) return;
  box.measureInWindow((_x, y, _width, height) => {
    if (look !== latest() || !(height > 0)) return;
    const band = { top: y + insets.top, bottom: y + height - insets.bottom };
    const hidden: string[] = [];
    let left = waiting.length;
    const counted = () => {
      left -= 1;
      if (left === 0 && look === latest()) store.setHidden(hidden);
    };
    for (const ask of waiting) {
      const card = store.cardOf(ask.id);
      if (card) {
        card.measureInWindow((_cx, cy, _cw, ch) => {
          if (!cardShows(cy, ch, band)) hidden.push(ask.id);
          counted();
        });
        continue;
      }
      // No card: out of view when the list doesn't draw its row; a row it draws gets its card in a moment.
      if (!view.drawn(ask.messageId)) hidden.push(ask.id);
      counted();
    }
  });
}

// ── The card ─────────────────────────────────────────────────────────────────

export { WaitMark };

/**
 * What a request asks for, under the agent's words and quieter than them (a proposal's draft, the place the agent's
 * screen is): its title in semibold, one muted line, and "See …" opening the rest.
 */
export interface AskWell {
  /**
   * The app or thing it goes through: its mark alone, 20 points, or a face of `ASK_FACE` (no tile inside the card). None where the card's kind
   * already says it: the title and its details then start at the card's edge.
   */
  tile?: ReactNode;
  title: string;
  detail?: string | null;
  /**
   * With no tile, a mark before the detail at the text's size, as a heading's where line (`WhereLine`): a code session's
   * code mark before its project.
   */
  mark?: ReactNode;
  /**
   * "Ver o e-mail" / "Ver detalhes" / "Ver a mudança" / "Ver a tela" and what it opens; `open` and `onToggle` when its
   * owner keeps that state (a run of approvals, open still once its card reshapes).
   */
  more?: { label: string; content: ReactNode; open?: boolean; onToggle?: () => void } | null;
}

/**
 * What a request is about, under the agent's words (ADR 0273): the action or the thing as its title in semibold and,
 * under it, where it acts, only what the title doesn't already say ("acme/loja").
 */
export interface AskHeading {
  title: string;
  /** Null where there is nothing more to say (the app's own tools go through nothing else). */
  where?: string | null;
  /**
   * The service it goes through, before `where`: its mark alone, `WHERE_MARK` points (no tile, never a plate inside
   * the card); none for the app's own tools.
   */
  mark?: ReactNode;
}

/** A service's mark on a card's line of where it acts: the size of its footnote's letters. */
export const WHERE_MARK = 14;

/**
 * A request card's first line in words: what it asks of this person (`mine`) or of someone ("Asks for your approval",
 * "Asks for approval"), and once decided what it asked ("Asked for your location", `ask.kindDone`). A kind
 * with no past of its own (a first task) keeps its words, said to no one.
 */
function askWords(t: TFunction, kind: AskKind, mine: boolean, ended: boolean): string {
  if (!ended) return askKindWords(t, kind, mine);
  const done = mine ? [`ask.kindDone.${kind}`] : [`ask.kindDoneOther.${kind}`, `ask.kindDone.${kind}`];
  return (t as unknown as (keys: string[]) => string)([...done, `ask.kindOther.${kind}`, `ask.kind.${kind}`]);
}

/** How a request ended, where its decision was: the card keeps what was asked and says how it ended. */
export interface AskAnswer {
  /** It went through: said in green. */
  done: boolean;
  /** A person refused it: said in red, as every refusal. Neither (canceled, expired): said quietly. */
  refused?: boolean;
  /** How it ended and who did it ("Você respondeu: X", "Aprovado por Ana"); what `markName` wraps reads in bold. */
  words: string;
  /** When it ended, after its words on the result line. */
  time?: string | undefined;
  /** A quiet line under it (when one approved ahead goes out, why it was refused). */
  note?: string | null | undefined;
  /** What can still be done about it (Desfazer, Cancelar): `text` card buttons, so their words start where the line over them does. */
  actions?: ReactNode;
  /** You approved it just now: the check bursts once in the agent's tones (its color). Never on an old card. */
  celebrate?: string | null | undefined;
}

/**
 * The request card, read like one of the agent's messages (ADR 0273, addendum of 2026-12-14, the second round): in a
 * conversation, in four steps down the card. Its title first, the card's one strong type: what it asks for (`heading`:
 * an action, a secret's label), else the agent's words when they are what it asks (a question), else what it is
 * ("Change proposal"), with no mark before it, so it, what is under it and the decision share one edge; at its end on
 * the first line "Details" (`see`) as a chevron. Other approvers have their own line. Under the title, muted, where it acts
 * and the agent's why (in full for a pending approval), or the agent's words in ink for a card that offers a
 * change. Then what to read or fill in (`notice`, `well`, `body`), and the decision last, its main action
 * the one strong button (`DecisionRow`, through `AskButtons`' `request`), 8 from the card's edges. Nothing counts
 * down on it (ADR 0273). In Bolhas the card is the agent's bubble itself, its keys white on the gray; elsewhere a white
 * card with a ring, its keys the plate's gray (`useMessageCardFrame`, `askKey`). In a conversation the card tells it
 * where it is (`id`), for the line above the composer.
 *
 * Away from a conversation (a mission's screen) the agent's face and what it asks in words lead it, then its heading,
 * the agent's words and the rest, with "See …" a line of its own.
 *
 * Decided (`answer`), the card keeps what was asked (its object; a question keeps its question, the
 * callers pass the words that stay as `lead`) and drops what asked for it (the notice, the buttons): one result line
 * takes the buttons' place (`AskResult`), in a conversation as quiet as the lines over it, only its mark in its state's
 * color. What changes on screen (answered, "See …" opened) fades in where it stands; the card's height never animates:
 * in a conversation the list sizes the row, and a frame sliding inside a row it had already resized overlapped the rows
 * under it.
 */
export function AskCard({
  id,
  dockIds,
  kind,
  headless = false,
  kindNote,
  agentId,
  asker,
  waitsFor,
  mine: forMe,
  lead,
  heading,
  notice,
  well,
  body,
  see,
  origin,
  close,
  foot,
  answer,
  receipt,
  marked = Boolean(well?.tile),
  ended: over = false,
}: {
  id: string;
  /**
   * The waiting requests this card answers, when more than its `id` (a card of several approvals): while any is docked
   * over the composer (`AskDock`), its message keeps a stub in the card's place.
   */
  dockIds?: readonly string[];
  kind: AskKind;
  /**
   * No title of its own: its words already say what happened (an applied invite card's "Invitations sent to …"). A
   * heading still titles it.
   */
  headless?: boolean;
  /** Said after the title, quieter ("1 of 3" on a card of several questions, who asked for it). */
  kindNote?: string | undefined;
  agentId: string;
  /** Another agent than the conversation's own asks here (work handed to it): its name before the title. */
  asker?: string;
  waitsFor: "you" | (string & {}) | null;
  /**
   * The request is (or was) this person's to decide: away from a conversation its first line says "your" ("Asks for
   * your approval", "Asked for your location"). By default, while it waits on them (`waitsFor === "you"`); a decided
   * card says it from its own record.
   */
  mine?: boolean;
  /** The agent's own words: what it asks (the title) or why (under the title). */
  lead: string;
  /** What it asks for: the action and where it acts, a secret's label and its site. */
  heading?: AskHeading | null;
  /**
   * One quiet line under what it asks (an approval's warning: what can't be taken back, what leaves; why the location
   * can't be read). Gone once decided.
   */
  notice?: ReactNode;
  well?: AskWell | null;
  body?: ReactNode;
  /** "Details": a screen of its own with the rest, never opened inside the card (a chevron on the title line). */
  see?: { label: string; onPress: () => void } | null;
  /** Link to the message when answering a request from another conversation. */
  origin?: ReactNode;
  /** Puts the card away here (a choice card's): an × at the first line's end, as the web's. */
  close?: { label: string; onPress: () => void } | null;
  foot?: ReactNode;
  /** Decided: said in place of `foot`; `body` is then what stays to read. */
  answer?: AskAnswer | null | undefined;
  /**
   * Decided, in a conversation: the card folds to this one line, `answer`'s time after it, and a tap opens it whole
   * with a chevron at its first line's end that folds it back, as the web's.
   */
  receipt?: string;
  /** What it shows leads with a mark or a face (`well.tile`, or the rows in `body`): how it ended keeps their column. */
  marked?: boolean;
  /** Decided with nothing to say at the foot (a card of several requests: each says how it ended, and when). */
  ended?: boolean;
}) {
  const ownTop = useCardTop(12);
  const { t } = useTranslation();
  const c = useColors();
  const { scheme } = useTheme();
  const frame = useMessageCardFrame();
  const cardCorners = useMessageCardCorners();
  const place = useCardPlace();
  const look = useRowLook();
  // Waiting in a conversation, it is drawn over the composer (`AskDock`) and its message keeps a stub; in the dock it
  // stands away from its row: it leads with the agent's face and name, the dock's controls at its first line's end,
  // and folds to that line.
  const inDock = useInDock();
  const inRow = useContext(RowPartContext) !== null && !inDock;
  const reduced = useReducedMotion();
  const store = useAskStore();
  const entering = useEntrance(CARD_IN);
  const slot = useRef<ComponentRef<typeof View>>(null);
  const [openHere, setOpen] = useState(false);
  const open = well?.more?.open ?? openHere;
  const grows = useRowGrows();
  const toggle = () => {
    tapHaptic();
    grows?.(!open);
    if (well?.more?.onToggle) well.more.onToggle();
    else setOpen((o) => !o);
  };
  const ended = over || Boolean(answer);
  // Until this reader opens it, in this mount.
  const receipted = foldsToReceipt(receipt, answer, inRow);
  const [unfolded, setUnfolded] = useState(false);
  const dockedHere = useDockedHere(store, dockIds ?? [id], !inDock && !ended && store !== null);
  const dock = useDockState(inDock ? store : null);
  const folded = inDock && dock.folded;
  // Alone in the dock, its fold ends the card's first line; stacked, the steps and the fold have the dock's bar.
  const headControls = inDock && store !== null && dock.entries.length <= 1;
  const agentName = useRowDirectory().agentById.get(agentId)?.name;
  const cardIds = (dockIds ?? [id]).join(",");
  // Only a request still waiting tells the conversation where it is.
  useLayoutEffect(() => {
    const card = slot.current;
    if (!store || !card || ended) return;
    const gone = cardIds.split(",").map((one) => store.register(one, card));
    return () => {
      for (const go of gone) go();
    };
  }, [store, cardIds, ended]);
  // What its other buttons stand on, and its room: a bubble's or a white card's in a conversation (`CHAT_CARD_EDGES`).
  const keys = useMemo(() => askKey(place, c, scheme, os), [place, c, scheme]);
  // In the dock, on the tray's gray, the other choices are white keys with an outline, so they read beside the ink one.
  // On the dock's tray (`dockFill`): a step over it in either look, with a ring.
  const dockKeys = useMemo(
    () => ({ fill: scheme === "dark" ? c.raised2 : c.raised, lift: `0px 0px 0px 1px ${withOpacity(c.ink, 0.18)}` }),
    [c, scheme],
  );
  const edges = inRow ? CHAT_CARD_EDGES[place === "bubbles" ? "bubbles" : "lines"] : null;
  const more = well?.more;
  // What it asks for, quieter than the agent's words: its mark and its title on one line, its details under them
  // across the whole width (from the title's column to the card's edge), then "See …" on their edge, never a column
  // beside the words. With no mark, all of it from the card's edge.
  const untiled = well && !well.tile ? styles.untiled : null;
  const line = well ? (
    <>
      <View style={styles.lineTop}>
        {well.tile ? <View style={styles.lineMark}>{well.tile}</View> : null}
        <Text variant="cardTitle" style={styles.grow}>
          {well.title}
        </Text>
      </View>
      {well.detail && well.mark && !well.tile ? (
        <View style={[styles.lineDetail, untiled]}>
          <WhereLine where={well.detail} mark={well.mark} />
        </View>
      ) : well.detail ? (
        <Text variant="footnote" tone="muted" style={[styles.lineDetail, untiled]}>
          <Spans inline={parseInline(well.detail)} />
        </Text>
      ) : null}
      {more ? (
        <View style={[styles.lineMore, untiled]}>
          <Text variant="footnote" tone="muted" style={styles.semibold} numberOfLines={1}>
            {more.label}
          </Text>
          <View style={open ? styles.flip : undefined}>
            <Icon name="chev" size={13} color={c.faint} />
          </View>
        </View>
      ) : null}
    </>
  ) : null;
  const opened =
    open && more ? (
      <Animated.View entering={reduced ? undefined : PART_IN} style={styles.exact}>
        {more.content}
      </Animated.View>
    ) : null;
  const mine = forMe ?? waitsFor === "you";
  const waits = askWaitingLine(waitsFor, ended);
  // In a conversation, the person's text size for the words, as its bubbles; elsewhere the body's.
  const said = look.text;
  const sized = said ? { maxFontSizeMultiplier: CHAT_TEXT_MAX_SCALE } : {};
  const titleSize = said ? chatTitleOf(said) : null;
  const quietSize = said ? chatQuietOf(said) : null;
  // The title's first line as the system's text size draws it (a conversation's words grow up to their cap).
  const { fontScale } = useWindowDimensions();
  const titleLineHeight = (titleSize?.lineHeight ?? TITLE_LINE) * Math.min(fontScale, CHAT_TEXT_MAX_SCALE);
  // What titles it (`askTitleOf`): what it asks for, the agent's words when they are what it asks, or its kind.
  const titled = askTitleOf({ kind, heading: Boolean(heading), lead, headless });
  const leadTitles = titled === "lead";
  const titleWords =
    titled === "heading"
      ? heading?.title
      : titled !== "kind"
        ? null
        : ended
          ? askWords(t, kind, mine, true)
          : (t as unknown as (key: string) => string)(`ask.card.${kind}`);

  // ── In a conversation: the title line, then what is under it ──
  const quiet = [styles.quietWords, { color: c.muted }];
  const chevron = see ? <IconButton icon="right" small label={see.label} onPress={see.onPress} /> : null;
  const shut = receipted ? (
    <IconButton
      icon="down"
      small
      label={t("choices.fold")}
      onPress={() => {
        tapHaptic();
        grows?.(false);
        setUnfolded(false);
      }}
    />
  ) : close ? (
    <IconButton icon="x" small label={close.label} onPress={close.onPress} />
  ) : null;
  const titleLine =
    inRow && (titleWords || leadTitles || chevron || shut) ? (
      <View style={styles.titleLine}>
        <Text variant="cardTitle" style={[styles.grow, titleSize]} {...sized}>
          {/* Another agent than the conversation's own asks here: who, before what it asks. */}
          {asker && !ended ? <RNText style={quiet}>{`${asker} · `}</RNText> : null}
          {leadTitles ? <Spans inline={parseInline(lead)} /> : titleWords}
          {kindNote ? <RNText style={quiet}>{` · ${kindNote}`}</RNText> : null}
        </Text>
        {chevron || shut ? (
          // On the first line, centred on it without making it taller, whatever the words below it; the last button 8
          // from the card's edge, so its glyph ends near the words' edge.
          <View
            style={[styles.ends, { height: titleLineHeight }, edges ? { marginRight: DECISION_CLEAR - edges.x } : null]}
          >
            {chevron}
            {shut}
          </View>
        ) : null}
      </View>
    ) : null;
  const reasonLines = askReasonLines(kind, ended, inRow, Boolean(see));
  const whereLine =
    inRow && heading?.where ? <WhereLine where={heading.where} mark={heading.mark} text={quietSize} /> : null;
  const why =
    inRow && lead && heading ? (
      <Text variant="footnote" tone="muted" numberOfLines={reasonLines} style={quietSize} {...sized}>
        <Spans inline={parseInline(lead)} />
      </Text>
    ) : null;
  // The agent's own words, as a message's, under what it offers (a proposal's why): with "Details" there, three lines
  // at most.
  const offered =
    inRow && lead && !heading && !leadTitles ? (
      <Text
        variant="body"
        tone="ink"
        numberOfLines={see ? 3 : undefined}
        style={[titleLine ? styles.offered : null, said ?? styles.said]}
        {...sized}
      >
        <Spans inline={parseInline(lead)} />
      </Text>
    ) : null;
  const top =
    titleLine || whereLine || why ? (
      <View style={styles.heading}>
        {titleLine}
        {whereLine}
        {why}
      </View>
    ) : null;

  // ── Away from a conversation: the agent's face and what it asks, then its heading and the agent's words ──
  const words =
    asker && waitsFor === "you" && !ended ? t("chat.request.asksYou", { name: asker }) : askWords(t, kind, mine, ended);
  // In the dock the agent's name leads what it asks; alone there, the dock's controls end the line beside its wrap.
  const awayWords = inDock && agentName ? `${agentName} · ${words}` : words;
  const awayTop =
    inRow || (headless && !inDock) ? null : inDock ? (
      // In the dock one line: the face, the words wrapping beside it (never under it) and the dock's controls at its
      // end, all centred on it.
      <View style={styles.dockHead}>
        <AgentFace agentId={agentId} size={ASK_FACE} live={false} />
        <Text variant="cardKind" tone="ink2" style={styles.grow}>
          {kindNote ? `${awayWords} · ${kindNote}` : awayWords}
        </Text>
        {shut}
        {headControls && store ? <AskDockControls store={store} /> : null}
      </View>
    ) : (
      <View style={styles.head}>
        <AgentFace agentId={agentId} size={ASK_FACE} live={false} />
        <Text variant="cardKind" tone="ink2" style={styles.shrink}>
          {kindNote ? `${awayWords} · ${kindNote}` : awayWords}
        </Text>
        {shut ? <View style={styles.awayEnd}>{shut}</View> : null}
      </View>
    );
  const awayHeading =
    !inRow && heading ? (
      <View style={styles.heading}>
        {inDock && see ? (
          <PressScale fill={false} onPress={see.onPress} accessibilityRole="button" accessibilityHint={see.label}>
            <Text variant="cardTitle">{heading.title}</Text>
          </PressScale>
        ) : (
          <Text variant="cardTitle">{heading.title}</Text>
        )}
        {heading.where ? <WhereLine where={heading.where} mark={heading.mark} /> : null}
      </View>
    ) : null;
  const awayLead =
    !inRow && lead ? (
      heading ? (
        <Text variant="footnote" tone="muted" numberOfLines={reasonLines} style={styles.why}>
          <Spans inline={parseInline(lead)} />
        </Text>
      ) : (
        <Text variant="body" tone="ink" numberOfLines={see ? 3 : undefined} style={styles.said}>
          <Spans inline={parseInline(lead)} />
        </Text>
      )
    ) : null;
  const awaySee =
    !inRow && see ? (
      <Pressable
        onPress={see.onPress}
        accessibilityRole="button"
        accessibilityLabel={see.label}
        // An 18-point line: the slop gives it the 44 a finger needs.
        hitSlop={SEE_SLOP}
        style={({ pressed }) => [styles.seeLine, pressed && styles.pressed]}
      >
        <Text variant="footnote" tone="muted" style={[styles.semibold, styles.shrink]}>
          {see.label}
        </Text>
        <Icon name="right" size={13} color={c.faint} />
      </Pressable>
    ) : null;
  // In a conversation each part keeps its own room under the one above it (the title's lines close, the blocks 12);
  // away, the card's gap sets it.
  const part = inRow ? styles.part : null;
  // Anything over the decision in a conversation: it then stands as far under it as the title line from the top.
  const above = Boolean(top || offered || (notice && !ended) || line || body);
  const last = answer ? (
    // Decided: how it ended, who did it and when, on one line, where the buttons were.
    <Animated.View entering={reduced ? undefined : ANSWER_IN} style={inRow ? styles.result8 : null}>
      <AskResult answer={answer} column={!inRow && (marked || !headless)} />
    </Animated.View>
  ) : waits && !foot && !inRow ? (
    // Someone else decides: who, where the buttons would be, at the card's left as the rest of its words.
    <Text variant="footnote" tone="muted" numberOfLines={2}>
      {waits}
    </Text>
  ) : ended || !foot ? null : (
    // The decision right under what it decides, as far under the words as the title line stands from the top: the
    // buttons stand apart on their own, no hairline over them.
    <Animated.View
      exiting={reduced ? undefined : FADE_OUT}
      style={[styles.footSlot, edges && above ? { marginTop: edges.y } : null]}
    >
      {foot}
    </Animated.View>
  );
  if (dockedHere && store) return <AskStub store={store} ids={dockIds ?? [id]} />;
  if (receipted && !unfolded && answer && receipt)
    return (
      <View ref={slot} collapsable={false} style={ownTop}>
        {frame.face}
        <Animated.View entering={entering} style={[styles.card, frame.style]}>
          <Pressable
            onPress={() => {
              tapHaptic();
              grows?.(true);
              setUnfolded(true);
            }}
            accessibilityRole="button"
            accessibilityState={{ expanded: false }}
            style={({ pressed }) => [
              styles.clip,
              styles.receipt,
              cardCorners,
              edges ? { paddingHorizontal: edges.x } : null,
              pressed && styles.pressed,
            ]}
          >
            <View style={styles.grow}>
              <AskResult
                answer={{
                  done: answer.done,
                  words: receipt,
                  time: answer.time,
                  ...(answer.refused ? { refused: true } : {}),
                }}
              />
            </View>
            <Icon name="right" size={16} color={c.faint} />
          </Pressable>
        </Animated.View>
      </View>
    );
  const scrolled = (
    <>
      {top}
      {offered}
      {awayHeading}
      {awayLead}
      {notice && !ended ? <View style={part}>{notice}</View> : null}
      {line ? (
        more ? (
          <Pressable
            onPress={toggle}
            accessibilityRole="button"
            accessibilityHint={more.label}
            accessibilityState={{ expanded: open }}
            style={({ pressed }) => [styles.object, part, pressed && styles.pressed]}
          >
            {line}
          </Pressable>
        ) : (
          <View style={[styles.object, part]}>{line}</View>
        )
      ) : null}
      {opened}
      {body ? <View style={[styles.body, part]}>{body}</View> : null}
      {/* A list of names can arrive after the title. It never changes the width the title was given. */}
      {inRow && waits ? (
        <Text variant="footnote" tone="muted" style={styles.result8} {...sized}>
          {waits}
        </Text>
      ) : null}
      {origin ? (
        <View style={styles.seeAndOrigin}>
          {awaySee}
          {origin}
        </View>
      ) : (
        awaySee
      )}
    </>
  );
  const hasWords = Boolean(
    top || offered || awayHeading || awayLead || (notice && !ended) || line || opened || body || awaySee,
  );
  return (
    // A plain view the conversation measures (never flattened away), around the card.
    <View ref={slot} collapsable={false} style={[ownTop, inDock ? styles.dockFit : null]}>
      {inDock ? null : frame.face}
      <Animated.View entering={entering} style={inDock ? styles.dockFit : [styles.card, frame.style]}>
        {/* What the card holds when it mounts just shows (a row scrolled back into view, its answer already there);
            what comes later fades in. */}
        <LayoutAnimationConfig skipEntering>
          <DecisionKeys.Provider value={inRow ? keys : inDock ? dockKeys : null}>
            <DecisionEdges.Provider value={edges}>
              <View
                style={[
                  styles.clip,
                  edges ? { paddingHorizontal: edges.x, paddingVertical: edges.y, gap: 0 } : null,
                  // In the dock, the dock's surface is its frame and the dock draws the sky across its whole header.
                  inDock ? styles.docked : cardCorners,
                  inDock && !headControls ? styles.underBar : null,
                ]}
              >
                {awayTop}
                {folded ? null : inDock ? (
                  <>
                    {/* In the dock its first line and its decision stay, and its words scroll between them (the
                        web's sticky foot): a long list never hides what it is or how to answer it. */}
                    {hasWords ? (
                      <ScrollView
                        style={styles.dockWords}
                        contentContainerStyle={[styles.dockContent, { gap: styles.clip.gap }]}
                        bounces={false}
                        keyboardShouldPersistTaps="handled"
                      >
                        {scrolled}
                      </ScrollView>
                    ) : null}
                    {last}
                  </>
                ) : (
                  <>
                    {scrolled}
                    {last}
                  </>
                )}
              </View>
            </DecisionEdges.Provider>
          </DecisionKeys.Provider>
        </LayoutAnimationConfig>
      </Animated.View>
    </View>
  );
}

/**
 * The asking agent's pixel sky across a request card's top: a hint of its color rather than a band (lighter in light
 * than in dark), fading out behind the first line, fainter once the request is decided. Drawn from the card's own fill
 * (`fill`: the raised card, or the bubble's fill when the card is a bubble of the message), so it blends into it in
 * every look. `style`: where it lies on a surface other than a card (a request's sheet: across the sheet's top).
 */
export function CardSky({
  agentId,
  fill,
  ended,
  style,
}: {
  agentId: string;
  fill: string;
  ended: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const dir = useRowDirectory();
  const { scheme } = useTheme();
  const color = agentLook(dir.anyAgent(agentId)).color;
  const opacity = SKY_OPACITY[scheme] * (ended ? SKY_ENDED : 1);
  return (
    <Dither
      kind="ask"
      tones={fromSurface(fill, SKY_DEPTH, color)}
      pixel={4}
      fade={SKY_FADE}
      style={[styles.sky, style, { opacity }]}
    />
  );
}

/**
 * Where a request acts, under its title (`AskHeading.where`): the service's mark at the text's size on the words' first
 * line, also when they wrap, then the place in words. The card of one request and each request on a card of several
 * draw it the same way.
 */
export function WhereLine({
  where,
  mark,
  text,
}: {
  where: string;
  mark?: ReactNode;
  /** The words' own size over the footnote's (a request's quiet lines in a conversation, `chatQuietOf`). */
  text?: { fontSize: number; lineHeight: number } | null;
}) {
  return (
    <View style={styles.where}>
      {mark ? (
        <LineIcon variant="footnote" size={WHERE_MARK} {...(text ? { text } : {})}>
          {mark}
        </LineIcon>
      ) : null}
      <Text
        variant="footnote"
        tone="muted"
        style={[styles.shrink, text]}
        {...(text ? { maxFontSizeMultiplier: CHAT_TEXT_MAX_SCALE } : {})}
      >
        {where}
      </Text>
    </View>
  );
}

/**
 * In chat the outcome, reason and actions start at the title's edge. Read the row here so that a request in a
 * group has the same alignment as a single request. Elsewhere the status mark shares a column with the face or logo.
 */
export function AskResult({ answer, column = false }: { answer: AskAnswer; column?: boolean }) {
  const c = useColors();
  const inRow = useContext(RowPartContext) !== null;
  const tone = answer.done ? c.ok : answer.refused ? c.danger : c.muted;
  const ink = inRow ? c.muted : tone;
  const under = inRow ? undefined : column ? styles.resultColumn : styles.resultUnder;
  // When, with its dot, is one fact: "· 14 Oct" never splits across lines.
  const when = answer.time && `·\u00a0${answer.time.replace(/ /g, "\u00a0")}`;
  return (
    <View style={styles.result}>
      <View style={[styles.resultLine, !inRow && column && styles.resultMarked]}>
        {inRow ? null : answer.done && answer.celebrate ? (
          <LineIcon variant="footnote" size={RESULT_MARK} mark>
            <SparkCheck size={RESULT_MARK} color={c.ok} tone={answer.celebrate} />
          </LineIcon>
        ) : (
          <LineIcon variant="footnote" name={answer.done ? "check" : "x"} size={RESULT_MARK} color={tone} />
        )}
        <Text variant="footnote" style={[styles.shrink, inRow ? null : styles.medium, { color: ink }]}>
          {pillWords(answer.time ? `${answer.words} ${when}` : answer.words, ink)}
        </Text>
      </View>
      {answer.note ? (
        <Text variant="caption" tone="faint" style={under}>
          {answer.note}
        </Text>
      ) : null}
      {answer.actions ? <View style={[styles.resultActs, under]}>{answer.actions}</View> : null}
    </View>
  );
}

/**
 * A card that says one thing and offers its way out, with no request behind it (the web's `RequestNote`): the request
 * card's surface, a title with its detail behind the ⓘ beside it or the agent's own words leading
 * it (`lead`), one sentence, and its buttons (`AskFoot`).
 */
export function AskNote({
  title,
  lead,
  hint,
  text,
  foot,
}: {
  agentId: string;
  /** In the app's words. */
  title?: string;
  /** The agent's own words at the conversation's text size (an offer's why): what a card with no title leads with. */
  lead?: string;
  /** Behind the ⓘ beside the title: plain sentences only. */
  hint?: string;
  /** The one sentence. */
  text?: string;
  foot?: ReactNode;
}) {
  const ownTop = useCardTop(12);
  const { t } = useTranslation();
  const frame = useMessageCardFrame();
  const cardCorners = useMessageCardCorners();
  const entering = useEntrance(CARD_IN);
  // In a conversation, the person's text size for the agent's words, as its bubbles; elsewhere the body's.
  const said = useRowLook().text;
  const heading = title ? <Text variant="cardTitle">{title}</Text> : null;
  return (
    <View style={ownTop}>
      {frame.face}
      <Animated.View entering={entering} style={[styles.card, frame.style]}>
        <View style={[styles.clip, cardCorners]}>
          {heading && hint ? (
            <InfoHint name={t("common.about", { label: title })} text={hint} variant="body">
              {heading}
            </InfoHint>
          ) : (
            heading
          )}
          {lead ? (
            <Text
              variant="body"
              tone="ink"
              style={said ?? styles.said}
              {...(said ? { maxFontSizeMultiplier: CHAT_TEXT_MAX_SCALE } : {})}
            >
              <Spans inline={parseInline(lead)} />
            </Text>
          ) : null}
          {text ? (
            <Text variant="subhead" tone="ink2">
              {text}
            </Text>
          ) : null}
          {foot}
        </View>
      </Animated.View>
    </View>
  );
}

/**
 * The card's decision, under what it asks: its buttons (and a hint under them). In a conversation the card sets where
 * it stands (`CHAT_CARD_EDGES`): its parts as far apart as it stands from the words over it.
 */
export function AskFoot({ children }: { children?: ReactNode }) {
  const edges = useContext(DecisionEdges);
  return <View style={edges ? { gap: edges.y } : styles.foot}>{children}</View>;
}

/**
 * The decision: the main action wide (dark) and the other beside it, or under it when both don't fit their words
 * (a narrow phone, a larger text size): each keeps a least width that grows with the text, and the row wraps.
 *
 * A request's own decision (`request`: an approval, a secret, a location, help on the agent's screen, a question's
 * answer), the kit's `DecisionRow` (ADR 0273, addendum of 2026-12-14, the second round): the other one, a key of the
 * card, then the main action at the end, the kit's ink, as halves of the card 8 from its edges; when either's words
 * don't fit in half, each takes a line of its own, the main one on top. Their buttons are the kit's
 * (`Button size="ask"`): the main one `primary`, the other `secondary` or `ghost`, which the card draws as its key.
 */
export function AskButtons({
  primary,
  secondary,
  request = false,
}: {
  primary: ReactNode;
  secondary?: ReactNode;
  request?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const scale = Math.min(2, Math.max(1, fontScale));
  if (request) return <DecisionRow main={primary} other={secondary} />;
  return (
    <View style={styles.buttons}>
      <View style={[styles.primary, { flexBasis: 128 * scale }]}>{primary}</View>
      {secondary ? <View style={[styles.secondary, { flexBasis: 96 * scale }]}>{secondary}</View> : null}
    </View>
  );
}

/**
 * A decided request: no card, one pill (`EventPill`) in the conversation where the message's text starts, as every
 * automatic event: a check in green when it went through, an × when it didn't, its words (what `markName` wraps in
 * bold) and `time`, when it was decided. `more` is an action ("See details", with a chevron) that opens the rest under
 * the pill; `actions` go before it (a request approved ahead still to run: "Cancel").
 */
export function AskDone({
  done,
  words,
  time,
  more,
  actions,
  celebrate,
}: {
  done: boolean;
  words: string;
  time?: string;
  /**
   * You approved it just now: the check bursts once in the agent's tones (its color), the decision's weight. Never on
   * an old pill scrolling in.
   */
  celebrate?: string | null;
  /** `card`: what opens is a card of its own (the request as it was), drawn without the text's rule beside it. */
  more?: { label: string; content: ReactNode; card?: boolean } | null;
  actions?: ReactNode;
}) {
  const ownTop = useOwnTop(8);
  const c = useColors();
  const reduced = useReducedMotion();
  const entering = useEntrance(PILL_IN);
  const [open, setOpen] = useState(false);
  return (
    <Animated.View entering={entering} style={[styles.done, ownTop]}>
      <EventPill
        mark={done && celebrate ? <SparkCheck size={14} color={c.ok} tone={celebrate} /> : done ? "check" : "x"}
        markColor={done ? c.ok : c.faint}
        time={time}
        actions={[
          actions,
          more ? (
            <EventPillAction key="more" label={more.label} expanded={open} onPress={() => setOpen((o) => !o)} />
          ) : null,
        ]}
        below={
          more && open ? (
            <Animated.View entering={reduced ? undefined : PART_IN}>
              {more.card ? more.content : <EventPillText>{more.content}</EventPillText>}
            </Animated.View>
          ) : null
        }
      >
        {pillWords(words, c.ink2)}
      </EventPill>
    </Animated.View>
  );
}

/**
 * A request still waiting for someone, as one pill like the decided ones (`AskDone`), never a card: its sentence in
 * ink. Waiting for the viewer (`forMe`), the breathing square as its mark and what it asks for as an
 * `EventPillAction primary` ("Connect", "Continue now"), the other actions plain; for someone else, `mark` quiet and no
 * main action. What the sentence leaves out (the agent's why, an address, a command, who may press) goes `below`, in
 * `EventPillText`.
 */
export function AskWaiting({
  forMe,
  mark,
  words,
  actions,
  more,
  below,
}: {
  forMe: boolean;
  /** The quiet icon while it waits for someone else ("pause", "shield"); `"square"`: the waiting square, still. */
  mark: IconName | "square";
  words: string;
  actions?: ReactNode;
  /** What can be done that isn't a decision the viewer must make: behind a ⋯ at the line's end, in the app's sheet. */
  more?: Parameters<typeof showActionSheet>[1];
  below?: ReactNode;
}) {
  const { t } = useTranslation();
  const ownTop = useOwnTop(8);
  const c = useColors();
  const entering = useEntrance(PILL_IN);
  return (
    <Animated.View entering={entering} style={[styles.done, ownTop]}>
      <EventPill
        waiting
        mark={
          forMe || mark === "square" ? (
            <View style={styles.waitMark}>
              <WaitMark still={!forMe} />
            </View>
          ) : (
            mark
          )
        }
        actions={
          more?.length ? (
            <>
              {actions}
              <EventPillAction
                icon="more"
                label={t("common.more")}
                onPress={() =>
                  showActionSheet(
                    markedParts(words)
                      .map((p) => p.text)
                      .join(""),
                    more,
                  )
                }
              />
            </>
          ) : (
            actions
          )
        }
        below={below}
      >
        {pillWords(words, c.ink)}
      </EventPill>
    </Animated.View>
  );
}

/** A pill's sentence: what `markName` wraps in bold, in `color`. */
function pillWords(words: string, color: string) {
  return markedParts(words).map((p, i) =>
    p.bold ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
      <RNText key={i} style={[styles.semibold, { color }]}>
        {p.text}
      </RNText>
    ) : (
      p.text
    ),
  );
}

// ── The bar ──────────────────────────────────────────────────────────────────

/**
 * The line above the composer while a request waits out of view: the agent's face, the breathing square, "Ada espera
 * sua aprovação · Enviar e-mail", "+1" when more wait, and Ver, which scrolls to it. While one agent works here, the
 * working line's "Parar" stays at its end: that line is the conversation's last, out of view with it (a row on screen
 * carries its own).
 */
export function AskBar({
  away,
  onSee,
  runs,
  consults,
  canStop,
  onStop,
}: {
  away: AwayAsk;
  onSee: () => void;
  /** The work going on here, as the working line gets it: its stop follows the same rule. */
  runs: LiveRun[];
  consults: LiveConsult[];
  canStop: (run: LiveRun) => boolean;
  onStop: (run: LiveRun) => void;
}) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const { colors: c } = useTheme();
  const reduced = useReducedMotion();
  const { ask, more } = away;
  const agent = dir.agentById.get(ask.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const { parts, action, label } = awayAskNotice(t, away, name);
  const stops = lineStops(
    workingEntries(runs, consults, (id) => dir.agentById.get(id)?.name ?? ""),
    runs,
    canStop,
  );
  // "See" scrolls to the card: no haptic.
  const see = onSee;
  // The name leads. The rest reads like the waiting line in the card.
  const words = (
    <Text variant="caption" numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE} tone="muted">
      {parts.map((p, i) =>
        p.bold ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
          <RNText key={i} style={[styles.semibold, { color: c.ink }]}>
            {p.text}
          </RNText>
        ) : (
          p.text
        ),
      )}
    </Text>
  );
  const pill = (
    <Animated.View entering={reduced ? undefined : FadeIn.duration(160)} style={styles.pill}>
      <View style={[styles.tok, { backgroundColor: c.bg }]}>
        <AgentFace agentId={ask.agentId} size={18} mode="idle" />
      </View>
      {ANDROID ? (
        <View style={styles.words}>{words}</View>
      ) : (
        <Pressable
          onPress={see}
          accessibilityRole="button"
          accessibilityLabel={label}
          // The 28-point pill: the slop gives its words the 44 a finger needs.
          hitSlop={BAR_SLOP}
          style={({ pressed }) => [styles.words, pressed && styles.pressed]}
        >
          {words}
        </Pressable>
      )}
      {more > 0 ? (
        <Text variant="caption" tone="faint" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
          {t("ask.bar.more", { count: more })}
        </Text>
      ) : null}
      <View style={[styles.sep, { backgroundColor: c.line }]} />
      <SeeWord onSee={see} label={action} />
      <LineStop runs={stops} onStop={onStop} />
    </Animated.View>
  );
  return ANDROID ? (
    <BarRow onPress={see} label={label}>
      {pill}
    </BarRow>
  ) : (
    <View style={styles.dock}>{pill}</View>
  );
}

/**
 * "Ver" at the bar's end, underlined. On iOS a press of its own (its slop the 44 a finger needs), which a screen reader
 * skips: the words before it say it. On Android only the word: the whole row opens it (`BarRow`).
 */
function SeeWord({ onSee, label }: { onSee: () => void; label: string }) {
  const c = useColors();
  const word = (
    <Text
      variant="caption"
      tone="ink"
      maxFontSizeMultiplier={CHROME_MAX_SCALE}
      style={[styles.semibold, styles.see, { textDecorationColor: c.line2 }]}
    >
      {label}
    </Text>
  );
  if (ANDROID) return word;
  return (
    <Pressable
      onPress={onSee}
      accessible={false}
      aria-hidden
      hitSlop={8}
      style={({ pressed }) => pressed && styles.pressed}
    >
      {word}
    </Pressable>
  );
}

/**
 * Android: the bar as one row a finger's target tall (`TOUCH`, the pill in its middle) that opens what waits, as
 * Material's list item: a touch anywhere on it, the system's ripple across it. A touch outside a view's box never
 * reaches what is inside it there, so the pill's words and "Ver" had only its 28; the pill keeps its own clip inside,
 * and "Parar" stays a button of its own.
 */
function BarRow({ onPress, label, children }: { onPress: () => void; label: string; children: ReactNode }) {
  const c = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      android_ripple={rippleOf(c.ripple)}
      style={styles.barRow}
    >
      {children}
    </Pressable>
  );
}

/** Requests without an actionable card still link to their original message. */
export function WaitingHereBar({
  items,
  onOpen,
}: {
  items: readonly ConversationWait[];
  onOpen: (item: ConversationWait) => void;
}) {
  const count = items.length;
  const { current: item, next } = useWaitSelection(items);
  const { t } = useTranslation();
  const dir = useDirectory();
  const { orgId } = useOrg();
  const c = useColors();
  const reduced = useReducedMotion();
  const origin = useWaitOrigin(orgId, item, t("threads.dm"));
  if (!item) return null;
  const onSee = () => onOpen(item);
  const notice = waitingNotice(t, item, count, origin, (id) => dir.agentById.get(id)?.name);
  const { title, label } = notice;
  const entering = reduced ? undefined : FadeIn.duration(160);
  const more = t("ask.bar.more", { count: count - 1 });
  const nextButton = next && (
    <PressScale
      fill={false}
      onPress={next}
      accessibilityRole="button"
      accessibilityLabel={t("ask.dock.next")}
      contentStyle={styles.waitNext}
    >
      <Text variant="caption" tone="ink2" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
        {more}
      </Text>
      <Icon name="right" size={14} color={c.muted} />
    </PressScale>
  );
  const withNext = (link: ReactNode) =>
    nextButton ? (
      <View style={styles.waitRow}>
        <View style={styles.words}>{link}</View>
        {nextButton}
      </View>
    ) : (
      link
    );
  if (notice.kind === "link") {
    return withNext(
      <PressScale
        fill={false}
        onPress={onSee}
        accessibilityRole="link"
        accessibilityLabel={label}
        style={[styles.waitLink, { backgroundColor: c.chip }]}
      >
        <Animated.View entering={entering} style={styles.waitContent}>
          <Icon name={notice.icon} size={16} color={c.muted} />
          <Text
            variant="footnote"
            tone="muted"
            numberOfLines={1}
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
            style={styles.words}
          >
            <RNText style={[styles.semibold, { color: c.ink }]}>{title}</RNText>
            {origin ? ` · ${origin}` : null}
          </Text>
          <Icon name="right" size={16} color={c.muted} />
        </Animated.View>
      </PressScale>,
    );
  }
  const wordsText = (
    <Text
      variant="caption"
      tone="ink"
      numberOfLines={1}
      maxFontSizeMultiplier={CHROME_MAX_SCALE}
      style={styles.semibold}
    >
      {title}
    </Text>
  );
  const pill = (
    <Animated.View entering={entering} style={styles.pill}>
      {notice.avatar ? (
        <View style={[styles.tok, { backgroundColor: c.bg }]}>
          <AgentFace agentId={notice.avatar} size={18} mode="idle" />
        </View>
      ) : null}
      {ANDROID ? (
        <View style={styles.words}>{wordsText}</View>
      ) : (
        <Pressable
          onPress={onSee}
          accessibilityRole="button"
          accessibilityLabel={label}
          hitSlop={BAR_SLOP}
          style={({ pressed }) => [styles.words, pressed && styles.pressed]}
        >
          {wordsText}
        </Pressable>
      )}
      <SeeWord onSee={onSee} label={t("ask.bar.see")} />
    </Animated.View>
  );
  return withNext(
    ANDROID ? (
      <BarRow onPress={onSee} label={label}>
        {pill}
      </BarRow>
    ) : (
      <View style={styles.dock}>{pill}</View>
    ),
  );
}

/** The bar's pill is 28 tall: 8 above and below reach the 44-point target (iOS; Android's row is `BarRow`). */
/** A request's title line where no conversation sets its size: the card title's (`cardTitle`, 20). */
const TITLE_LINE = 20;
const PILL = 28;
const BAR_SLOP = { top: 8, bottom: 8 };
/** "See the whole request" is an 18-point line: 13 above and below reach the 44-point target. */
const SEE_SLOP = { top: 13, bottom: 13 };
/** A decided card's check or ×, a step over its footnote's letters, and the room between it and the words. */
const RESULT_MARK = 15;
const RESULT_GAP = 6;
/** The agent's face on a request card's first line, and the column a mark or a face takes under it. */
export const ASK_FACE = 24;
const MARK_GAP = 8;
/** Where the words beside a face or a mark start, one column down the card. */
const WORDS = ASK_FACE + MARK_GAP;
/**
 * The agent's sky on a request card: a hint of its color across the top (48 points, fading out behind the first line),
 * lighter in light than in dark, fainter once decided.
 */
const SKY_OPACITY = { light: 0.28, dark: 0.36 } as const;
const SKY_ENDED = 0.6;
const SKY_DEPTH = 0.55;
const SKY_FADE = 0.15;

const styles = StyleSheet.create({
  // The app's card (`useSurface`) with its cut corner at the top left, as the waiting cards.
  card: { borderRadius: 20, borderTopLeftRadius: 6 },
  // Its sides the bubble's own 16 (`MESSAGE_CARD_X`), so its words start where a message's do; 10 between its parts.
  clip: {
    borderRadius: 20,
    borderTopLeftRadius: 6,
    overflow: "hidden",
    paddingHorizontal: MESSAGE_CARD_X,
    paddingVertical: 16,
    gap: 10,
  },
  // Across the top, behind the first line (`CardSky` sets how strong).
  sky: { position: "absolute", top: 0, left: 0, right: 0, height: 48 },
  // Away from a conversation, the first line: the agent's face, then what it asks. It wraps rather than cut: when the
  // words don't fit beside the face, they go under it whole.
  head: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: MARK_GAP,
    rowGap: 4,
    minHeight: ASK_FACE,
  },
  // The dock's first line: the face, the words, wrapping beside it, then the controls, centred on the words (a line,
  // or the two it wraps to).
  dockHead: { flexDirection: "row", alignItems: "center", gap: MARK_GAP, minHeight: ASK_FACE },
  // Only the fixed controls share the title's width, even when the list of approvers is long.
  titleLine: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] },
  // What ends the title line: centred on its first line, never making it taller.
  ends: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  // Away from a conversation, the × at the first line's end.
  awayEnd: { marginLeft: "auto" },
  // Who else asks, a card's step: quiet beside what it asks.
  quietWords: { fontWeight: weights.regular },
  // The agent's words in ink under what it offers: a line's room under the title.
  offered: { marginTop: SPACE[2] },
  // What to read, pick or fill in under the words, in a conversation.
  part: { marginTop: SPACE[3] },
  // How it ended, under the quiet lines over it.
  result8: { marginTop: SPACE[2] },
  // The agent's words outside a conversation: the body's size on a message's line.
  said: { lineHeight: 24 },
  // What it asks for: the action, then where it acts right under it, one block; in a conversation the title line, where
  // it acts and why.
  heading: { gap: 2 },
  // The reason sits closer to the title than the card's gap between parts.
  why: { marginTop: -6 },
  // The service's mark beside where it acts, on the words' first line.
  where: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  // "See the whole request ›": its words and the chevron, as wide as they are.
  seeAndOrigin: { flexDirection: "row", alignItems: "center", gap: SPACE[4] },
  seeLine: { flexDirection: "row", alignItems: "center", gap: 3, alignSelf: "flex-start", minHeight: 18 },
  // Semibold on iOS; Material 3's medium (500) on Android, as the working line's names.
  semibold: { fontWeight: weightOn(os, weights.semibold) },
  medium: { fontWeight: weights.medium },
  grow: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  // What it asks for in a draft's shape (`well`): its mark, its title and details, "See …" under them, plain in the
  // card (no box, no hairlines). The mark stands on the title's line (20 points), not in the middle of a tall detail.
  object: { alignSelf: "stretch" },
  lineTop: { flexDirection: "row", alignItems: "flex-start", gap: MARK_GAP },
  lineMark: { flexShrink: 0, width: ASK_FACE, height: 20, alignItems: "center", justifyContent: "center" },
  lineMore: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    alignSelf: "flex-start",
    marginLeft: WORDS,
    height: 22,
  },
  // Under the title, on its column (the mark and its gap), to the card's edge.
  lineDetail: { marginLeft: WORDS, marginTop: 1 },
  // No mark: the details and "See …" from the card's edge, as the title.
  untiled: { marginLeft: 0 },
  pressed: { opacity: 0.7 },
  // An answered card folded to its one line: the line and its chevron, 12 over and under it.
  receipt: { flexDirection: "row", alignItems: "center", gap: SPACE[2], paddingVertical: 12 },
  docked: { borderRadius: 0, borderTopLeftRadius: 0, flexShrink: 1 },
  // In the dock, every view from the tray down to its words gives way, so only the words scroll.
  dockFit: { flexShrink: 1, minHeight: 0 },
  // Scroll across the tray and inset the contents instead. The choices' rings are drawn outside their boxes.
  dockWords: { flexGrow: 0, flexShrink: 1, marginHorizontal: -MESSAGE_CARD_X, marginVertical: -SPACE[1] },
  dockContent: { paddingHorizontal: MESSAGE_CARD_X, paddingVertical: SPACE[1] },
  // Under the dock's bar of steps: the first line follows the bar as one header.
  underBar: { paddingTop: 4 },
  flip: { transform: [{ rotate: "180deg" }] },
  exact: { gap: 10, paddingVertical: 12 },
  body: { gap: 8 },
  foot: { marginTop: 4, gap: 10 },
  // The foot, one part that fades out as the card is decided.
  footSlot: { gap: 8 },
  // How it ended: its mark on the words' first line, the note and what can still be done under the words.
  result: { gap: 4 },
  resultLine: { flexDirection: "row", alignItems: "flex-start", gap: RESULT_GAP },
  resultUnder: { marginLeft: RESULT_MARK + RESULT_GAP },
  resultMarked: { marginLeft: (ASK_FACE - RESULT_MARK) / 2, gap: (ASK_FACE - RESULT_MARK) / 2 + MARK_GAP },
  resultColumn: { marginLeft: WORDS },
  resultActs: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 8 },
  buttons: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  primary: { flexGrow: 1.5, flexShrink: 1, minWidth: 0 },
  secondary: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  // A decided request: its pill on the conversation itself, from where the message's text starts; the body sets its top.
  done: { alignSelf: "stretch" },
  // The breathing square centered in the pill's 14-point mark.
  waitMark: { width: 14, height: 14, alignItems: "center", justifyContent: "center" },
  // The bar: the working line's shape and width (WorkingLine, the composer's edges), bare as it is, so one replaces
  // the other without moving.
  dock: { paddingBottom: 6 },
  // Android: the pill in the middle of a finger's target, which the row is.
  barRow: { paddingVertical: (TOUCH - PILL) / 2 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: PILL,
    paddingHorizontal: 8,
    borderRadius: 999,
    overflow: "hidden",
  },
  waitLink: { marginVertical: SPACE[2], borderRadius: controlRadius(TOUCH) },
  waitContent: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: TOUCH,
    paddingHorizontal: SPACE[3],
    gap: SPACE[2],
  },
  waitRow: { flexDirection: "row", alignItems: "center" },
  waitNext: { flexDirection: "row", alignItems: "center", justifyContent: "center", minWidth: TOUCH, minHeight: TOUCH },
  tok: { padding: 1.5, borderRadius: 7 },
  words: { flex: 1, minWidth: 0 },
  sep: { width: StyleSheet.hairlineWidth * 2, height: 16, marginHorizontal: 2 },
  see: { paddingHorizontal: 4, textDecorationLine: "underline" },
});
