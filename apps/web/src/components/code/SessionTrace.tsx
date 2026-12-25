import { type CodingStep, linesOf, type Stretch, traceColumns, traceDays } from "@agenteschat/client";
import { dayLabel } from "@agenteschat/client/lib/format";
import { Button } from "@agenteschat/ui";
import { type CSSProperties, type PointerEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "./session-trace.css";

/** A square and the air after it (`--trace-step`, session-trace.css). */
const STEP = 7;

/**
 * The work so far as columns of squares: how tall is how much, the color is what. Always the whole session: past its
 * width each column is a stretch of it. Resting on a column says what it holds, a press opens the session there.
 */
export function SessionTrace({
  steps,
  live = false,
  asking = false,
  days = false,
  onPeek,
  onPick,
}: {
  steps: CodingStep[];
  live?: boolean;
  asking?: boolean;
  /** Names each day under its columns. */
  days?: boolean;
  onPeek?: (stretch: Stretch | null) => void;
  /** With the step to open at, when a column was pressed. */
  onPick: (position?: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const box = useRef<HTMLSpanElement>(null);
  const [cols, setCols] = useState(48);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setCols(Math.max(12, Math.floor((el.clientWidth + 2) / STEP)));
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const room = cols - (asking ? 1 : 0);
  const columns = useMemo(() => traceColumns(steps, room), [steps, room]);
  const marks = days ? traceDays(columns) : [];
  const [over, setOver] = useState<number | null>(null);
  const columnAt = (e: { clientX: number }) => {
    const rect = box.current?.getBoundingClientRect();
    const i = rect ? Math.floor((e.clientX - rect.left) / STEP) : -1;
    return columns[i] ? i : null;
  };
  const move = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    const i = columnAt(e);
    if (i === over) return;
    setOver(i);
    onPeek?.(i === null ? null : (columns[i] ?? null));
  };
  const leave = () => {
    setOver(null);
    onPeek?.(null);
  };
  const { additions, deletions } = linesOf(steps);
  const label = [t("coding.session.open"), t("chat.work.steps", { count: steps.length })];
  if (additions + deletions) label.push(`+${additions} −${deletions}`);
  const road = live || asking ? Math.max(0, room - columns.length) : 0;
  return (
    <Button
      variant="bare"
      className="session-trace"
      aria-label={label.join(", ")}
      onPointerMove={move}
      onPointerLeave={leave}
      onClick={(e) => {
        const i = e.detail ? columnAt(e) : null;
        onPick(i === null ? undefined : columns[i]?.steps[0]?.position);
      }}
    >
      <span
        ref={box}
        className="session-trace__columns"
        data-over={over === null ? undefined : ""}
        style={{ "--trace-road": road } as CSSProperties}
      >
        {columns.map((column, i) =>
          column ? (
            <i
              // Squeezed, a column is its place; before that, its step.
              key={column.steps.length === 1 ? `p${column.steps[0]?.position}` : i}
              data-now={(live && i === columns.length - 1) || undefined}
              data-on={over === i || undefined}
            >
              {column.cells.map((cell, c) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a square is its height
                <b key={c} data-cell={cell} />
              ))}
            </i>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: a quiet stretch has only its place
            <i key={`gap${i}`} />
          ),
        )}
        {asking && (
          <i data-now>
            {[0, 1, 2, 3, 4].map((c) => (
              <b key={c} data-cell="ask" />
            ))}
          </i>
        )}
        {road > 0 && <span className="session-trace__road" />}
      </span>
      {marks.length > 0 && (
        <span className="session-trace__days" aria-hidden="true">
          {marks.map(({ at, i }) => (
            <span key={at} style={{ insetInlineStart: i * STEP }}>
              {dayLabel(t, i18n.language, at)}
            </span>
          ))}
        </span>
      )}
    </Button>
  );
}
