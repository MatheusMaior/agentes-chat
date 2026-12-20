import { hoverPointer, movesByKeys, trackInput } from "./device";
import { EDGE_ROOM, placeTip, TIP_GAP } from "./floating";

/** How long a mouse or a pen rests on an element before its tip opens. */
export const TITLE_TIP_OPEN_MS = 150;
/** After the pointer leaves a shown tip, how long the next element's tip opens with no wait. */
export const TITLE_TIP_GRACE_MS = 300;
/** The tip's id: what a described element's `aria-describedby` names while it shows. */
export const TITLE_TIP_ID = "ac-title-tip";

/** An element wider or taller than this gets its tip by the pointer, not on its own middle (a whole row or card). */
const NEAR = { width: 320, height: 96 };

/**
 * What can carry a tip: a DOM `title`, a control whose only content is an icon (its `aria-label`), or a button or a
 * token whose words are cut short.
 */
const SOURCES = '[title], button, a[href], [role="button"], .ac-token';
const ICON_ONLY = 'button:not([role]), a[href]:not([role]), [role="button"]';
const FIELDS = "input, textarea, select, [contenteditable]";

/**
 * Words a box may cut short (`[data-tip-whole]`: a list row's name, its last line; a whole value to say in the
 * attribute, else its words; `data-tip-cut` while it shows a shorter form). Only cut ones are said, whole, in the tip:
 * a row never repeats in its tip what it shows.
 */
const WHOLE = "[data-tip-whole]";

/**
 * How much taller than its box words may be and still be whole: a glyph's overhang, such as a descender past a tight
 * line (the sidebar's 15.5px workspace name on its 18px line, by 3px), never a line of its own. Half a line.
 */
function overhang(part: HTMLElement): number {
  const style = getComputedStyle(part);
  const line = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.2;
  return Math.max(2, Number.isFinite(line) ? line / 2 : 0);
}

/**
 * The words of `el` that its box cuts (wider or taller than shown, a screen reader's clipped name too), whole and in
 * order, each once. Not those of a source inside it (a row's button says its own), nor those not laid out at all.
 */
function cutWords(el: HTMLElement, selector: string): string[] {
  const out: string[] = [];
  for (const part of el.querySelectorAll<HTMLElement>(selector)) {
    if (part.parentElement?.closest(SOURCES) !== el || part.getClientRects().length === 0) continue;
    // Taller only by a glyph's overhang is whole; a shorter form of its words in its place (`data-tip-cut`) is cut.
    const taller = part.scrollHeight - part.clientHeight;
    const over = part.scrollWidth > part.clientWidth || (taller > 2 && taller > overhang(part));
    if (!over && !part.hasAttribute("data-tip-cut")) continue;
    const words = (part.getAttribute("data-tip-whole") || part.textContent || "").trim();
    if (words && !out.some((w) => w.includes(words))) out.push(words);
  }
  return out;
}

/** A `title` with the words its element cuts before it (a rail's name, then what the title adds). */
const titled = (el: HTMLElement, title: string) =>
  [...cutWords(el, WHOLE).filter((w) => !title.includes(w)), title.trim()].filter(Boolean).join(" · ");

/**
 * What `el` says in a tip. Null: nothing of its own, an ancestor may. "": nothing, and no ancestor either (as the
 * browser does for an empty `title`).
 */
