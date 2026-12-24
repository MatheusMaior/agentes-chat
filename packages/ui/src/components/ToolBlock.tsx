import { Fragment, type ReactNode, useContext, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cx } from "../cx";
import { useMorph } from "../motion";
import type { AgentColor } from "./AgentLook";
import { WorkPlace } from "./Message";
import { PixelDone, PixelFail, PixelStop } from "./PixelMarks";
import { PixelSpinner } from "./PixelSpinner";
import { Tip } from "./Tip";

/** A line's state: working on it, done, it failed, or the run was stopped during it. */
export type ToolBlockState = "run" | "done" | "fail" | "stop";

export interface ToolBlockLine {
  key: string;
  state: ToolBlockState;
  /** The app's logo (a connector's mark, or the icon of one of ours). */
  logo: ReactNode;
  /** "Consultando o GitHub…", "Consultou o GitHub". */
  label: string;
  /** What it worked on, in mono after the label, on one line: a file, a pattern, a command (a computer's CLI). */
  target?: string | null;
  /** Grey words after it: the tool's own name or the built-in's label. */
  hint?: string | null;
  /** What it came to, before its time: "+2 −1", "15 passed", "Stopped". */
  meta?: string;
  /** "1,2 s". */
  time?: string;
  /** "×5": several calls of the same kind in a row. */
  count?: string;
  /** Why it failed, under the line. */
  why?: string | null;
  /** Its open view (what it was given and answered, the code and its output); without it the line doesn't open. */
  detail?: ReactNode;
  /** Opens by itself (a call running code shows it as it runs). */
  defaultOpen?: boolean;
}

export type ToolBlockItem = { kind: "line"; line: ToolBlockLine } | { kind: "note"; key: string; node: ReactNode };

export interface ToolBlockHead {
  /** What it does now ("Consultando o banco…"), or "Usou 5 ferramentas" once done. */
  text: string;
  /** Changes when what it does changes: the words slide in again. */
  textKey?: string;
  /** The mark after the text: the spinner while it works. None once done. */
  state?: ToolBlockState;
  /** "4 passos" while it works. */
  count?: string;
  /** "6 s" once done. */
  time?: string;
}

/**
 * The tools of one reply: one line while it works, what it does now, the apps' logos and how
 * many steps; a click opens every call, each with its phrase, the tool in grey, its time and a pixel mark
 * (the orbit, one green pixel, an exclamation), and opens again into what it was given and answered. What the
 * agent said between calls and the messages it read sit among the lines (`note`). A single call (`one`) is its own
 * line, with nothing to open around it: what was said goes in that line's open view.
 */
