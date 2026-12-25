import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  type FocusEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CardMore, useCardCut } from "../components/CardMore";
import { CloseButton } from "../components/CloseButton";
import { InfoHint } from "../components/InfoHint";
import { Menu, MenuRadioGroup } from "../components/Menu";
import { cx } from "../cx";
import { DarkSurface, useDarkTheme } from "../hooks/useDarkTheme";
import { Icon } from "../icons/Icon";
import { DitherLine } from "./ChartPieces";
import { CustomButtons, type CustomHandlers, hasTape } from "./CustomBody";
import { formatWidgetNumber, seriesTip } from "./format";
import { useGroundDither } from "./ground";
import {
  type GroundTones,
  groundTones,
  isDarkGround,
  restTone,
  standaloneReading,
  type WidgetBoardMode,
  type WidgetLook,
  wideWidgetNote,
  widgetCardLook,
} from "./look";
import { type KpiWidgetSpec, kpiText, noteOfSpec, type WidgetSpec, type WidgetStatus } from "./spec";
import { type WidgetColor, widgetTileVars } from "./tiles";
import { Delta, WidgetBody, type WidgetWords } from "./WidgetBody";
import { WidgetSizeGlyph } from "./WidgetGlyph";

/** "Organize" on a board: the size menu, remove, and the grip to drag (or move with the arrow keys). */
export interface WidgetOrganize {
  /** "Size". */
  sizeLabel: string;
  /** The size now (`sizes`' `value`). */
  size: string;
  /** The size now as it reads on the button: "4 × 3". */
  sizeText: string;
  /** Every size it can take, in the board's cells (ADR 0135 §23), each drawn on the board in its menu. */
  sizes: { value: string; label: string; w: number; h: number }[];
  removeLabel: string;
  /** "Drag to move". */
  dragLabel: string;
  onSize: (size: string) => void;
  onRemove: () => void;
  /** The grip's arrow keys: one place earlier (-1) or later (1). Without it (or `grip`), only for the pointer. */
  onMove?: (delta: -1 | 1) => void;
  /** The board's drag on the grip (its keys, `data-grip`), in place of `onMove`'s arrows. */
  grip?: ButtonHTMLAttributes<HTMLButtonElement> & { "data-grip"?: string };
}

export type WidgetCardProps = {
  title: string;
  spec: WidgetSpec | null;
  status: WidgetStatus;
  /** The agent who looks after it: its color, as `AgentAvatar` takes it. */
  color: string;
  /** Its size in the board's cells (ADR 0135 §23): `w` of 8 columns, `h` rows. */
  size: { w: number; h: number };
  locale: string;
  /**
   * Who looks after it: its face in its tile (an `AgentAvatar` 16 high, `xs` and framed, wearing its aura while it
   * works on the widget). On a board it stays by the title. A standalone card can use `peek`, the agent without
   * its tile, beside a speech bubble or peeking over the card's top edge.
   */
  agent: { face: ReactNode; peek?: ReactNode; portrait?: (dark: boolean) => ReactNode; name: string };
  /**
   * When its data was read ("54 min ago"), in the head's corner; the head's buttons take its place under the pointer.
   * Not with a look: its agent's face has the corner (the panel says when).
   */
  when?: string | undefined;
  /** While it builds or updates: what its agent is doing now ("reading GitHub"), after its name in the foot. */
  step?: string | undefined;
  /** The foot's words while it works and no step is known. */
  working?: { building: string; updating: string };
  /** In the foot in place of the agent's line: what its update waits on (and what ends the wait sooner). */
  footer?: ReactNode;
  /**
   * After a failure, the agent's word in its balloon (ADR 0135 §22): a short line (`line`, "I couldn't update this"),
   * why behind its ⓘ (`detail`, the whole reason: the panel's history says it too), and the way out beside the balloon
   * (`action`: Resolve, Connect), or under it with no room for both. `footer` wins over it.
   */
  failure?: { line: string; detail?: string; action?: ReactNode } | undefined;
  /** The words a few kinds draw with (a funnel's "went on", the days' key). */
  words?: WidgetWords;
  /** The head's own buttons (Update now, its menu), shown on hover and focus. */
  actions?: ReactNode;
  /** The title opens the widget (its panel). */
  onOpen?: () => void;
  /** On a board in Organize: its controls in place of `actions`. */
  organize?: WidgetOrganize | null;
  /**
   * In a fixed-height tile (board or reply), "See more" opens the whole widget. A custom tile puts the affordance
   * in the title because its own controls can take up most of the space below the reading.
   */
  board?: CardBoardLabels;
  /** Its look (ADR 0324 §1): a ground, a voice and a texture. Null or absent, the standard card. */
  look?: WidgetLook | null | undefined;
  /** Both board modes keep the agent beside the title. Replies and open cards omit this (ADR 0324 §3). */
  boardMode?: WidgetBoardMode | undefined;
  /** A detail panel already supplies the heading and the refresh action. */
  inPanel?: boolean;
  /** The widget is also open in its side panel. */
  on?: boolean;
  /** A custom widget's buttons and ticks (ADR 0324 §5): without them, they wait. */
  custom?: CustomHandlers | undefined;
  className?: string;
} & Omit<HTMLAttributes<HTMLElement>, "title" | "color">;

