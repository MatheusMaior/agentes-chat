import { formatPercent } from "@agenteschat/client/lib/format";
import {
  GESTURE_EVENTS,
  isZoomed,
  type Point,
  panBy,
  sameShape,
  stepZoom,
  wheelIntent,
  wheelZoom,
  ZOOM_VIEW_MAX,
  type ZoomView,
  zoomAt,
} from "@agenteschat/client/lib/zoom";
import { Button } from "@agenteschat/ui";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

/**
 * The picture fills its tile, so both are one unit wide and tall and every place is a share of them: a tile that
 * changes size keeps the same spot in its middle with nothing measured again.
 */
const UNIT = { w: 1, h: 1 };
const FITTED: ZoomView = { scale: 1, x: 0, y: 0 };
/** What a double click goes to. */
const DOUBLE_CLICK_ZOOM = 2;
/** Arrow keys move the zoomed picture this share of it. */
const ARROW_STEP = 0.1;

const to = (v: ZoomView, scale: number, at: Point) => zoomAt(v, scale, at, UNIT, UNIT, ZOOM_VIEW_MAX);
const pan = (v: ZoomView, dx: number, dy: number) => panBy(v, dx, dy, UNIT, UNIT);
const zoomedIn = (v: ZoomView) => isZoomed(v, UNIT, UNIT);
const MIDDLE = { x: 0.5, y: 0.5 };

/**
 * A shared screen in the call's main place that the person watching zooms in and moves around, for them alone: a pinch
 * or ctrl/⌘ and the wheel at the pointer, a drag or the wheel to move, a double click in and back, the keys + − 0 and
 * the arrows, and one bar (minus, the level, plus, Fit) on hover, on focus and while zoomed. The picture moves inside
 * its own box, which never changes. Off (`on` false: a small tile, or this person controls the computer it shows),
 * it is fitted and takes no press, wheel or key from what is inside. `shape`, the picture's width over its height: a
 * new one is another window or screen, seen whole again.
 */
