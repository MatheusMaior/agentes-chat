import type { Agent } from "@agenteschat/client";
import { askKindWords } from "@agenteschat/client/lib/approval-words";
import { choiceOfKey } from "@agenteschat/client/lib/choices";
import { plainLine } from "@agenteschat/client/lib/markdown";
import {
  Button,
  ButtonTint,
  Chip,
  cx,
  EventPill,
  EventPillMore,
  Icon,
  type IconName,
  InfoHint,
  Locked,
  MessageLookContext,
  MoreMenu,
  Spinner,
  useMorph,
} from "@agenteschat/ui";
import type { TFunction } from "i18next";
import {
  createContext,
  type FormEvent,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { centerChatItem } from "@/chat/anchor";
import { lookOf } from "@/lib/look";
import { inlineWords } from "@/lib/markdown";
import { softBreaks } from "@/lib/soft-breaks";
import { AgentAvatar } from "./AgentAvatar";
import { DOCKS, DockControls, useDocked, useRequestDock } from "./RequestDock";
import { CardSky, colorOf } from "./Sky";
import "./request-card.css";

/**
 * What an agent can ask of a person in the conversation: each says so in the card's header and in the bar.
 * "location": the person's location, shared once (`ask_location`); "proposal": a change to the workspace's context or
 * an agent's instructions; "agent": a new agent; "code": a code session for a change asked in the chat (ADR 0215 §11);
 * "event": an event on the calendar, made and its people invited once confirmed (`propose_event`).
 */
export type RequestKind =
  | "approval"
  | "secret"
  | "question"
  | "location"
  | "browser"
  | "desktop"
  | "proposal"
  | "agent"
  | "team"
  | "firstTask"
  | "code"
  | "event";

/**
 * The kinds where an agent asks a person for something: with no title of its own, the agent's words are what it asks.
 * The others (a proposal, a new agent, a team, a first task) offer changes.
 */
const ASKS: ReadonlySet<RequestKind> = new Set<RequestKind>([
  "approval",
  "secret",
  "question",
  "location",
  "browser",
  "desktop",
  "code",
  "event",
]);

/** A sentence's start in the viewer's language: "waiting for João" leads its chip as "Waiting for João". */
const leading = (words: string, locale: string) => words.charAt(0).toLocaleUpperCase(locale) + words.slice(1);

/**
 * What a decided request asked, in the past tense ("Asked for your approval"): of the viewer only when it was theirs
 * to answer, else said of no one ("Asked for approval"). A kind with no past of its own (a first task) keeps its words.
 */
const askedWords = (t: TFunction, kind: RequestKind, theirs: boolean) =>
  (t as unknown as (keys: string[]) => string)(
    theirs
      ? [`ask.kindDone.${kind}`, `ask.kind.${kind}`]
      : [`ask.kindDoneOther.${kind}`, `ask.kindDone.${kind}`, `ask.kindOther.${kind}`, `ask.kind.${kind}`],
  );

/**
 * A request waiting for the viewer, as its card registers it: the bar above the composer says it. `runId`: the run that
 * asked, null when the card doesn't know it.
 */
export type PendingAsk = { id: string; kind: RequestKind; agentId: string; runId: string | null; what: string };

/** The same request, said the same way: nothing for the bar to redraw. */
export const sameAsk = (a: PendingAsk | undefined, b: PendingAsk | undefined) =>
  a?.id === b?.id && a?.kind === b?.kind && a?.agentId === b?.agentId && a?.runId === b?.runId && a?.what === b?.what;

/**
 * The request cards waiting for the viewer in one conversation's scroller, by their root element. A card puts
 * itself here while it waits for the viewer and takes itself out after; the bar above the composer watches them
 * (`useAsksOutOfView`), so nothing has to scan the rows while an agent writes.
 */
export function createAskRegistry() {
  const cards = new Map<HTMLElement, PendingAsk>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  return {
    cards: cards as ReadonlyMap<HTMLElement, PendingAsk>,
    put(el: HTMLElement, ask: PendingAsk) {
      if (sameAsk(cards.get(el), ask)) return;
      cards.set(el, ask);
      changed();
    },
    drop(el: HTMLElement) {
      if (cards.delete(el)) changed();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type AskRegistry = ReturnType<typeof createAskRegistry>;

const AskRegistryContext = createContext<AskRegistry | null>(null);

/**
 * Around one conversation's scroller, and only it: a card anywhere else (a panel beside it, a dialog) would
 * never read as in view there. Without one, a card registers nothing.
 */
export const AskRegistryProvider = AskRegistryContext.Provider;

const NO_ASKS: readonly PendingAsk[] = [];

/**
 * A card waiting for the viewer (`ask`; null once it doesn't): in its conversation's list while it waits, with what the
 * bar says, kept current in place. `place`: where its root is drawn now, when that moves (into the dock's slot).
 */
export function useWaitsOnViewer(root: RefObject<HTMLElement | null>, ask: PendingAsk | null, place?: unknown) {
  const registry = useContext(AskRegistryContext);
  const { id, kind, agentId, runId, what } = ask ?? {};
  const waits = ask !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `place` moves the root it reads
  useEffect(() => {
    const el = root.current;
    if (registry && waits && el && id && kind)
      registry.put(el, { id, kind, agentId: agentId ?? "", runId: runId ?? null, what: what ?? "" });
  }, [registry, waits, id, kind, agentId, runId, what, place]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `place` moves the root it reads
  useEffect(() => {
    const el = root.current;
    if (!registry || !waits || !el) return;
    return () => registry.drop(el);
  }, [registry, waits, place]);
}

/**
 * Every request card in this conversation waiting for the viewer, in view or not: the divider and the bar say "esperando
 * sua aprovação" from them before the conversation's list hears the agent stopped. `registry`: one read from outside the
 * scroller (the bar); without it, the scroller's own.
 */
export function usePendingAsks(registry?: AskRegistry): readonly PendingAsk[] {
  const around = useContext(AskRegistryContext);
  const source = registry ?? around;
  const [asks, setAsks] = useState<readonly PendingAsk[]>(NO_ASKS);
  useEffect(() => {
    if (!source) return;
    const read = () =>
      setAsks((before) => {
        const now = [...source.cards.values()];
        return now.length === before.length && now.every((a, i) => sameAsk(a, before[i])) ? before : now;
      });
    read();
    return source.subscribe(read);
  }, [source]);
  return asks;
}

/**
 * What waits on the viewer from `agentId` here: an approval, or anything else to answer; null when nothing. With
 * `runId` (a hand-off's run, as its list says), only a card of that run: another run of the agent's is not its wait.
 */
export function askOf(
  asks: readonly PendingAsk[],
  agentId: string,
  runId?: string | null,
): { ask: PendingAsk; on: "approval" | "answer" } | null {
  const ask = asks.find((a) => a.agentId === agentId && (!runId || a.runId === runId));
  return ask ? { ask, on: ask.kind === "approval" ? "approval" : "answer" } : null;
}

/** setTimeout's longest wait (about 24.8 days): a later deadline is waited for in steps. */
const LONGEST_WAIT = 2_147_483_647;

/**
 * Whether `expiresAt` has passed, drawn again the moment it does (one timer for that moment, no clock), so a
 * request stops waiting on time even when no event says it expired. None: no deadline.
 */
export function useExpired(expiresAt: string | null | undefined) {
  const end = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  const passed = Date.now() >= end;
  const [, redraw] = useState(0);
  useEffect(() => {
    if (Number.isNaN(end) || passed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      const ms = end - Date.now();
      // A timer may fire a little early: it waits out the rest.
      if (ms > 0) timer = setTimeout(wait, Math.min(ms, LONGEST_WAIT));
      else redraw((n) => n + 1);
    };
    wait();
    return () => clearTimeout(timer);
  }, [end, passed]);
  return passed;
}

/**
 * A message that is only this request (an approval, a question, a secret): once it ends with a time of its own, the
 * row's time leaves (one time, ADR 0273, addendum of 2026-12-03). False elsewhere: a request under words, a grouped
 * row, Compact, a card away from its conversation. In bubbles its name stands over its bubble as any message's.
 */
export const RequestAloneContext = createContext(false);

/** How a request ended, where its fields and buttons were: the card keeps its box, its words and its object. */
export type RequestAnswer = {
  /** It went through: said in green on a card that folds (`heading`). */
  done: boolean;
  /** A person refused it: said in red on a card that folds. Neither (canceled, expired): said quietly. */
  refused?: boolean;
  /** How it ended and who did it ("Você respondeu: X", "Aprovado por Ana"). */
  text: ReactNode;
  /** When. */
  time?: string;
  /** A quiet line under it (when one approved ahead runs, a save that failed). */
  note?: ReactNode;
  /** What can still be done about it (Desfazer, Cancelar): small ghost buttons. */
  action?: ReactNode;
};

/**
 * A person's answer in its line ("question.answered"'s `<b>`): `Trans` hands it the interpolated words, it draws its
 * own, so an address in it wraps after its slashes, never inside a name.
 */
export function AnswerWords({ text }: { text: string }) {
  return <b className="rq__answer">{softBreaks(text)}</b>;
}

/**
 * One card for every request an agent makes in the conversation, read as one of its messages, so each reads the same
 * way and its decision sits in the same place (ADR 0273, addendum of 2026-12-14): a first line with its kind's mark,
 * what it is ("Approval request") and, when someone else decides, who (a neutral chip: waiting for the viewer, its
 * buttons say it); its title (what it asks for, `heading`, or the agent's question) with where it acts under it; the
 * agent's why, quieter; `object` with "See …"
 * under its words opening it whole; what will happen (its preview); "Details"; anything to fill in; and the decision
 * last, its buttons side by side. One surface, the message cards' frame (`.ac-msgcard`): what it holds (the details,
 * the choices, the buttons beside the main one) sits in its wells.
 *
 * In a conversation (`MessageLookContext`) it is one more of the agent's messages there (ADR 0273, addendum of
 * 2026-12-13): no face of its own, as the row or the conversation's header already says who asks. Away from a
 * conversation (the inbox, a choices file opened from the Drive) the agent's face leads the first line.
 *
 * Decided (`answer`), it is the same card: its first line says it in the past ("Asked for your approval"), what was
 * asked stays to read, and one line of how it ended, who did it and when, in that state's color, takes the buttons'
 * place. A card with a `heading` (an approval, a secret) keeps what it is about (its title, where it acts, its preview
 * and "See …", so what was decided is still there to read) and drops what asked (the agent's why, the buttons).
 *
 * While it waits for the viewer it registers with its conversation (`AskRegistryProvider`), so the bar above the
 * composer can say it waits while it is out of view; `data-ask-id` lets "Ver" find it and bring it back.
 */
export function RequestCard({
  id,
  kind,
  agent,
  runId = null,
  label,
  mine: waitsOnMe,
  waitingFor,
  waitsAct,
  who: whoProp,
  asker,
  source,
  elsewhere,
  close,
  lead,
  heading,
  more,
  moreName,
  headless: headlessProp = false,
  preview,
  object,
  details,
  open: openProp,
  onOpenChange,
  body,
  actions,
  end,
  what: whatProp,
  onSubmit,
  muted = false,
  locked = false,
  answer,
  receipt,
  ended: over = false,
}: {
  id: string;
  kind: RequestKind;
  agent: Agent | undefined;
  /** The run that asked: a hand-off's bar and divider know their run's card by it. */
  runId?: string | null;
  /** The group's accessible name. */
  label: string;
  /**
   * The viewer can answer it: its first line says it asks them (and the bar may bring it back). Kept once it ended, so
   * the first line still says it asked them.
   */
  mine: boolean;
  /** Who it waits for when it isn't the viewer. */
  waitingFor?: string;
  /** A quiet action for the viewer who doesn't decide (Pedir para mim): in a conversation it ends `waitingFor`'s line. */
  waitsAct?: ReactNode;
  /** Who asks, before the kind ("Ada · Pergunta"), where the card stands away from its conversation. */
  who?: ReactNode;
  /** Another agent than the conversation's own asks here (work handed to it): "Atlas asks you". */
  asker?: string;
  /** Where it was asked, after the kind ("Thread · #eng"), where the card stands away from its conversation. */
  source?: ReactNode;
  /** A request from outside this list docks without a stub. Its links open the review and the source. */
  elsewhere?: { links: ReactNode; neutral?: boolean };
  /** A close at the first line's end (a choice card's ×, ADR 0124: folds it for this reader, declines nothing). */
  close?: ReactNode;
  /**
   * The agent's own words, at a message's size. A question says what it asks and a pending approval says why in full.
   */
  lead?: ReactNode;
  /**
   * What it asks for, under the agent's words, quieter (an approval's action, a secret's key, ADR 0273): its title,
   * then where it acts, after the service's `mark` at the text's size (never a tile). Decided, the card folds to it and
   * how it ended.
   */
  heading?: { title: ReactNode; where?: ReactNode; mark?: ReactNode };
  /** "Ver …" right under the preview, with no object line: it opens `details` in the preview's place. */
  more?: string;
  /** What a screen reader calls `more` when its words alone ("Details") would read like another button of the page. */
  moreName?: string;
  /** One of several cards under a line that already says what they are: no first line of its own. */
  headless?: boolean;
  /**
   * What will happen, drawn edge to edge between hairlines above the object's line (an email as it will go out, an
   * action's values): its start, fading at the foot. "Ver …" replaces it with the whole thing.
   */
  preview?: ReactNode;
  /** The thing it is about, in two quiet lines with a logo; `more` labels the button that opens `details`. */
  object?: { logo?: ReactNode; title: ReactNode; detail?: ReactNode; more?: string };
  /** What "Ver …" opens: the whole action (an email as the email), the change, where it came from. */
  details?: ReactNode;
  /** Controlled "Ver …" (otherwise the card keeps it); with no `details`, what it opens lives outside the card. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Anything to fill in before deciding (a secret's field), above the decision. */
  body?: ReactNode;
  /** The decision, primary first. Without it (and without `end`) the card has no footer. */
  actions?: ReactNode;
  /** The footer's right end, after the decision (a question's Skip). Nothing counts down there (ADR 0273). */
  end?: ReactNode;
  /** The object's short title, for the bar ("Enviar e-mail"). */
  what: string;
  /** Its field and footer are a form (a secret): Enter sends it. */
  onSubmit?: () => void;
  /** Overtaken (a newer card took its place): drawn quiet, nothing to do. */
  muted?: boolean;
  /** Its decision is on its way or can't be made any more: what is filled in and clicked turns off, "Ver …" stays. */
  locked?: boolean;
  /** Decided: how it ended takes the place of `actions` and `end`; `body` is then what stays to read. */
  answer?: RequestAnswer;
  /**
   * Decided, in a conversation: the card folds to this one line, `answer`'s time after it, and a click opens it whole
   * with a chevron at its first line's end that folds it back (an answered question: "You answered 3 questions").
   */
  receipt?: ReactNode;
  /**
   * Decided with nothing to say in the footer (a card of several requests: each row says how it ended). `"dated"`:
   * each says when too, so the message's own time leaves, as it does once a card of one request ends with its time.
   */
  ended?: boolean | "dated";
}) {
  const { t, i18n } = useTranslation();
  const dock = useRequestDock();
  const alone = useContext(RequestAloneContext);
  const look = useContext(MessageLookContext);
  const root = useRef<HTMLDivElement>(null);
  const agentId = agent?.id ?? "";
  // With no title of its own it is the agent's formatted words: the bar and the stub say them without their marks.
  const what = heading ? whatProp : plainLine(whatProp);
  const ended = Boolean(over) || Boolean(answer);
  // Nothing waits on the viewer once it is decided.
  const mine = waitsOnMe && !ended;
  // Waiting for the viewer in a conversation, it docks over the composer (`RequestDock`): its message keeps a stub that
  // brings it forward, and it comes back there once decided, as the record of how it ended.
  const docks = Boolean(dock) && mine && !muted && DOCKS.has(kind);
  const docked = useDocked(dock, id, docks);
  // One of the agent's messages: the row or the conversation's header says who asks, so no sky or face of its own.
  // Docked, it stands away from its message, as on a screen of its own: the agent's face, its name and its sky across
  // the dock's header, the dock's controls at its first line's end.
  const inChat = look !== null && !docks;
  // In Bolhas the request is one of the agent's bubbles, everything it holds on the bubble itself (request-card.css).
  const bubbled = look?.style === "bubbles" && !docks;
  const headless = headlessProp && !docks;
  // Answered in a conversation, a card with a receipt shows only it until opened (this reader, this mount).
  const receipted = Boolean(receipt && answer && inChat);
  const [unfolded, setUnfolded] = useState(false);
  // Opened, it folds back from a chevron where the Details one stands, its plate 8 from the card's edge.
  const fold = receipted ? (
    <Button
      variant="ghost"
      size="sm"
      icon="chevronRight"
      iconOnly
      className="rq__chev"
      aria-label={t("choices.fold")}
      aria-expanded
      onClick={() => setUnfolded(false)}
    />
  ) : null;
  // The agent's name leads it in the dock, unless the kind's words already say who asks ("Atlas pergunta a você").
  const who = docks && !(asker && mine) ? (whoProp ?? agent?.name) : whoProp;
  // Answered, it glides from its last height to the new one as its waiting look fades out over it, also when the
  // answered card is another instance (its caller's branches differ): the same request's id carries it over.
  useMorph(root, { key: id, live: !ended });
  // Docked, its root is drawn in the dock once its slot is there: registered again from where it is now.
  useWaitsOnViewer(root, mine ? { id, kind, agentId, runId, what } : null, docks ? docked.slot : null);
  const [openSelf, setOpenSelf] = useState(false);
  const open = openProp ?? openSelf;
  const hideDetails = open && kind === "approval" ? t("approval.hideDetails") : undefined;
  const toggle = () => {
    const next = !open;
    if (openProp === undefined) setOpenSelf(next);
    onOpenChange?.(next);
  };
  // Someone else decides. In chat, their names have undivided space below the request.
  const waitsOnOther = !mine && !ended && Boolean(waitingFor);
  const waitsLine = inChat && waitsOnOther;
  const acts = actions ?? (waitsLine ? undefined : waitsAct);
  // Decided, how it ended takes the buttons' place: one line in its state's color.
  const foot = answer ? (
    <RequestResult answer={answer} />
  ) : (
    (acts || end) && (
      <RequestFoot>
        {acts}
        {end && (
          <ButtonTint color={null}>
            <span className="rq__end ac-tail">{end}</span>
          </ButtonTint>
        )}
      </RequestFoot>
    )
  );
  // Decided, a card with a heading keeps what it is about and folds away what asked; how it ended takes the buttons'
  // place.
  const folded = Boolean(heading && answer);
  const fill = folded ? null : (
    <Locked when={locked}>
      {body}
      {foot}
    </Locked>
  );
  // A message that is only this request, ended with a time of its own (each request's, on a card of several:
  // `ended="dated"`): that time says when, and the message's own leaves (request-card.css).
  const dated = Boolean(alone && ended && (answer?.time || over === "dated"));
  // What it is, in words, while it waits ("Approval request"); in the past once decided. Away from its conversation,
  // what it asks ("Asks for your approval") after who asks.
  const kindWords = ended
    ? askedWords(t, kind, waitsOnMe)
    : inChat
      ? (t as unknown as (key: string) => string)(`ask.card.${kind}`)
      : asker && mine
        ? t("chat.request.asksYou", { name: asker })
        : askKindWords(t, kind, mine && !elsewhere?.neutral);
  // Every card says what it is on its first line, an approval in its conversation too (ADR 0273, addendum of
  // 2026-12-14): one anatomy for every request.
  const topLine = !headless || waitsOnOther;
  // In a conversation a decided card keeps its why over how it ended, as the request read (the addendum's second round).
  const said = (inChat || !folded || (kind === "approval" && open)) && lead != null && lead !== "";
  // An agent asking with no title of its own (a question, the browser it needs you in): its words are what it asks.
  const leadTitles = !heading && ASKS.has(kind) && said;
  const why =
    said && !(inChat && leadTitles) ? (
      <p
        className={
          heading
            ? cx("rq__why", kind === "approval" && !ended && "rq__why--whole")
            : cx("rq__lead", leadTitles && "rq__lead--title")
        }
      >
        {inlineWords(lead, "rq")}
      </p>
    ) : null;
  // "Ver …": in a conversation a chevron at the title line's end (named by its words), elsewhere its words.
  const opens = Boolean(more && !object && (details || onOpenChange));
  const waiting = waitsOnOther && waitingFor ? leading(waitingFor, i18n.language) : null;
  // In a conversation the title and the chevron share the first line. Names never narrow the title.
  const titleWords = heading ? heading.title : leadTitles ? inlineWords(lead, "rq") : topLine ? kindWords : null;
  const titleLine = inChat && (titleWords != null || close || fold || opens) && (
    <div className="rq__top">
      <div className="rq__top-main">
        <span className="rq__top-words">
          {/* Another agent than the conversation's own asks here: who, before what it asks. */}
          {asker && !ended && (
            <>
              <span className="rq__who">{asker}</span>
              {" · "}
            </>
          )}
          {titleWords}
          {source && (
            <span className="rq__source">
              {" · "}
              {source}
            </span>
          )}
        </span>
      </div>
      {(close || fold || opens) && (
        // On the first line, centred on it without making it taller, whatever the words below it (request-card.css).
        <span className="rq__ends">
          {close && <span className="rq__close ac-acts">{close}</span>}
          {fold}
          {opens && (
            <Button
              variant="ghost"
              size="sm"
              icon="chevronRight"
              iconOnly
              className="rq__chev"
              aria-label={hideDetails ?? moreName ?? more}
              aria-expanded={open}
              onClick={toggle}
            />
          )}
        </span>
      )}
    </div>
  );
  const top = inChat ? (
    titleLine
  ) : topLine ? (
    // Away from a conversation, what it is in one quiet line: the agent's face, who asks, the kind's words and where it
    // was asked, then at its end who else decides. No time.
    <div className="rq__head ac-tailrow">
      {!headless && (
        <AgentAvatar
          appearance={lookOf(agent)}
          name={agent?.name ?? ""}
          size="sm"
          className="rq__face"
          state={mine && !elsewhere?.neutral ? "waiting" : undefined}
        />
      )}
      {!headless && (
        <span className="rq__kind">
          {who && (
            <>
              <span className="rq__who">{who}</span>
              {" · "}
            </>
          )}
          {kindWords}
          {source && (
            <span className="rq__source">
              {" · "}
              {source}
            </span>
          )}
        </span>
      )}
      {waiting && <Chip className="rq__chip rq__chip--other ac-tail">{waiting}</Chip>}
      {close && <span className="rq__close ac-acts">{close}</span>}
      {docks && <DockControls id={id} />}
    </div>
  ) : null;
  const rest = (
    <>
      {!heading && why}
      {/* In a conversation the title line holds the title: here only where it acts. */}
      {heading && (!inChat || heading.where) && (
        <div className="rq__heading">
          {!inChat && <b>{heading.title}</b>}
          {heading.where && (
            // The service's mark at the text's size on the words' first line, also when they wrap (the kit's icon line).
            <span className={cx("rq__where", heading.mark ? "ac-iconline" : undefined)}>
              {heading.mark && <span className="rq__where-mark">{heading.mark}</span>}
              <span>{heading.where}</span>
            </span>
          )}
        </div>
      )}
      {heading && why}
      {waitsLine && waiting && (
        <div className="rq__waits ac-tailrow">
          <span>{waiting}</span>
          {waitsAct && <span className="ac-tail">{waitsAct}</span>}
        </div>
      )}
      {preview && !(open && details) && <div className="rq__preview">{preview}</div>}
      {elsewhere?.links}
      {opens && !inChat && (
        <RequestMore open={open} onClick={toggle} name={hideDetails ?? moreName}>
          {hideDetails ?? more}
        </RequestMore>
      )}
      {object && (
        <div className="rq__well">
          {object.logo && <span className="rq__logo">{object.logo}</span>}
          {/* "Ver …" under the words, never a column beside them that would squeeze them. */}
          <span className="rq__wt">
            <b>{object.title}</b>
            {object.detail && <small>{inlineWords(object.detail, "rq-d")}</small>}
            {object.more && (details || onOpenChange) && (
              <RequestMore open={open} onClick={toggle}>
                {object.more}
              </RequestMore>
            )}
          </span>
        </div>
      )}
      {open && details && (
        <div className="rq__details">
          <Locked when={locked}>{details}</Locked>
        </div>
      )}
      {answer && folded && <RequestResult answer={answer} />}
    </>
  );
  // Only what is filled in and sent is the form (laid out as if it weren't there).
  const formed = (filled: ReactNode) =>
    onSubmit ? (
      <form
        className="rq__form"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        {filled}
      </form>
    ) : (
      filled
    );
  if (receipted && !unfolded)
    return (
      // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
      <div
        ref={root}
        className={cx(
          "rq ac-msgcard rq--ended rq--titled rq--receipt",
          alone && "rq--alone",
          dated && "rq--dated",
          bubbled && "rq--bubble ac-msgcard--bubble",
        )}
        role="group"
        aria-label={label}
        data-ask-kind={kind}
      >
        <Button variant="bare" className="rq__receipt" aria-expanded={false} onClick={() => setUnfolded(true)}>
          <span className="rq__receipt-words">
            {receipt}
            {answer?.time && (
              <>
                {" "}
                <span className="rq__result-time">· {answer.time}</span>
              </>
            )}
          </span>
          <Icon name="chevronRight" size={16} className="rq__receipt-chev" />
        </Button>
      </div>
    );
  const card = (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
    <div
      ref={root}
      className={cx(
        "rq ac-msgcard",
        docks && "rq--docked",
        elsewhere && "wait-review",
        muted && "rq--muted",
        ended && "rq--ended",
        heading && "rq--headed",
        folded && "rq--folded",
        // The message's only part: in bubbles, its bubble.
        alone && !docks && "rq--alone",
        // It ended with a time of its own: the message's leaves (in the other looks, its name line's).
        dated && "rq--dated",
        bubbled && "rq--bubble ac-msgcard--bubble",
        // In a conversation: its title line (above).
        inChat && "rq--titled",
      )}
      role="group"
      aria-label={label}
      data-ask-id={ended ? undefined : id}
      data-ask-kind={kind}
      data-ask-mine={mine ? "" : undefined}
      data-open={open && details ? "" : undefined}
    >
      {docks && <CardSky color={colorOf(agent)} seeThrough />}
      {top}
      {rest}
      {formed(fill)}
    </div>
  );
  if (!docks) return card;
  if (elsewhere) return docked.slot ? createPortal(card, docked.slot) : null;
  return (
    <>
      <RequestStub
        ref={docked.stub}
        kind={kind}
        words={kindWords}
        what={what}
        bubbles={look?.style === "bubbles"}
        onShow={() => dock?.show(id)}
      />
      {docked.slot && createPortal(card, docked.slot)}
    </>
  );
}

/**
 * The one row of actions of every card in a conversation, written in this order: the main action (`primary`), one
 * other, the card's ⋯ (`MoreMenu`) with the rest, and last what puts the card away. The main one ends the row
 * (request-card.css) and the others are plates of the card's well.
 */
export function RequestFoot({ children }: { children: ReactNode }) {
  return (
    <div className="rq__foot ac-tailrow">
      <ButtonTint ink color={null}>
        {children}
      </ButtonTint>
    </div>
  );
}

/** What each docked kind is, as a picture at the start of its stub: what it asks, at a glance. */
const STUB_ICONS: Partial<Record<RequestKind, IconName>> = {
  approval: "shield",
  secret: "key",
  question: "question",
  location: "pin",
  browser: "globe",
  desktop: "computer",
  proposal: "bulb",
  agent: "agent",
  code: "code",
  event: "calendar",
};

/** A press brings the request forward. The action and "View" wrap together, then "View" on its own. */
function RequestStub({
  ref,
  kind,
  words,
  what,
  bubbles,
  onShow,
}: {
  ref: Ref<HTMLButtonElement>;
  kind: RequestKind;
  words: string;
  what: string;
  /** Among bubbles (Bolhas): its icon where their words start, its plate on their edge. */
  bubbles: boolean;
  onShow: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Button
      ref={ref}
      variant="bare"
      className={cx("rq-stub ac-iconline", bubbles && "rq-stub--bubbles")}
      onClick={onShow}
    >
      <Icon name={STUB_ICONS[kind] ?? "clock"} size={16} className="rq-stub__icon" />
      <span className="ac-actline">
        <b className="rq-stub__kind">{words}</b>
        <span className="ac-actline">
          {what && <span className="rq-stub__what">{what}</span>}
          <span className="rq-stub__where ac-iconline">
            {t("ask.dock.below")}
            <Icon name="arrowDown" size={14} />
          </span>
        </span>
      </span>
    </Button>
  );
}

/**
 * "Ver …": opens what a request holds back; its arrow turns while it is open. `name`: what a screen reader calls it
 * when its words alone ("Detalhes") would read like another button of the page.
 */
export function RequestMore({
  open,
  onClick,
  name,
  children,
}: {
  open: boolean;
  onClick: () => void;
  name?: string;
  children: ReactNode;
}) {
  return (
    <button type="button" className="rq__more" aria-expanded={open} aria-label={name} onClick={onClick}>
      {children}
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="m4.5 2.5 3.5 3.5-3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    </button>
  );
}

/**
 * How and when a request ended, in the buttons' place. Its reason and remaining actions follow on the same edge.
 */
function RequestResult({ answer }: { answer: RequestAnswer }) {
  return (
    <div className="rq__result" data-tone={answer.done ? "ok" : answer.refused ? "danger" : undefined}>
      <RequestResultLine done={answer.done} refused={answer.refused}>
        {/* The words and when, wrapping as one. */}
        <span>
          <span className="rq__result-text">{answer.text}</span>
          {answer.time && (
            <>
              {" "}
              <span className="rq__result-time">· {answer.time}</span>
            </>
          )}
        </span>
      </RequestResultLine>
      {answer.note && <div className="rq__result-note">{answer.note}</div>}
      {answer.action && <div className="rq__result-acts ac-acts">{answer.action}</div>}
    </div>
  );
}

/** Chat keeps a single text edge, including inside a group. Other surfaces keep their status icon. */
export function RequestResultLine({
  done,
  refused,
  children,
}: {
  done: boolean;
  refused?: boolean | undefined;
  children: ReactNode;
}) {
  const inChat = useContext(MessageLookContext) !== null;
  return (
    <p className={cx("rq__result-line", !inChat && "ac-iconline")}>
      {!inChat && (
        <Icon
          name={done ? "check" : refused ? "close" : "dash"}
          size={16}
          className="rq__result-mark"
          data-done={done || undefined}
        />
      )}
      {children}
    </p>
  );
}

/**
 * A decided request: no card, one event pill in the conversation (`EventPill`). A pixel mark (a square when it went
 * through, a short bar when it was refused, expired or not applied), its words, its time, and its actions in the
 * frame: "Ver …" opens the rest under it.
 */
export function RequestDone({
  done,
  label,
  more,
  action,
  time,
  note,
  morphKey,
  children,
}: {
  /** It went through. */
  done: boolean;
  /** The group's accessible name. */
  label: string;
  /** What the pill leaves out, and the action that opens it (`name`: what a screen reader calls it, if not its words). */
  more?: { label: string; content: ReactNode; name?: string };
  /** Its own actions (Desfazer, Cancelar): `EventPillAction`s. */
  action?: ReactNode;
  /** When it was decided. */
  time?: string;
  /** A quiet line under the pill (when one approved ahead runs, when it ran): a long time never squeezes the words. */
  note?: ReactNode;
  /** The same key as the `RequestOpen` it replaces: it glides and fades from it. */
  morphKey?: string;
  /** The words: what it was and how it ended. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const actions =
    action || more ? (
      <>
        {action}
        {more && (
          <EventPillMore open={open} onClick={() => setOpen((v) => !v)} aria-label={more.name}>
            {more.label}
          </EventPillMore>
        )}
      </>
    ) : undefined;
  return (
    <EventPill
      className="rq-done"
      morphKey={morphKey}
      role="group"
      aria-label={label}
      mark={
        <span className="rq-done__mark" data-done={done || undefined} aria-hidden="true">
          <span />
        </span>
      }
      time={time}
      actions={actions}
      below={
        note || (open && more) ? (
          <>
            {note && <p className="rq-done__note">{note}</p>}
            {open && more && <div className="rq__details">{more.content}</div>}
          </>
        ) : undefined
      }
    >
      <span className="rq-done__text">{children}</span>
    </EventPill>
  );
}

/**
 * A request still waiting, as the same event pill it becomes once decided (`RequestDone`): its words in ink, and
 * - waiting for the viewer (`mine`): the pulsing pixel square (`WaitMark`) and what it asks for as the `primary`
 *   `EventPillAction` ("Connect", "Continue now"), the other actions plain after it;
 * - waiting for someone else (or for something, a computer): a quiet icon and no primary action.
 * Its words stay one sentence: a why, what a proposal gives or a command go under the frame (`below`), or behind
 * "See details" (`more`). Never a card inside it.
 */
export function RequestOpen({
  mine,
  icon = "clock",
  label,
  action,
  menu,
  more,
  below,
  time,
  children,
  className,
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  /** It waits for the viewer: the pulsing mark, and its main action is `primary`. */
  mine: boolean;
  /** The quiet mark while it waits for someone else; `"square"`: the waiting square, still. */
  icon?: IconName | "square";
  /** The group's accessible name (its sentence when that is plain text). */
  label?: string;
  /** Its `EventPillAction`s, the main one first. */
  action?: ReactNode;
  /** The `MenuItem`s behind a ⋯ at the line's end: what can be done that isn't a decision the viewer must make. */
  menu?: ReactNode;
  /** What the pill leaves out, and the action that opens it. */
  more?: { label: string; content: ReactNode };
  /** Always under the frame: the why, what it gives, who may decide. */
  below?: ReactNode;
  time?: string;
  /** The same key as the `RequestDone` that takes its place once decided. */
  morphKey?: string;
  /** The one sentence: what it asks. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const actions =
    action || more || menu ? (
      <>
        {action}
        {more && (
          <EventPillMore open={open} onClick={() => setOpen((v) => !v)}>
            {more.label}
          </EventPillMore>
        )}
        {menu && <MoreMenu>{menu}</MoreMenu>}
      </>
    ) : undefined;
  const under =
    below || (open && more) ? (
      <>
        {open && more && <div className="rq__details">{more.content}</div>}
        {below && <div className="rq-open__below">{below}</div>}
      </>
    ) : undefined;
  return (
    <EventPill
      waiting
      className={className ? `rq-open ${className}` : "rq-open"}
      role="group"
      aria-label={label ?? (typeof children === "string" ? children : undefined)}
      mark={mine ? <WaitMark /> : icon === "square" ? <WaitMark still /> : <Icon name={icon} size={14} />}
      time={time}
      actions={actions}
      below={under}
      {...rest}
    >
      {children}
    </EventPill>
  );
}

/**
 * A card that says one thing and offers its way out, with no request behind it (a plan to pick, an AI to connect, a
 * screen to open): the request card's surface with a title and its detail behind the ⓘ beside it, or the agent's own
 * words leading it (`lead`), one sentence, and the footer's buttons, the main one first.
 */
export function RequestNote({
  title,
  lead,
  label = title,
  hint,
  actions,
  children,
  details,
}: {
  /** In the app's words. */
  title?: string;
  /** The agent's own words at a message's size (an offer's why): what a card with no title leads with. */
  lead?: string;
  /** The group's accessible name: its title by default. */
  label?: string;
  /** Behind the ⓘ beside the title: plain sentences only. */
  hint?: ReactNode;
  /** The footer's kit buttons, as `RequestFoot` takes them. */
  actions?: ReactNode;
  /** The one sentence. */
  children?: ReactNode;
  /** What the sentence's own button opened, under it. */
  details?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
    <div className="rq rq--note ac-msgcard" role="group" aria-label={label}>
      {title && (
        <p className="rq__title">
          <span className="ac-hintline">
            <b>{title}</b>
            {hint && <InfoHint name={t("common.about", { label: title })}>{hint}</InfoHint>}
          </span>
        </p>
      )}
      {lead && <p className="rq__lead">{inlineWords(lead, "rq")}</p>}
      {children && <p className="rq__note">{children}</p>}
      {details && <div className="rq__details">{details}</div>}
      {actions && <RequestFoot>{actions}</RequestFoot>}
    </div>
  );
}

/** The keys a request's answers take: one to nine. */
const CHOICE_KEYS = 9;

/** Number keys pick one of `count` answers while the focus is in the list (never while typing elsewhere). */
function choiceKeys(count: number, pick: (index: number) => void) {
  return (list: HTMLElement | null) => {
    if (!list) return;
    const onKey = (e: KeyboardEvent) => {
      const i = e.metaKey || e.ctrlKey || e.altKey ? null : choiceOfKey(e.key, Math.min(count, CHOICE_KEYS));
      if (i === null) return;
      e.preventDefault();
      pick(i);
    };
    list.addEventListener("keydown", onKey);
    return () => list.removeEventListener("keydown", onKey);
  };
}

/** Words with a link in them, written `[so](address)` or as the address alone. */
const LINKED = /\]\(\S|https?:\/\//;

/**
 * The answers an agent offers, in a request card's body: a list, one a line in the full width with its number key
 * (1 to 9 pick while the focus is in the list), whole sentences wrapping in their line, an answer's `description` a
 * quiet line under its words (its links open: that line then stands beside the answer's button, which still takes a
 * press anywhere else on the plate), and `other` ("Another answer") its last line. `picked`: the answer chosen before, back on
 * its question (a choice card's steps, ADR 0124). Only answers: deciding (approve, accept, create) stays the footer's
 * buttons.
 */
export function RequestChoices({
  choices,
  onPick,
  disabled = false,
  other,
  words,
}: {
  /** `id`: where two may read the same. */
  choices: readonly { id?: string; label: string; description?: string; busy?: boolean; picked?: boolean }[];
  onPick: (index: number) => void;
  disabled?: boolean;
  /** The last line, writing an answer of one's own; none while that field is open. */
  other?: {
    label: string;
    onClick: () => void;
    ref?: Ref<HTMLButtonElement>;
    picked?: boolean;
    /** What was written there before. */
    description?: string;
  };
  /** How an answer's words are drawn (an agent's `code` and **bold**); as they are by default. */
  words?: (text: string, key: string) => ReactNode;
}) {
  const id = useId();
  return (
    <ul
      className="rq__choices"
      aria-keyshortcuts={choices
        .slice(0, CHOICE_KEYS)
        .map((_, i) => String(i + 1))
        .join(" ")}
      ref={choiceKeys(choices.length, (i) => {
        if (!disabled) onPick(i);
      })}
    >
      {choices.map((c, i) => {
        const linked = words && c.description && LINKED.test(c.description);
        return (
          <li key={c.id ?? c.label} className={linked ? "rq__choice-linked" : undefined}>
            <button
              type="button"
              className="rq__choice"
              data-choice=""
              aria-describedby={linked ? `${id}-${i}` : undefined}
              disabled={disabled}
              aria-busy={c.busy || undefined}
              aria-pressed={c.picked}
              onClick={() => onPick(i)}
            >
              {i < CHOICE_KEYS && (
                <span className="rq__key" aria-hidden="true">
                  {i + 1}
                </span>
              )}
              <span className="rq__choice-text">
                {words ? words(c.label, `l${i}`) : c.label}
                {c.description && !linked && (
                  <small className="rq__choice-detail">{words ? words(c.description, `d${i}`) : c.description}</small>
                )}
              </span>
              {c.busy && <Spinner size={14} />}
            </button>
            {linked && (
              <small id={`${id}-${i}`} className="rq__choice-detail">
                {inlineWords(c.description, `d${i}`)}
              </small>
            )}
          </li>
        );
      })}
      {other && (
        <li>
          <button
            ref={other.ref}
            type="button"
            className="rq__choice rq__choice--other"
            disabled={disabled}
            aria-pressed={other.picked}
            onClick={other.onClick}
          >
            <span className="rq__key" aria-hidden="true">
              <Icon name="edit" size={14} />
            </span>
            <span className="rq__choice-text">
              {other.label}
              {other.description && <small className="rq__choice-detail">{other.description}</small>}
            </span>
          </button>
        </li>
      )}
    </ul>
  );
}

/**
 * Waiting for you: a small pixel square outline that pulses inside the conversation (the bar above the composer, the
 * divider, the cards); `still` in lists and chips.
 */
export function WaitMark({ still = false }: { still?: boolean }) {
  return (
    <span className={still ? "rq-wait rq-wait--still" : "rq-wait"} aria-hidden="true">
      <span />
    </span>
  );
}

/** The well's logo tile with an icon of ours (a lock, the browser, a document). */
export function RequestTile({ children }: { children: ReactNode }) {
  return <span className="rq__tile">{children}</span>;
}

/** "Ver" in the bar: the request centered on screen, lit up for a moment. */
export function showRequest(root: HTMLElement | null, id: string, smooth: boolean) {
  const card = Array.from(root?.querySelectorAll<HTMLElement>("[data-ask-id]") ?? []).find(
    (el) => el.dataset.askId === id,
  );
  if (!root || !card) return;
  centerChatItem(root, card, smooth);
  card.classList.remove("rq--flash");
  // Restarts the animation when it is asked for again.
  void card.offsetWidth;
  card.classList.add("rq--flash");
  card.addEventListener("animationend", () => card.classList.remove("rq--flash"), { once: true });
}
