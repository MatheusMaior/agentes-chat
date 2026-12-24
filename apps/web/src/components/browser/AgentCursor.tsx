import {
  AGENT_ARROW,
  type CountedPointer,
  CURSOR_IDLE_MS,
  CURSOR_MARKS,
  type CursorLook,
  type CursorSpot,
  cursorLook,
  cursorSolves,
  cursorTagFlips,
  cursorTagLifts,
  glideMs,
  glidePoint,
  glideStart,
  pixelCells,
  pointerAtRest,
} from "@agenteschat/client";
import { actionTone } from "@agenteschat/ui";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import "./agent-cursor.css";

interface AgentCursorProps {
  agentId: string;
  name: string;
  /** The agent's color (its name in the palette). */
  color: string | undefined;
  /** Where its pointer last went; `n` changes with every gesture. Null draws nothing. */
  pointer: CountedPointer | null;
  /** Since when an automatic verification of its solves (`captchaSolvingSince`); null for none. */
  solving?: number | null;
}

/**
 * The agent's cursor over the picture of its page (ADR 0040 §7.2): a pixel arrow in the agent's color, the size of
 * the system's own, going to each point the computer says as the gesture starts. Beside its head a mark shows what the
 * gesture is (a caret while it types, chevrons while it scrolls, a spinner while it waits, an arrow to a page it
 * opens), a click rings, a drag holds the arrow down, and the bubble under it says it in a few words, then the
 * agent's name once it rests, dimmed, after a quiet while (a gesture already over when shown is placed there at
 * once). Drawn here, over the picture, never in the page: the page has no pointer of its own (the agent's input goes
 * straight to it), and the agent's own screenshots stay clean. Decoration: the steps beside it say what it does.
 * While a verification solves (`cursorSolves`) it shows a shield and says so, at full strength, and the widget the
 * computer pointed it at is outlined until the form goes.
 */