function said(el: Element): string | null {
  // An SVG's words are its <title> child, a frame's `title` is its name: both stay the browser's.
  if (!(el instanceof HTMLElement) || el.tagName === "IFRAME") return null;
  const title = el.getAttribute("title");
  // A field's `title` is also its validation bubble's hint (`pattern`): it stays where the browser reads it.
  if (title !== null) return el.hasAttribute("pattern") ? "" : titled(el, title);
  // One with a tip of its own, or open (its menu covers where the tip would go), says no cut words.
  if (!el.hasAttribute("data-no-tip") && el.getAttribute("aria-expanded") !== "true") {
    // Words cut short by their place (`.ac-btn__label` in a dialog's foot, a filter's chip, a long filter's label, a
    // token's, a list row's name) are said whole.
    const cut = cutWords(
      el,
      `:scope > :is(.ac-btn__label, .ac-filter__text, .ac-filtertoggle__text, .ac-token__label), ${WHOLE}`,
    );
    if (cut.length) return cut.join(" · ");
    // So is a closed select's chosen value: its name only, never a face's initials beside it.
    const value = [
      ...el.querySelectorAll(":scope > .ac-select__value, :scope > .ac-select__value .ac-select__text"),
    ].find((part) => part instanceof HTMLElement && part.scrollWidth > part.clientWidth);
    if (value) return (value.querySelector(".ac-select__text") ?? value).textContent ?? "";
  }
  if (
    !el.matches(ICON_ONLY) ||
    // One that opens a hover card or an ⓘ already says more on hover, an open menu covers where the tip would go.
    el.hasAttribute("data-no-tip") ||
    el.hasAttribute("aria-describedby") ||
    el.getAttribute("aria-expanded") === "true" ||
    el.textContent?.trim()
  )
    return null;
  return el.getAttribute("aria-label") || null;
}

/**
 * The product's tooltip, for every DOM `title` and every icon-only control on the page, with no change where they are
 * written: one layer per document that listens for the pointer and the keys' focus.
 *
 * While the pointer or the focus is on an element, its `title` is held here and emptied on the element, so the
 * browser's own tooltip never opens; it goes back when the pointer or the focus leaves. At rest the page is as it was
 * written, so a `title` that React changes or drops is never stale. An element named only by its `title` keeps the name
 * as `aria-label` meanwhile; any other is described by the shown tip (`aria-describedby`).
 *
 * It opens after `TITLE_TIP_OPEN_MS` under a mouse or a pen (at once within `TITLE_TIP_GRACE_MS` of the last one), at
 * once on the keys' focus, never under a finger (a phone keeps its browser's long press). The pointer leaving, a blur,
 * any key, a press, a resize or a scroll that moves it from under the pointer closes it. It is the last thing in <body>,
 * over the dialog, popover or toast its element is in, placed by `placeTip` and kept whole inside the window.
 */