export function ToolBlock({
  logos,
  head,
  items,
  color,
  label,
  defaultOpen = false,
  onToggle,
  className,
  one = false,
  quiet = false,
}: {
  logos: ReactNode[];
  head: ToolBlockHead;
  items: ToolBlockItem[];
  /** The agent's color: its spinners. */
  color?: AgentColor;
  /** The block's name for screen readers ("O que a Ana fez"). */
  label: string;
  defaultOpen?: boolean;
  /** Opened (load the saved steps) or closed; with `one`, its line. */
  onToggle?: (open: boolean) => void;
  className?: string;
  /** The work is one call: its line in place of the head ("Criou uma rotina", not "Usou 1 ferramenta"). */
  one?: boolean;
  /**
   * Done, in a message: one quiet line, `label` (a lone call's own words) and a chevron, on the name's line where the
   * message has one, else where that line would be; open, its lines are a card under it, before the words.
   */
  quiet?: boolean;
}) {
  const place = useContext(WorkPlace);
  const [open, setOpen] = useState(defaultOpen);
  // Its work finishing (a head that changes, lines that come and go): the block glides to its new height.
  const box = useRef<HTMLElement>(null);
  useMorph(box);
  // Its lines stay once opened, so closing folds them away smoothly.
  const [shown, setShown] = useState(defaultOpen);
  const id = useId();
  const only = one ? items.find((i) => i.kind === "line") : undefined;
  // Closed, it is a quiet line under the words; open, a card in the message's one frame.
  const [lineOpen, setLineOpen] = useState(only?.kind === "line" && only.line.defaultOpen === true);
  if (quiet && place !== undefined) {
    return (
      <QuietTools
        place={place}
        label={label}
        head={head}
        items={items}
        color={color}
        onToggle={onToggle}
        className={className}
        one={one}
      />
    );
  }
  if (only?.kind === "line") {
    const notes = items.flatMap((i) => (i.kind === "note" ? [i] : []));
    const detail =
      notes.length > 0 ? (
        <>
          {notes.map((n) => (
            <p key={n.key} className="ac-tools__note">
              {n.node}
            </p>
          ))}
          {only.line.detail}
        </>
      ) : (
        only.line.detail
      );
    return (
      <section
        ref={box}
        className={cx("ac-tools ac-tools--one", lineOpen && "ac-msgcard", className)}
        aria-label={label}
      >
        <ol className="ac-tools__lines" aria-live="polite">
          <Line
            line={{ ...only.line, detail }}
            color={color}
            onToggle={(next) => {
              setLineOpen(next);
              onToggle?.(next);
            }}
          />
        </ol>
      </section>
    );
  }
  return (
    <section ref={box} className={cx("ac-tools", open && "ac-msgcard", className)} aria-label={label}>
      <button
        type="button"
        className="ac-tools__head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen(!open);
          setShown(true);
          onToggle?.(!open);
        }}
      >
        {logos.length > 0 && <span className="ac-tools__logos">{logos}</span>}
        <span className="ac-tools__now" aria-live="polite">
          <span
            key={head.textKey ?? head.text}
            className={cx("ac-tools__text", head.state === "run" && "ac-tools__shimmer")}
          >
            {head.text}
          </span>
        </span>
        {/* Open, its lines show the steps and the one at work: the head says neither again. */}
        {head.count && !open && <span className="ac-tools__count">{head.count}</span>}
        {head.time && <span className="ac-tools__count">{head.time}</span>}
        {head.state && !open && <Mark state={head.state} color={color} />}
        <Chevron className="ac-tools__chev" />
      </button>
      <div className="ac-tools__fold" id={id} data-folded={!open || undefined}>
        <div>
          {shown && (
            <ol className="ac-tools__lines">
              {items.map((item) =>
                item.kind === "note" ? (
                  <li key={item.key} className="ac-tools__note">
                    {item.node}
                  </li>
                ) : (
                  <Line key={item.line.key} line={item.line} color={color} />
                ),
              )}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * A done reply's work in a message (`ToolBlock`'s `quiet`, ADR 0273, addendum of 2026-12-14, second round): one quiet
 * line, its words and a chevron, faint as the name's line it stands on (the message's `WorkPlace`) or where that line
 * would be (a grouped row, a conversation with no names, Compact after the words). Open, its lines are a card under it,
 * before the words; a lone call's line opens on what it was given and answered at once. Its lines stay once opened, so
 * closing folds them away smoothly; closed on the name's line, it takes no room between the name and the words.
 */
function QuietTools({
  place,
  label,
  head,
  items,
  color,
  onToggle,
  className,
  one,
}: {
  place: HTMLElement | null;
  label: string;
  /** What the block's head would say ("Usou 4 ferramentas", "6 s"): the line's description for screen readers. */
  head: ToolBlockHead;
  items: ToolBlockItem[];
  color: AgentColor | undefined;
  onToggle: ((open: boolean) => void) | undefined;
  className: string | undefined;
  one: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false);
  const box = useRef<HTMLElement>(null);
  useMorph(box);
  const id = useId();
  const only = one ? items.find((i) => i.kind === "line") : undefined;
  const lone = only?.kind === "line" ? only.line : null;
  const notes = items.flatMap((i) => (i.kind === "note" ? [i] : []));
  const lines: ToolBlockItem[] = lone
    ? [
        {
          kind: "line",
          line: {
            ...lone,
            defaultOpen: true,
            detail:
              notes.length > 0 ? (
                <>
                  {notes.map((n) => (
                    <p key={n.key} className="ac-tools__note">
                      {n.node}
                    </p>
                  ))}
                  {lone.detail}
                </>
              ) : (
                lone.detail
              ),
          },
        },
      ]
    : items;
  const via = (
    <button
      type="button"
      className="ac-tools__via"
      aria-expanded={open}
      aria-controls={id}
      aria-description={
        lone ? undefined : [head.text === label ? null : head.text, head.time].filter(Boolean).join(", ") || undefined
      }
      onClick={() => {
        setOpen(!open);
        setShown(true);
        onToggle?.(!open);
      }}
    >
      {lone ? lone.label : label}
      {lone?.state === "fail" && <Mark state="fail" color={color} />}
      <Chevron className="ac-tools__chev" />
    </button>
  );
  return (
    <>
      {place && createPortal(via, place)}
      <section
        ref={box}
        className={cx("ac-tools ac-tools--quiet", place && "ac-tools--away", className)}
        aria-label={label}
        data-open={open || undefined}
      >
        {!place && via}
        <div className={cx("ac-tools__fold", open && "ac-msgcard")} id={id} data-folded={!open || undefined}>
          <div>
            {shown && (
              <ol className="ac-tools__lines">
                {lines.map((item) =>
                  item.kind === "note" ? (
                    <li key={item.key} className="ac-tools__note">
                      {item.node}
                    </li>
                  ) : (
                    <Line key={item.line.key} line={item.line} color={color} />
                  ),
                )}
              </ol>
            )}
          </div>
        </div>
      </section>
    </>
  );
}