export function AgentCursor({ agentId, name, color, pointer, solving = null }: AgentCursorProps) {
  const reduced = usePrefersReducedMotion();
  const cursor = useRef<HTMLSpanElement>(null);
  const at = useRef<CursorSpot | null>(null);
  const [rings, setRings] = useState<{ key: number; x: number; y: number }[]>([]);
  const [look, setLook] = useState({
    press: false,
    active: false,
    idle: false,
    placed: false,
    flip: false,
    lift: false,
  });
  const ratio = pointer ? pointer.height / pointer.width : 1;

  const place = (p: CursorSpot) => {
    at.current = p;
    const el = cursor.current;
    if (!el) return;
    el.style.left = `${p.x * 100}%`;
    el.style.top = `${p.y * 100}%`;
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: one run per gesture (`n`), reading the newest point.
  useLayoutEffect(() => {
    if (!pointer) return;
    const to = { x: pointer.x / pointer.width, y: pointer.y / pointer.height };
    const box = cursor.current?.parentElement;
    const [wide, tall] = [box?.clientWidth ?? 0, box?.clientHeight ?? 0];
    const edges = { flip: cursorTagFlips(to.x * wide, wide), lift: cursorTagLifts(to.y * tall, tall) };
    if (pointerAtRest(pointer, Date.now())) {
      place(to);
      // Measuring its frame computed its style at full strength: `placed` keeps it from fading down from there.
      setLook({ press: false, active: false, idle: true, placed: true, ...edges });
      return;
    }
    const { presses } = cursorLook(pointer.act);
    const from = glideStart(at.current, to);
    const timers: ReturnType<typeof setTimeout>[] = [];
    let frame = 0;
    setLook({ press: false, active: true, idle: false, placed: false, ...edges });
    const arrived = () => {
      place(to);
      const ring = (delay: number) =>
        timers.push(setTimeout(() => setRings((r) => [...r, { key: pointer.n * 2 + (delay ? 1 : 0), ...to }]), delay));
      if (presses > 0) {
        ring(0);
        setLook((l) => ({ ...l, press: true }));
        timers.push(setTimeout(() => setLook((l) => ({ ...l, press: false })), 140));
      }
      if (presses === 2) ring(150);
      timers.push(setTimeout(() => setLook((l) => ({ ...l, active: false, idle: true })), CURSOR_IDLE_MS));
    };
    const ms = glideMs(Math.hypot(to.x - from.x, (to.y - from.y) * ratio));
    if (reduced) arrived();
    else {
      const t0 = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - t0) / ms);
        if (t >= 1) return arrived();
        place(glidePoint(from, to, t, ratio));
        frame = requestAnimationFrame(step);
      };
      place(from);
      frame = requestAnimationFrame(step);
    }
    return () => {
      cancelAnimationFrame(frame);
      for (const id of timers) clearTimeout(id);
    };
  }, [pointer?.n, reduced]);

  // Rings that never ended (a hidden tab runs no animation) don't pile up.
  useEffect(() => {
    if (rings.length > 4) setRings((r) => r.slice(-2));
  }, [rings.length]);

  if (!pointer) return null;
  const solves = cursorSolves(pointer, solving);
  // A solve pointer whose attempt is over is a plain point: the agent's name.
  const gesture = cursorLook(solves ? "solve" : pointer.act === "solve" ? "move" : pointer.act);
  const box = solves && pointer.act === "solve" ? pointer.box : undefined;
  const frame = {
    aspectRatio: `${pointer.width} / ${pointer.height}`,
    width: `min(100cqw, 100cqh * ${pointer.width / pointer.height})`,
    "--cursor": actionTone(color),
  } as CSSProperties;
  return (
    <span className="brw-cur-layer" aria-hidden="true">
      <span className="brw-cur-frame" style={frame}>
        {box && (
          <span
            className="brw-cur-solve"
            style={{
              left: `${(box.x / pointer.width) * 100}%`,
              top: `${(box.y / pointer.height) * 100}%`,
              width: `${(box.width / pointer.width) * 100}%`,
              height: `${(box.height / pointer.height) * 100}%`,
            }}
          />
        )}
        {rings.map((r) => (
          <span
            key={r.key}
            className="brw-cur-ring"
            style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%` }}
            onAnimationEnd={() => setRings((all) => all.filter((x) => x.key !== r.key))}
          />
        ))}
        <span
          ref={cursor}
          className={[
            "brw-cur",
            (look.press || (look.active && gesture.held)) && "is-press",
            look.idle && !solves && "is-idle",
            solves && "is-solving",
            look.placed && "is-placed",
            look.flip && "is-flip",
            look.lift && "is-lift",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <CursorMark
            agentId={agentId}
            name={name}
            gesture={look.active || solves ? { ...gesture, n: pointer.n } : undefined}
          />
        </span>
      </span>
    </span>
  );
}

/** A pixel grid of the cursor's (`AGENT_ARROW`, `CURSOR_MARKS`), one CSS pixel a cell. */
export function CursorPixels({ rows, className }: { rows: readonly string[]; className?: string }) {
  const wide = rows[0]?.length ?? 0;
  return (
    <svg
      className={className}
      width={wide}
      height={rows.length}
      viewBox={`0 0 ${wide} ${rows.length}`}
      shapeRendering="crispEdges"
      role="presentation"
    >
      {pixelCells(rows).map((c) => (
        <rect key={`${c.x}-${c.y}`} x={c.x} y={c.y} width="1.02" height="1.02" className={`brw-cur__${c.kind}`} />
      ))}
    </svg>
  );
}

/**
 * The cursor's drawing, inside a `.brw-cur` that places it: the pixel arrow in the agent's color (`--cursor`), the
 * mark of the gesture under way beside its head, and the bubble with the agent's face and the gesture's words, or its
 * name with none. Also Lodi's (`LodiCursor`).
 */
export function CursorMark({
  agentId,
  name,
  gesture,
}: {
  agentId: string;
  name: string;
  gesture?: CursorLook & { n: number };
}) {
  const { t } = useTranslation();
  const mark = gesture?.mark;
  return (
    <>
      <CursorPixels rows={AGENT_ARROW} className="brw-cur__arrow" />
      {mark && (
        <span
          key={`${mark}-${gesture.n}`}
          className={`brw-cur__mark is-${mark}`}
          style={{ rotate: `${gesture.turn}deg` }}
        >
          <CursorPixels rows={CURSOR_MARKS[mark]} />
        </span>
      )}
      <span className="brw-cur__who">
        <span className="brw-cur__face">
          <span className="brw-cur__look">
            <AgentAvatar agentId={agentId} name={name} size="fill" framed={false} state="idle" />
          </span>
        </span>
        {gesture?.words ? <b className="is-words">{t(`browser.cursor.${gesture.words}`)}</b> : <b>{name}</b>}
      </span>
    </>
  );
}
