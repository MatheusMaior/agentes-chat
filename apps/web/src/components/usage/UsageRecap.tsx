import { Button, CloseButton, Dialog, PHONE_QUERY, prefersReducedMotion, useMatchMedia } from "@agenteschat/ui";
import { type PosterData, type PosterId, postersOf } from "@agenteschat/ui/usage/posters";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Poster } from "./Poster";
import { usePlay } from "./use-play";
import "./usage-share.css";

/** A picture draws itself in this long, and stays on screen for this long. */
const DRAW_MS = 2200;
const HOLD_MS = 6200;
/** A phone at least this tall for its width takes the picture made for a whole screen, as the app does. */
const TALL_QUERY = `${PHONE_QUERY} and (max-aspect-ratio: 20/39)`;

/**
 * The period told as a story (ADR 0296, addendum of 2026-12-23): its pictures one after the other, each drawing itself
 * at night. The arrows and a press on its sides move it, the space bar pauses it.
 */
export function UsageRecap({
  open,
  data,
  onClose,
  onShare,
}: {
  open: boolean;
  data: PosterData;
  onClose: () => void;
  onShare: (id: PosterId) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={t("usageShare.recap")} className="uso-story" bare>
      {open && <Story data={data} onClose={onClose} onShare={onShare} />}
    </Dialog>
  );
}

function Story({ data, onClose, onShare }: { data: PosterData; onClose: () => void; onShare: (id: PosterId) => void }) {
  const { t } = useTranslation();
  const scenes = useMemo(() => postersOf(data), [data]);
  const last = scenes.length - 1;
  const [at, setAt] = useState(0);
  // Without motion nothing turns by itself.
  const [paused, setPaused] = useState(prefersReducedMotion);
  const [played, setPlayed] = useState(0);
  const spent = useRef(0);
  const reveal = usePlay(DRAW_MS, at);
  const id = scenes[at] ?? "city";
  const format = useMatchMedia(TALL_QUERY) ? "tall" : "story";
  useEffect(() => {
    if (paused) return;
    let before = performance.now();
    let frame = 0;
    const step = (now: number) => {
      // A tab that slept a while comes back where it was.
      spent.current += Math.min(60, now - before);
      before = now;
      const k = Math.min(1, spent.current / HOLD_MS);
      setPlayed(k);
      if (k < 1) {
        frame = requestAnimationFrame(step);
        return;
      }
      if (at < last) {
        spent.current = 0;
        setPlayed(0);
        setAt(at + 1);
      } else setPaused(true);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [at, last, paused]);
  const go = (to: number) => {
    spent.current = 0;
    setPlayed(0);
    setAt(Math.max(0, Math.min(last, to)));
  };
  const toggle = () => {
    if (paused && played >= 1) {
      go(0);
      setPaused(false);
      return;
    }
    setPaused((p) => !p);
  };
  const keys = useRef({ go, toggle, at });
  keys.current = { go, toggle, at };
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      const { at: now, ...story } = keys.current;
      if (e.key === "ArrowRight") story.go(now + 1);
      else if (e.key === "ArrowLeft") story.go(now - 1);
      // On a button the space bar presses it.
      else if (e.key === " " && !(e.target instanceof Element && e.target.closest("button"))) {
        e.preventDefault();
        story.toggle();
      }
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);
  const playing = t(paused ? "usageShare.play" : "usageShare.pause");
  return (
    <div className="uso-recap" data-theme="dark">
      <Button
        iconOnly
        icon="chevronLeft"
        className="uso-recap__step"
        aria-label={t("usageShare.previous")}
        disabled={at === 0}
        onClick={() => go(at - 1)}
      />
      <div className="uso-recap__card">
        <Poster shot={{ id, format, data, look: { night: true, workspace: true, names: true, cost: false, reveal } }} />
        <div className="uso-recap__bars" aria-hidden="true">
          {scenes.map((scene, i) => (
            <i key={scene} style={{ "--k": i < at ? 1 : i === at ? played : 0 } as CSSProperties} />
          ))}
        </div>
        <Button
          variant="bare"
          className="uso-recap__side"
          aria-hidden="true"
          tabIndex={-1}
          onClick={() => go(at - 1)}
        />
        <Button
          variant="bare"
          className="uso-recap__side uso-recap__side--next"
          aria-hidden="true"
          tabIndex={-1}
          onClick={() => go(at + 1)}
        />
        <div className="uso-recap__head">
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon={paused ? "play" : "pause"}
            aria-label={playing}
            onClick={toggle}
          />
          <CloseButton onClick={onClose} />
        </div>
        <div className="uso-recap__foot">
          <Button variant="primary" icon="send" onClick={() => onShare(id)}>
            {t("usageShare.shareThis")}
          </Button>
        </div>
      </div>
      <Button
        iconOnly
        icon="chevronRight"
        className="uso-recap__step uso-recap__step--next"
        aria-label={t("usageShare.next")}
        disabled={at === last}
        onClick={() => go(at + 1)}
      />
    </div>
  );
}