export function ZoomScreen({
  on,
  label,
  shape,
  onZoomed,
  children,
}: {
  on: boolean;
  /** What is shown and whose, for a screen reader. */
  label: string;
  shape: number | null;
  /** Zoomed in, or whole again. */
  onZoomed?: (zoomed: boolean) => void;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const [view, setView] = useState(FITTED);
  const [animate, setAnimate] = useState(false);
  const [dragging, setDragging] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const now = useRef(view);
  now.current = view;
  const pointers = useRef(new Map<number, Point>());
  /** Where a drag or a pinch began: the view then, the pointers' middle and, for a pinch, how far apart they were. */
  const from = useRef<{ view: ZoomView; at: Point; apart: number } | null>(null);
  const zoomed = on && zoomedIn(view);

  const go = (next: ZoomView, smooth = false) => {
    // Several events can come before the next render: each starts from the last one's view.
    now.current = next;
    setAnimate(smooth);
    setView(next);
  };

  const seen = useRef(shape);
  // biome-ignore lint/correctness/useExhaustiveDependencies: fitted again when it goes off or shows another picture
  useEffect(() => {
    const other = shape !== null && (seen.current === null || !sameShape(seen.current, shape));
    if (other) seen.current = shape;
    if (on && !other) return;
    pointers.current.clear();
    from.current = null;
    setDragging(false);
    go(FITTED);
  }, [on, shape]);

  const said = useRef(onZoomed);
  said.current = onZoomed;
  useEffect(() => said.current?.(zoomed), [zoomed]);

  /** A place on the screen as a share of the picture's box. */
  const spot = (x: number, y: number): Point => {
    const r = stage.current?.getBoundingClientRect();
    return r?.width && r.height ? { x: (x - r.left) / r.width, y: (y - r.top) / r.height } : MIDDLE;
  };

  // Not React's: its wheel listener is passive, and the browser would zoom the page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads refs only
  useEffect(() => {
    const el = stage.current;
    if (!on || !el) return;
    const onWheel = (e: WheelEvent) => {
      const v = now.current;
      // Firefox counts a mouse's wheel in lines.
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        // A trackpad's pinch comes as a wheel with ctrlKey in fine steps, a mouse's notch with ctrl held in big ones.
        const { deltaMode, deltaX, deltaY } = e;
        const notch = wheelIntent({ ctrlKey: false, deltaMode, deltaX, deltaY }) === "wheel";
        const by = wheelZoom(e, notch ? "wheel" : "pinch", el.clientHeight);
        go(to(v, v.scale * by, spot(e.clientX, e.clientY)));
      } else if (zoomedIn(v)) {
        e.preventDefault();
        go(pan(v, (-e.deltaX * unit) / (el.clientWidth || 1), (-e.deltaY * unit) / (el.clientHeight || 1)));
      }
    };
    // Safari sends a trackpad's pinch as events of its own, `scale` counted from the gesture's start. A touch pinch
    // fires them too: the pointers take that one.
    let start = 1;
    const onGesture = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale?: number; clientX?: number; clientY?: number };
      if (e.type === "gesturestart") start = now.current.scale;
      if (e.type !== "gesturechange" || !g.scale || pointers.current.size > 1) return;
      go(to(now.current, start * g.scale, spot(g.clientX ?? Number.NaN, g.clientY ?? Number.NaN)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    for (const type of GESTURE_EVENTS) el.addEventListener(type, onGesture);
    return () => {
      el.removeEventListener("wheel", onWheel);
      for (const type of GESTURE_EVENTS) el.removeEventListener(type, onGesture);
    };
  }, [on]);

  /** A drag or a pinch starts over from the pointers down now, as one lands or lifts. */
  const begin = () => {
    const [a, b] = [...pointers.current.values()];
    from.current = a
      ? {
          view: now.current,
          at: b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a,
          apart: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0,
        }
      : null;
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    begin();
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const start = from.current;
    const el = stage.current;
    const [a, b] = [...pointers.current.values()];
    if (!start || !el || !a) return;
    const at = b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a;
    const pinched = b && start.apart > 0 ? Math.hypot(a.x - b.x, a.y - b.y) / start.apart : 1;
    const grown = to(start.view, start.view.scale * pinched, spot(start.at.x, start.at.y));
    if (!zoomedIn(grown) && !zoomedIn(now.current)) return;
    setDragging(true);
    go(pan(grown, (at.x - start.at.x) / (el.clientWidth || 1), (at.y - start.at.y) / (el.clientHeight || 1)));
  };
  const onPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(e.pointerId)) return;
    begin();
    if (pointers.current.size === 0) setDragging(false);
  };

  const step = (dir: 1 | -1) => {
    go(to(now.current, stepZoom(now.current.scale, dir, 1), MIDDLE), true);
    // The button pressed goes off at either end: the picture keeps the keys.
    if (!zoomedIn(now.current) || now.current.scale >= ZOOM_VIEW_MAX) stage.current?.focus({ preventScroll: true });
  };
  const fit = () => {
    go(FITTED, true);
    stage.current?.focus({ preventScroll: true });
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const v = now.current;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [ARROW_STEP, 0],
      ArrowRight: [-ARROW_STEP, 0],
      ArrowUp: [0, ARROW_STEP],
      ArrowDown: [0, -ARROW_STEP],
    };
    const move = moves[e.key];
    if (e.key === "+" || e.key === "=") step(1);
    else if (e.key === "-" || e.key === "_") step(-1);
    else if (!zoomedIn(v)) return;
    else if (e.key === "0" || e.key === "Escape") go(FITTED, true);
    else if (move) go(pan(v, ...move), true);
    else return;
    // Taken: Esc leaves the call's focus view only once the picture is whole.
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keys pressed on the picture or its bar, both focusable
    <div className="call-zoom" data-zoomed={zoomed || undefined} onKeyDown={on ? onKeyDown : undefined}>
      <div
        className="call-zoom__view"
        data-animate={animate || undefined}
        style={zoomed ? { transform: `translate(${view.x * 100}%, ${view.y * 100}%) scale(${view.scale})` } : undefined}
      >
        {children}
      </div>
      {on && (
        <>
          {/* Over the picture, which can be a live screen with listeners of its own. */}
          {/* biome-ignore lint/a11y/useSemanticElements: a picture to move around, not a form's fieldset */}
          <div
            ref={stage}
            className="call-zoom__stage"
            role="group"
            aria-label={label}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the keys zoom and move the picture once it has focus
            tabIndex={0}
            data-dragging={dragging || undefined}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onDoubleClick={(e) =>
              go(zoomed ? FITTED : to(now.current, DOUBLE_CLICK_ZOOM, spot(e.clientX, e.clientY)), true)
            }
          />
          <div className="call-zoom__bar ac-call-plate" role="toolbar" aria-label={t("files.zoom.toolbar")}>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="dash"
              aria-label={t("files.zoom.out")}
              title={t("files.zoom.out")}
              disabled={!zoomed}
              onClick={() => step(-1)}
            />
            <span className="call-zoom__level" role="status">
              {formatPercent(i18n.language, Math.round(view.scale * 100))}
            </span>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="plus"
              aria-label={t("files.zoom.in")}
              title={t("files.zoom.in")}
              disabled={view.scale >= ZOOM_VIEW_MAX}
              onClick={() => step(1)}
            />
            <Button size="sm" variant="ghost" disabled={!zoomed} onClick={fit}>
              {t("files.zoom.fit")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