function Line({
  line,
  color,
  onToggle,
}: {
  line: ToolBlockLine;
  color?: AgentColor;
  onToggle?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(line.defaultOpen === true);
  // Open while it runs (its code), it folds when the call ends; a click opens it again.
  const running = useRef(line.state === "run");
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the call ending folds it, not a new callback
  useEffect(() => {
    if (running.current && line.state !== "run" && open) {
      setOpen(false);
      onToggle?.(false);
    }
    running.current = line.state === "run";
  }, [line.state]);
  const id = useId();
  const opens = Boolean(line.detail);
  const body = (
    <>
      <span className="ac-tools__logo">{line.logo}</span>
      <span className="ac-tools__label">
        {(line.meta || line.count) && (
          // First, as it floats to the end of the words' first line: the words wrap under it, on the card's width.
          <span className="ac-tools__meta">
            {line.meta && <span className="ac-tools__time">{line.meta}</span>}
            {line.count && <span className="ac-tools__time">{line.count}</span>}
          </span>
        )}
        <b className={line.state === "run" ? "ac-tools__shimmer" : undefined}>{line.label}</b>
        {line.target && (
          <>
            {" "}
            <code className="ac-tools__target" title={line.target}>
              {line.target}
            </code>
          </>
        )}
        {line.hint && (
          <>
            {" "}
            <small>
              {/* A tool's snake_case name breaks after its underscores, never inside a word. */}
              {[...line.hint.matchAll(/[^_]+_*|_+/g)].map((part) => (
                <Fragment key={part.index}>
                  {Boolean(part.index) && <wbr />}
                  {part[0]}
                </Fragment>
              ))}
            </small>
          </>
        )}
      </span>
      <Mark state={line.state} color={color} />
      {opens ? <Chevron className="ac-tools__linechev" /> : <span className="ac-tools__linechev" />}
    </>
  );
  return (
    <li className="ac-tools__line" data-s={line.state}>
      {/* How long it took is no glance fact: the kit's tip says it (hover, the keys' focus, a tap or a long press). */}
      {opens ? (
        <Tip button look="ac-msg__tip" tip={line.time}>
          <button
            type="button"
            className="ac-tools__row"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => {
              setOpen(!open);
              onToggle?.(!open);
            }}
          >
            {body}
          </button>
        </Tip>
      ) : line.time ? (
        <Tip look="ac-msg__tip" tip={line.time} className="ac-tools__row" tabIndex={0} aria-description={line.time}>
          {body}
        </Tip>
      ) : (
        <p className="ac-tools__row">{body}</p>
      )}
      {line.why && <p className="ac-tools__why">{line.why}</p>}
      {open && opens && (
        <div className="ac-tools__detail" id={id}>
          {line.detail}
        </div>
      )}
    </li>
  );
}

/**
 * A card of one line that leads somewhere instead of opening (a code session's line to its screen, ADR 0215): a tool
 * line's look and size (`.ac-tools--one`), so it lines up with the tools block beside it; the whole line is the
 * button, and what it does reads on the right, where a call's time goes.
 */
export function ToolLink({
  logo,
  label,
  target,
  action,
  onClick,
  className,
}: {
  logo: ReactNode;
  label: string;
  /** What it acted on (an address): in the line's tip (the kit's `Tip`), never spelled out on it. */
  target?: string | null;
  /** "Ver na Tela". */
  action: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <section className={cx("ac-tools ac-tools--one", className)} aria-label={target ? `${label} ${target}` : label}>
      <ol className="ac-tools__lines">
        <li className="ac-tools__line">
          <Tip button look="ac-msg__tip" tip={target ?? undefined}>
            <button type="button" className="ac-tools__row" onClick={onClick}>
              <span className="ac-tools__logo">{logo}</span>
              <span className="ac-tools__label">
                <span className="ac-tools__meta">
                  <span className="ac-tools__time">{action}</span>
                </span>
                <b>{label}</b>
              </span>
              <Chevron className="ac-tools__linechev" />
            </button>
          </Tip>
        </li>
      </ol>
    </section>
  );
}

/** The pixel marks: the orbit while it works, one green pixel when done, an exclamation if it failed. */
function Mark({ state, color }: { state: ToolBlockState; color?: AgentColor }) {
  return (
    <span className="ac-tools__mark">
      {state === "run" ? (
        <PixelSpinner size={14} color={color} />
      ) : state === "done" ? (
        <PixelDone size={14} />
      ) : state === "fail" ? (
        <PixelFail size={14} />
      ) : (
        <PixelStop size={12} dim />
      )}
    </span>
  );
}

function Chevron({ className }: { className: string }) {
  return (
    <svg className={className} width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="m4.5 2.5 3.5 3.5-3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}