export function installTitleTips(doc: Document = document): () => void {
  const win = doc.defaultView;
  if (!win) return () => {};
  trackInput();
  const tip = doc.createElement("div");
  tip.id = TITLE_TIP_ID;
  tip.className = "ac-tip ac-tip--title";
  tip.setAttribute("role", "tooltip");
  // Each tip in its own words' direction, whatever the page's.
  tip.dir = "auto";

  let anchor: HTMLElement | null = null;
  let text = "";
  /** True when `anchor` was held on hover without measuring `cutWords` yet (computed right before showing). */
  let lazyCut = false;
  /** Target hovered while waiting `TITLE_TIP_OPEN_MS` when no `[title]` needed immediate native suppression. */
  let pendingTarget: Element | null = null;
  /** The anchor's `title` as the page wrote it: the tip's text adds its cut words, which never go back on it. */
  let own = "";
  let by: "pointer" | "keys" = "pointer";
  /** What holding the anchor changed on it, to undo on release. */
  let held = { title: false, blank: false, name: false, described: false };
  let shown = false;
  let wait: ReturnType<typeof setTimeout> | undefined;
  /** A tip the pointer just left: the next one opens with no wait. */
  let warm = false;
  let cooling: ReturnType<typeof setTimeout> | undefined;
  let pointer = { x: 0, y: 0 };

  const place = () => {
    if (!anchor) return;
    const at = anchor.getBoundingClientRect();
    const box = { left: at.left, top: at.top, right: at.right, bottom: at.bottom };
    if (by === "pointer") {
      if (at.width > NEAR.width) {
        box.left = pointer.x;
        box.right = pointer.x;
      }
      if (at.height > NEAR.height) {
        // Clear of the cursor's own drawing, as the browser's tooltip is.
        box.top = pointer.y - 8;
        box.bottom = pointer.y + 20;
      }
    }
    // A column of tiles at the window's edge (the sidebar's, `data-tip-side="right"`): beside it, never over the next.
    if (anchor.closest('[data-tip-side="right"]')) {
      tip.dataset.side = "right";
      tip.style.left = `${at.right + TIP_GAP}px`;
      const middle = (at.top + at.bottom - tip.offsetHeight) / 2;
      tip.style.top = `${Math.max(EDGE_ROOM, Math.min(middle, win.innerHeight - EDGE_ROOM - tip.offsetHeight))}px`;
      return;
    }
    delete tip.dataset.side;
    // Its layout size: the entrance's transform would measure it smaller.
    const to = placeTip(box, { width: tip.offsetWidth, height: tip.offsetHeight }, "center", win.innerWidth);
    tip.style.left = `${to.left}px`;
    // A long one beside a low element, with no room over it either: whole in the window, over its element if need be.
    const low = win.innerHeight - EDGE_ROOM - tip.offsetHeight;
    tip.style.top = `${Math.max(EDGE_ROOM, Math.min(to.top, low))}px`;
  };

  const watch = new MutationObserver((records) => {
    if (!anchor) return;
    if (!anchor.isConnected) return leave(false);
    if (!held.title || !records.some((r) => r.type === "attributes")) return;
    const now = anchor.getAttribute("title");
    if (!now?.trim()) {
      // Dropped or emptied where it is written: nothing to give back.
      held.title = false;
      return leave(false);
    }
    own = now;
    text = titled(anchor, now);
    anchor.setAttribute("title", "");
    // This write is not the page's: the next call must only see the page's own, an emptied title among them.
    watch.takeRecords();
    if (held.name) anchor.setAttribute("aria-label", now);
    if (shown) {
      tip.textContent = text;
      place();
    }
  });
  const observe = () => {
    watch.disconnect();
    if (anchor && held.title) watch.observe(anchor, { attributes: true, attributeFilter: ["title"] });
    // A shown tip goes with its element when the page removes it (or any ancestor) under a resting pointer.
    // Observing each ancestor's direct childList (never `subtree: true` on body) catches removal immediately
    // without firing on unrelated mutations (streaming messages, sidebar updates, typing).
    if (shown && anchor) {
      for (let p: Node | null = anchor.parentNode; p && p !== doc; p = p.parentNode) {
        watch.observe(p, { childList: true });
      }
    }
  };

  const hold = (el: HTMLElement, words: string, how: "pointer" | "keys") => {
    anchor = el;
    text = words;
    by = how;
    if (!el.hasAttribute("title")) {
      // Saying its label inside a titled row: an empty `title` here keeps the browser from opening the row's beside it.
      if (el.parentElement?.closest("[title]")) {
        el.setAttribute("title", "");
        held.blank = true;
      }
      return;
    }
    held.title = true;
    own = el.getAttribute("title") ?? "";
    const named =
      el.hasAttribute("aria-label") ||
      el.hasAttribute("aria-labelledby") ||
      el.textContent?.trim() ||
      // A face or a logo inside names it by its own words.
      el.querySelector('img[alt]:not([alt=""]), [aria-label]') ||
      (el as HTMLInputElement).labels?.length;
    if (!named) {
      el.setAttribute("aria-label", own);
      held.name = true;
    }
    el.setAttribute("title", "");
    observe();
  };

  const show = (now: boolean) => {
    if (!anchor?.isConnected) return;
    if (lazyCut) {
      lazyCut = false;
      text = held.title ? titled(anchor, own) : text;
      if (!text) {
        leave(false);
        return;
      }
    }
    tip.textContent = text;
    tip.classList.toggle("ac-tip--now", now);
    doc.body.append(tip);
    shown = true;
    if (
      held.title &&
      !held.name &&
      !anchor.hasAttribute("aria-describedby") &&
      anchor.getAttribute("aria-label") !== text &&
      // Cut words whose title says them whole.
      anchor.textContent?.trim() !== text.trim()
    ) {
      anchor.setAttribute("aria-describedby", TITLE_TIP_ID);
      held.described = true;
    }
    // One that only repeats its element's name is for the eyes: a screen reader never meets the words twice.
    if (held.described) tip.removeAttribute("aria-hidden");
    else tip.setAttribute("aria-hidden", "true");
    place();
    observe();
  };

  /** Closes the tip and keeps its element held: under a pointer that stays, neither tooltip opens again. */
  const hide = (grace: boolean) => {
    clearTimeout(wait);
    if (!shown) return;
    shown = false;
    tip.remove();
    if (grace) {
      warm = true;
      clearTimeout(cooling);
      cooling = setTimeout(() => {
        warm = false;
      }, TITLE_TIP_GRACE_MS);
    }
    if (held.described) anchor?.removeAttribute("aria-describedby");
    held.described = false;
    observe();
  };

  const leave = (grace: boolean) => {
    pendingTarget = null;
    lazyCut = false;
    hide(grace);
    watch.disconnect();
    if (anchor) {
      if (held.title && anchor.getAttribute("title") === "") anchor.setAttribute("title", own);
      if (held.blank && anchor.getAttribute("title") === "") anchor.removeAttribute("title");
      if (held.name) anchor.removeAttribute("aria-label");
    }
    anchor = null;
    held = { title: false, blank: false, name: false, described: false };
  };

  const find = (start: EventTarget | null) => {
    if (!(start instanceof Element)) return null;
    for (let el = start.closest(SOURCES); el; el = el.parentElement?.closest(SOURCES) ?? null) {
      if (el === anchor) return { el: el as HTMLElement, words: text };
      const words = said(el);
      if (words !== null) return words ? { el: el as HTMLElement, words } : null;
    }
    return null;
  };

  /** Zero-layout lookup for `[title]` or icon-only `[aria-label]` sources so native tooltips stay suppressed without measuring `cutWords`. */
  const findFast = (start: Element): { el: HTMLElement; words: string; lazy: boolean } | null => {
    for (let el = start.closest(SOURCES); el; el = el.parentElement?.closest(SOURCES) ?? null) {
      if (!(el instanceof HTMLElement) || el.tagName === "IFRAME") continue;
      if (el === anchor) return { el, words: text, lazy: lazyCut };
      const title = el.getAttribute("title");
      if (title !== null) {
        if (el.hasAttribute("pattern")) return null;
        if (!title.trim() && !el.querySelector(WHOLE)) return null;
        return { el, words: title.trim(), lazy: true };
      }
      if (
        el.matches(ICON_ONLY) &&
        !el.hasAttribute("data-no-tip") &&
        !el.hasAttribute("aria-describedby") &&
        el.getAttribute("aria-expanded") !== "true" &&
        !el.textContent?.trim()
      ) {
        const label = el.getAttribute("aria-label");
        if (label) return { el, words: label, lazy: false };
      }
    }
    return null;
  };

  const onOver = (e: PointerEvent) => {
    if (!hoverPointer(e.pointerType) || e.buttons) return;
    pointer = { x: e.clientX, y: e.clientY };
    const target = e.target;
    if (!(target instanceof Element)) {
      if (by === "pointer") leave(true);
      return;
    }
    // Staying inside the currently held anchor: no work needed.
    if (anchor?.contains(target) && target.closest(SOURCES) === anchor) return;
    const now = shown || warm;
    // When a tip is already open or in grace period, resolve immediately so moving across toolbar icons stays instant.
    if (now) {
      const found = find(target);
      if (found && found.el === anchor) return;
      if (!found) {
        if (by === "pointer") leave(true);
        return;
      }
      leave(false);
      hold(found.el, found.words, "pointer");
      show(true);
      return;
    }
    // Cold hover sweep: avoid all `cutWords()` layout reads (`getClientRects`/`scrollWidth`) until the 500ms timer fires!
    if (pendingTarget && pendingTarget === target) return;
    const source = target.closest(SOURCES);
    if (!source) {
      if (by === "pointer") leave(true);
      return;
    }
    const fast = findFast(target);
    if (fast && fast.el === anchor) return;
    leave(false);
    if (fast) {
      lazyCut = fast.lazy;
      hold(fast.el, fast.words, "pointer");
      wait = setTimeout(() => show(false), TITLE_TIP_OPEN_MS);
      return;
    }
    pendingTarget = target;
    wait = setTimeout(() => {
      const el = pendingTarget;
      pendingTarget = null;
      if (!el?.isConnected) return;
      const found = find(el);
      if (!found) return;
      hold(found.el, found.words, "pointer");
      show(false);
    }, TITLE_TIP_OPEN_MS);
  };
  const onOut = (e: PointerEvent) => {
    if (by !== "pointer" || !hoverPointer(e.pointerType)) return;
    if (pendingTarget && (!(e.relatedTarget instanceof Node) || !pendingTarget.contains(e.relatedTarget))) {
      pendingTarget = null;
      clearTimeout(wait);
    }
    if (!anchor) return;
    if (!(e.relatedTarget instanceof Node) || !anchor.contains(e.relatedTarget)) leave(true);
  };
  const onMove = (e: PointerEvent) => {
    pointer = { x: e.clientX, y: e.clientY };
  };
  const onFocus = (e: FocusEvent) => {
    const el = e.target;
    // The focused element's own words only, and never a field's: typing in one needs no tip over it.
    if (!movesByKeys() || !(el instanceof HTMLElement) || el === anchor || el.matches(FIELDS)) return;
    const words = said(el);
    if (!words) return;
    leave(false);
    hold(el, words, "keys");
    show(false);
  };
  const onBlur = (e: FocusEvent) => {
    if (by === "keys" && e.target === anchor) leave(false);
  };
  const dismiss = () => hide(false);
  /**
   * Only what moves its element counts: a log that scrolls by itself elsewhere on the page does not. Under a pointer
   * the element leaves it, so the tip closes. Under the keys it follows: the focus itself scrolls its element into view.
   */
  const onScroll = (e: Event) => {
    if (!anchor || !(e.target instanceof Node) || !e.target.contains(anchor)) return;
    if (by === "keys") place();
    else hide(false);
  };

  const on = { capture: true, passive: true };
  doc.addEventListener("pointerover", onOver, on);
  doc.addEventListener("pointerout", onOut, on);
  doc.addEventListener("pointermove", onMove, on);
  // A drag that ends over an element rests there with no new `pointerover`.
  doc.addEventListener("pointerup", onOver, on);
  doc.addEventListener("focusin", onFocus, on);
  doc.addEventListener("focusout", onBlur, on);
  doc.addEventListener("keydown", dismiss, on);
  doc.addEventListener("pointerdown", dismiss, on);
  doc.addEventListener("scroll", onScroll, on);
  win.addEventListener("resize", dismiss);
  win.addEventListener("blur", dismiss);
  return () => {
    leave(false);
    clearTimeout(cooling);
    doc.removeEventListener("pointerover", onOver, on);
    doc.removeEventListener("pointerout", onOut, on);
    doc.removeEventListener("pointermove", onMove, on);
    doc.removeEventListener("pointerup", onOver, on);
    doc.removeEventListener("focusin", onFocus, on);
    doc.removeEventListener("focusout", onBlur, on);
    doc.removeEventListener("keydown", dismiss, on);
    doc.removeEventListener("pointerdown", dismiss, on);
    doc.removeEventListener("scroll", onScroll, on);
    win.removeEventListener("resize", dismiss);
    win.removeEventListener("blur", dismiss);
  };
}