/** A card on a board: "See more" and what it hides, for screen readers ("5 more"). */
export interface CardBoardLabels {
  seeMore: string;
  hidden: (count: number) => string;
}

const FLASH_MS = 1200;

/**
 * A widget on a board (ADR 0135, ADR 0324). Its agent stays by the title with a short balloon underneath.
 * The reading follows, then a custom widget's actions or a number's trend. During updates the last data stays
 * readable while the balloon says what the agent is doing. On failure the balloon says why, with a way out.
 * A standalone card shows the full ground and voice, with the agent speaking beside the reading.
 */
export function WidgetCard({
  title,
  spec,
  status,
  color,
  size,
  locale,
  agent,
  when,
  step,
  working,
  footer,
  failure,
  words,
  actions,
  onOpen,
  organize,
  board,
  look: savedLook,
  boardMode,
  inPanel = false,
  on = false,
  custom,
  className,
  style,
  onClick,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onBlur,
  ...rest
}: WidgetCardProps) {
  const dark = useDarkTheme();
  const flash = useFlash(spec);
  const ground = useRef<HTMLSpanElement>(null);
  // A board keeps its colors even when its side panel opens.
  const [near, setNear] = useState(false);
  const [keyed, setKeyed] = useState(false);
  const { look, resting, lit, reading: layout } = widgetCardLook(spec, savedLook, boardMode);
  const looked = Boolean(look);
  const openable = (boardMode || board) && !organize && onOpen;
  // The fixed height of a reply keeps the compact speaker and all actions within reach.
  const reading = !board && !boardMode && !footer && status === "ok" ? layout : null;
  const score =
    reading === "score" || (!!boardMode && layout === "score" && !footer && status !== "building" && !organize);
  const portrait = reading === "agent" && agent.portrait;
  useGroundDither(ground, resting, resting && (near || keyed || on));
  const shade = look ? lookShade(look, lit, dark) : null;
  const chart = shade?.chart;
  const tone = useMemo<WidgetColor>(() => (chart ? [chart, chart] : color), [chart, color]);
  const body = useRef<HTMLDivElement>(null);
  const capped = Boolean(board) && !organize;
  const customTile = spec?.kind === "custom";
  const cut = useCardCut(body, capped && Boolean(onOpen), customTile ? 12 : undefined);
  const expand =
    customTile && board && cut.cut
      ? cut.hidden
        ? `${board.seeMore}, ${board.hidden(cut.hidden)}`
        : board.seeMore
      : undefined;
  // The peeking face is drawn once the pointer first comes (a frame later, so its first rise animates too).
  const [peek, setPeek] = useState<"none" | "mounted" | "on">("none");
  useEffect(() => {
    if (peek !== "mounted") return;
    const frame = requestAnimationFrame(() => setPeek("on"));
    return () => cancelAnimationFrame(frame);
  }, [peek]);
  const busy = status === "building" || status === "updating";
  // After a failure the agent says why in place of its note (ADR 0135 §22); a wait's foot says it instead.
  const failed = !footer && failure ? failure : null;
  const line = failed
    ? failed.line
    : busy
      ? (step ?? (status === "building" ? working?.building : working?.updating))
      : noteOfSpec(spec);
  // On the board the speaker stays beside the title, even when a refresh replaces the note or clears it.
  const anchored = !!boardMode && !organize && !inPanel;
  const change = reading === "score" && spec?.kind === "kpi" && line ? spec.delta : null;
  const balloon =
    !footer && line ? (
      <div className="wg__say" role={busy || failed ? "status" : undefined} data-busy={busy || undefined}>
        <p className="wg__saybub" title={failed || busy || inPanel ? undefined : line}>
          {!anchored && (
            <span className="wg__sayface" aria-hidden="true">
              {(lit || inPanel) && !busy ? (agent.peek ?? agent.face) : agent.face}
            </span>
          )}
          <span className="ac-visually-hidden">{`${agent.name}: `}</span>
          <span className="wg__line">{line}</span>
          {failed?.detail && <InfoHint name={failed.line}>{failed.detail}</InfoHint>}
        </p>
        {change && <Delta delta={change} />}
        {failed?.action ? <span className="wg__sayact">{failed.action}</span> : null}
      </div>
    ) : null;
  const grip = (e: KeyboardEvent<HTMLButtonElement>) => {
    const delta =
      e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0;
    if (!delta || !organize?.onMove) return;
    e.preventDefault();
    organize.onMove(delta);
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the title button handles Enter and Space, this just extends the pointer target
    <article
      className={cx("ac-card wg", className)}
      data-state={status}
      data-kind={spec?.kind}
      data-w={size.w}
      data-h={size.h}
      data-organize={organize ? "" : undefined}
      data-capped={capped || undefined}
      data-cut={cut.cut || undefined}
      data-peek={peek === "on" || undefined}
      data-look={look?.ground}
      data-voice={lit ? look?.voice : undefined}
      data-texture={lit ? look?.texture : undefined}
      data-calm={resting || undefined}
      data-anchored={anchored || undefined}
      data-board-reading={anchored && !footer && status !== "building" ? standaloneReading(spec) : undefined}
      data-panel={inPanel || undefined}
      data-openable={openable ? "" : undefined}
      data-lit={lit || undefined}
      data-reading={reading ?? undefined}
      data-score={score || undefined}
      data-portrait={Boolean(portrait) || undefined}
      data-wide-note={(portrait && wideWidgetNote(line)) || undefined}
      aria-label={title}
      aria-busy={busy || undefined}
      style={{ ...widgetTileVars(tone, shade?.dark ?? dark), ...(shade ? lookVars(shade.tones) : null), ...style }}
      onClick={(e) => {
        onClick?.(e);
        // The title is the native keyboard target. A pointer can also open the reading or the empty space around it.
        // Leave text selection, controls, chart inspection and clicks in a portalled menu alone.
        if (!openable || e.defaultPrevented || e.button !== 0 || !(e.target instanceof Element)) return;
        if (
          !e.currentTarget.contains(e.target) ||
          e.target.closest("button, a, input, label, [role=group], [role=checkbox], [role=button]")
        )
          return;
        const selection = e.currentTarget.ownerDocument.getSelection();
        if (selection && !selection.isCollapsed && e.currentTarget.contains(selection.anchorNode)) return;
        openable();
      }}
      onPointerEnter={(e) => {
        if (peek === "none" && !organize && !inPanel && !boardMode && !looked && e.pointerType === "mouse")
          setPeek("mounted");
        if (resting) setNear(true);
        onPointerEnter?.(e);
      }}
      onPointerLeave={(e) => {
        if (resting) setNear(false);
        onPointerLeave?.(e);
      }}
      onFocus={(e) => {
        if (resting && focusVisible(e)) setKeyed(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        if (resting && !e.currentTarget.contains(e.relatedTarget as Node | null)) setKeyed(false);
        onBlur?.(e);
      }}
      {...rest}
    >
      {look && <span ref={ground} className="wg__ground" aria-hidden="true" />}
      {/* A custom widget's warning tape, along the card's own foot (under the content, over its ground). */}
      {status !== "building" && hasTape(spec) && <span className="wc-tape" aria-hidden="true" />}
      <DarkSurface.Provider value={shade?.dark ?? null}>
        {peek !== "none" && !organize && (
          <span className="wg__peek" aria-hidden="true">
            <span>{agent.peek ?? agent.face}</span>
          </span>
        )}
        {!inPanel && (
          <div className="wg__head">
            {anchored && (
              <span className="wg__face" title={agent.name}>
                <span aria-hidden="true">{agent.face}</span>
                {!balloon && <span className="ac-visually-hidden">{agent.name}</span>}
              </span>
            )}
            {onOpen && !organize ? (
              <button type="button" className="wg__title" onClick={onOpen} title={expand} aria-description={expand}>
                {expand && <Icon name="expand" size={16} inline />}
                {title}
              </button>
            ) : (
              <span className="wg__title">{title}</span>
            )}
            {when && status === "ok" && !organize && !looked && <span className="wg__time">{when}</span>}
            {looked && !portrait && !anchored && !organize && (footer || !line) && (
              <span className="wg__by">
                <span aria-hidden="true">{agent.face}</span>
                <span className="ac-visually-hidden">{agent.name}</span>
              </span>
            )}
            {organize ? (
              <span className="wg__arr">
                <Menu
                  label={organize.sizeLabel}
                  align="end"
                  className="wg-sizes"
                  trigger={
                    <button
                      type="button"
                      className="wg__size"
                      aria-label={`${organize.sizeLabel}: ${organize.sizeText}`}
                      title={organize.sizeLabel}
                    >
                      {organize.sizeText}
                    </button>
                  }
                >
                  <MenuRadioGroup
                    label={organize.sizeLabel}
                    value={organize.size}
                    onValueChange={organize.onSize}
                    options={organize.sizes.map((s) => ({
                      value: s.value,
                      label: s.label,
                      leading: <WidgetSizeGlyph w={s.w} h={s.h} />,
                    }))}
                  />
                </Menu>
                <CloseButton label={organize.removeLabel} onClick={organize.onRemove} />
                {organize.onMove || organize.grip ? (
                  <button
                    type="button"
                    className="wg__grip"
                    aria-label={organize.dragLabel}
                    title={organize.dragLabel}
                    {...organize.grip}
                    onKeyDown={organize.grip?.onKeyDown ?? grip}
                  >
                    <Icon name="grip" size={16} />
                  </button>
                ) : (
                  <span className="wg__grip" title={organize.dragLabel}>
                    <Icon name="grip" size={16} />
                  </span>
                )}
              </span>
            ) : (
              actions && <span className="wg__acts">{actions}</span>
            )}
          </div>
        )}
        {anchored && balloon}
        <div ref={body} className={cx("wg__body", flash && "wg__flash")}>
          <WidgetBody
            spec={spec}
            status={status}
            color={tone}
            size={size}
            locale={locale}
            sparkApart
            score={score}
            deltaApart={Boolean(change)}
            label={title}
            withNote={false}
            words={words}
            custom={custom}
            customApart
          />
          {board && !customTile && cut.cut && onOpen && (
            <CardMore
              label={board.seeMore}
              hiddenLabel={cut.hidden ? board.hidden(cut.hidden) : undefined}
              hidden={cut.hidden}
              onOpen={onOpen}
            />
          )}
        </div>
        {portrait ? (
          <div className="wg__speaker">
            <span className="ac-visually-hidden">{agent.name}</span>
            {line && <span className="wg__line">{line}</span>}
            <span className="wg__portrait" aria-hidden="true">
              {portrait(shade?.dark ?? dark)}
            </span>
          </div>
        ) : (
          !anchored && balloon
        )}
        {/* A custom widget's buttons close it: a cut card fades its parts, never its buttons. */}
        {spec?.kind === "custom" && status !== "building" && (
          <CustomButtons spec={spec} locale={locale} handlers={custom} />
        )}
        <WidgetBleed
          spec={status === "building" ? null : spec}
          color={tone}
          size={size}
          locale={locale}
          label={title}
        />
        {footer ? (
          <div className="wg__foot wg__foot--note">{footer}</div>
        ) : line || looked || anchored ? null : (
          <div className="wg__foot wg__rest">
            <span className="wg__sayface">{agent.face}</span>
            <b className="wg__name">{agent.name}</b>
          </div>
        )}
      </DarkSurface.Provider>
    </article>
  );
}

/**
 * What a look gives the card now (ADR 0324 §3): its ground's tones in the reader's theme, whether what is drawn on it
 * draws as on a dark card, and its charts' tone: the ground's own once lit, else the tone it keeps on the standard
 * card.
 */
function lookShade(look: WidgetLook, lit: boolean, dark: boolean) {
  const tones = groundTones(look.ground, dark);
  return {
    tones,
    dark: lit ? isDarkGround(look.ground, dark) : dark,
    chart: lit ? tones.accent : restTone(look.ground, dark),
  };
}

/** The ground's tones as the card's variables (`--wl-*`), read once it is lit. */
function lookVars(t: GroundTones): CSSProperties {
  return {
    "--wl-ground": t.ground,
    "--wl-ink": t.ink,
    "--wl-muted": t.muted,
    "--wl-accent": t.accent,
    "--wl-ring": t.ring,
    "--wl-plate": t.plate,
    "--wl-go": t.go,
    "--wl-go-ink": t.goInk,
    "--wl-line": t.line,
    "--wl-good": t.good,
    "--wl-bad": t.bad,
  } as CSSProperties;
}

/** Whether focus came by the keyboard (a click's focus leaves a calm card at rest once the pointer goes). */
function focusVisible(e: FocusEvent<HTMLElement>): boolean {
  try {
    return e.target.matches(":focus-visible");
  } catch {
    return false;
  }
}

/** A number whose trend line is drawn apart from its body (`sparkApart`): null for anything else. */
function sparkOf(spec: WidgetSpec | null): (KpiWidgetSpec & { spark: number[] }) | null {
  return spec?.kind === "kpi" && spec.spark && spec.spark.length > 1 ? { ...spec, spark: spec.spark } : null;
}

/**
 * A number's trend edge to edge over the agent's foot (or at a preview's bottom): as tall as the card's free height,
 * so no empty band stands between the number and its line, its dither fading out a little over the foot's hairline,
 * its last point's square inside the card. Hover, tap or the arrow keys show a point's value (and its date, given
 * `sparkLabels`) in the chat's tip. Null for any other kind.
 */
export function WidgetBleed({
  spec,
  color,
  size,
  locale,
  label,
}: {
  spec: WidgetSpec | null;
  color: WidgetColor;
  size: { w: number; h: number };
  locale: string;
  /** The widget's title: the trend's name for a screen reader. */
  label?: string;
}) {
  const kpi = sparkOf(spec);
  if (!kpi) return null;
  return (
    <div className="wg__bleed">
      <DitherLine
        className="wk-spark"
        values={kpi.spark}
        color={color}
        // At the least: what a 2-row card has left under a number, its balloon and a two-line wait (ADR 0135 §23).
        height={size.h >= 4 ? 120 : 40}
        bleed
        dot
        fill
        tip={seriesTip(kpi.sparkLabels, kpi.spark, (v) => kpiText(kpi, formatWidgetNumber(v, locale)))}
        label={label}
      />
    </div>
  );
}

/** True for a moment after the data changed (not on the first draw). */
function useFlash(spec: WidgetSpec | null): boolean {
  const key = spec ? JSON.stringify(spec) : "";
  const before = useRef(key);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (before.current === key) return;
    const had = before.current !== "";
    before.current = key;
    if (!had || !key) {
      setOn(false);
      return;
    }
    setOn(true);
    const timer = setTimeout(() => setOn(false), FLASH_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return on;
}
