import { Button } from "@agenteschat/ui";
import { type CSSProperties, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { matchesNow, TOUCH } from "@/hooks/useMatchMedia";
import { inTextField } from "@/lib/context-menu";
import { typingInField } from "@/lib/keys";
import "./quote-selection.css";

/** How near the window's edges the button's middle may come (half its width, about). */
const EDGE = 64;

interface Picked {
  text: string;
  messageId: string;
  x: number;
  y: number;
  below: boolean;
}

/** The words selected inside one message of `scope` (none across messages, in a field or elsewhere). */
function pickedIn(scope: HTMLElement | null): Picked | null {
  const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
  if (!scope || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const el = node instanceof Element ? node : node.parentElement;
  const row = el?.closest<HTMLElement>("[data-message-id]");
  // This conversation's own list: a thread's panel beside it has its own.
  if (!el || !row || row.closest(".channel__messages") !== scope || inTextField(el)) return null;
  const text = selection.toString().trim();
  const messageId = row.dataset.messageId;
  if (!text || !messageId) return null;
  const box = range.getBoundingClientRect();
  // On touch the system's own selection menu sits above the words, and at the window's top there is no room: under them.
  const below = matchesNow(TOUCH) || box.top < EDGE;
  const x = Math.min(Math.max(box.left + box.width / 2, EDGE), window.innerWidth - EDGE);
  return { text, messageId, x, y: below ? box.bottom : box.top, below };
}

/**
 * "Citar" by words selected in a message of this conversation (`scope`, its `.channel__messages`): a small button over
 * them, and the Q key while they stay selected (outside any field), put them in the composer as a quote.
 */
export function QuoteSelection({
  scope,
  onQuote,
}: {
  scope: RefObject<HTMLElement | null>;
  onQuote: (text: string, messageId: string) => void;
}) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<Picked | null>(null);
  const latest = useRef({ picked, onQuote });
  latest.current = { picked, onQuote };
  const quote = useCallback((now: Picked) => {
    latest.current.onQuote(now.text, now.messageId);
    window.getSelection()?.removeAllRanges();
    setPicked(null);
  }, []);

  useEffect(() => {
    const read = () => setPicked(pickedIn(scope.current));
    document.addEventListener("selectionchange", read);
    return () => {
      document.removeEventListener("selectionchange", read);
    };
  }, [scope]);

  // Attach scroll/resize/keydown listeners ONLY while a selection is active so normal scrolling has zero overhead.
  const hasPicked = picked !== null;
  useEffect(() => {
    if (!hasPicked) return;
    let raf = 0;
    const scheduleRead = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setPicked(pickedIn(scope.current));
      });
    };
    // Before the conversation's own keys (a printable key outside a field goes into the composer).
    const onKey = (e: KeyboardEvent) => {
      const now = latest.current.picked;
      if (!now || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== "q") return;
      if (typingInField(e.target)) return;
      e.preventDefault();
      quote(now);
    };
    const scrollOpts = { capture: true, passive: true } as const;
    window.addEventListener("scroll", scheduleRead, scrollOpts);
    window.addEventListener("resize", scheduleRead, { passive: true });
    window.addEventListener("keydown", onKey, true);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("scroll", scheduleRead, scrollOpts);
      window.removeEventListener("resize", scheduleRead);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [hasPicked, scope, quote]);

  if (!picked) return null;
  return createPortal(
    <div
      className="quote-pick ac-glass"
      data-below={picked.below ? "" : undefined}
      style={{ left: picked.x, top: picked.y } as CSSProperties}
    >
      <Button
        size="sm"
        variant="ghost"
        icon="quote"
        kbd={picked.below ? undefined : ["Q"]}
        // The selection stays until the click is done.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => quote(picked)}
      >
        {t("contextMenu.quote")}
      </Button>
    </div>,
    document.body,
  );
}
