import { cx, ResizeHandle } from "@agenteschat/ui";
import { useLayoutEffect, useRef, useState } from "react";
import { useOrg } from "@/components/org-context";
import { queryVisible } from "@/lib/activity-dom";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import "./live/talk-grip.css";

/** What a grip sizes: the panel it measures, the length on the work area it sets, and that length's bounds. */
export interface GripDock {
  /** `y`: its height, by its top edge. Left out, its width, by its left edge. */
  axis?: "x" | "y";
  /** The custom property on the work area that holds the panel's width. */
  prop: string;
  /** Where the person's width is kept (`.<user id>.<org id>` after it). */
  key: string;
  /** The panel, a child of the work area. */
  panel: string;
  min: number;
  max: (work: HTMLElement) => number;
  /** The width when the person never dragged it; null leaves it to the stylesheet. */
  fallback: (work: HTMLElement) => number | null;
}

/** The right column of a conversation (a DM's details, a channel's members): its narrowest and widest. */
export const SIDE_COLUMN_MIN = 260;
export const SIDE_COLUMN_MAX = 480;
/** The room the conversation keeps beside the column, however wide it is dragged. */
const SIDE_COLUMN_CHAT = 420;

/**
 * The right column of a conversation, a DM's details (`AgentSidebar`) or a channel's members (`MembersColumn`): one
 * width for both, so moving between a channel and a DM never moves the column. Set on the work's sheet
 * (`.shell__pages`), whose column reads it (`SideSheet`, side-column.css, members.css).
 */
export const SIDE_COLUMN_DOCK: GripDock = {
  prop: "--side-col-w",
  key: STORAGE_KEYS.sideColumnWidth,
  panel: ":scope > .members-side:not([data-leaving])",
  min: SIDE_COLUMN_MIN,
  max: (work) => Math.max(SIDE_COLUMN_MIN, Math.min(SIDE_COLUMN_MAX, work.clientWidth - SIDE_COLUMN_CHAT)),
  fallback: () => null,
};

/**
 * The handle on a docked panel's left edge, or its top one (`dock.axis` "y") (ADR 0199), the kit's `ResizeHandle`:
 * dragged, the panel takes that size and what is beside it follows as it moves; the arrows change it a step, Home and
 * End go to its least and its most, a double click or a double tap gives back the default. The size is the person's,
 * kept per person and workspace, and set on `work` as `dock.prop`. `label` names it for a screen reader, `hint` is its
 * tip. `className` places it.
 */
export function PanelGrip({
  work,
  dock,
  label,
  hint,
  className,
}: {
  work: HTMLElement;
  dock: GripDock;
  label: string;
  hint: string;
  className?: string;
}) {
  const { org, me } = useOrg();
  const key = `${dock.key}.${me.user.id}.${org.id}`;
  const [saved, setSaved] = useState<number | null>(() => readWidth(storage.get(key)));
  const [shown, setShown] = useState<number | null>(null);
  // The widest `dock` allows now, read again as the window resizes, during a drag too: the handle clamps to it, and
  // the panel's own width may not change when the window does.
  const [widest, setWidest] = useState(dock.min);
  // A drag or a key is drawing the width: the window's resize leaves it be until it ends.
  const moving = useRef(false);

  // The person's width while docked (within what the window allows now, again as it resizes); the default after.
  // Before the first paint, so the panel never shows at another width first.
  useLayoutEffect(() => {
    const apply = () => {
      const max = dock.max(work);
      setWidest(max);
      if (moving.current) return;
      showWidth(work, dock, saved === null ? dock.fallback(work) : Math.min(max, Math.max(dock.min, saved)));
    };
    const panel = queryVisible(dock.panel, work);
    // A saved width affects wrapping, so apply it before the first layout. Otherwise the default is
    // already in CSS. Read the resulting sizes together after layout, including on sidebar resizes.
    if (panel && typeof ResizeObserver === "function") {
      if (saved !== null) apply();
      else showWidth(work, dock, dock.fallback(work));
      const watch = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (entry.target === work) apply();
          else if (!moving.current) {
            const box = entry.borderBoxSize?.[0];
            const size = dock.axis === "y" ? box?.blockSize : box?.inlineSize;
            setShown(size === undefined ? panelWidth(work, dock) : Math.round(size));
          }
        }
      });
      watch.observe(work);
      watch.observe(panel, { box: "border-box" });
      return () => {
        watch.disconnect();
        showWidth(work, dock, null);
      };
    }
    const measure = () => {
      apply();
      setShown(panelWidth(work, dock));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
      showWidth(work, dock, null);
    };
  }, [saved, work, dock]);

  const save = (width: number | null) => {
    if (width === null) storage.remove(key);
    else storage.set(key, String(width));
    setSaved(width);
  };
  // The handle is the panel's left edge: the panel is after it, so leftwards widens it.
  return (
    <ResizeHandle
      axis={dock.axis ?? "x"}
      grows="after"
      variant="edge"
      className={dock.axis === "y" ? className : cx("lf-talk-grip", className)}
      value={shown ?? dock.min}
      min={dock.min}
      max={widest}
      measure={() => panelWidth(work, dock)}
      onResize={(width) => {
        moving.current = true;
        showWidth(work, dock, width);
      }}
      onCommit={save}
      onEnd={() => {
        moving.current = false;
      }}
      onReset={() => save(null)}
      label={label}
      title={hint}
    />
  );
}

/** The docked panel's width (its height, for one sized by its top edge) on screen now. */
const panelWidth = (work: HTMLElement, dock: GripDock) => {
  const box = queryVisible(dock.panel, work)?.getBoundingClientRect();
  return Math.round((dock.axis === "y" ? box?.height : box?.width) ?? dock.min);
};

/** Sets the panel's width on the work area (its width and the room kept for it). */
function showWidth(work: HTMLElement, dock: GripDock, width: number | null) {
  if (work.style.getPropertyValue(dock.prop) === (width === null ? "" : `${width}px`)) return;
  if (width === null) work.style.removeProperty(dock.prop);
  else work.style.setProperty(dock.prop, `${width}px`);
}

/** A stored width, or null for none (or one that isn't a width). */
function readWidth(value: string | null): number | null {
  const width = value === null ? Number.NaN : Number(value);
  return Number.isFinite(width) && width > 0 ? Math.round(width) : null;
}
