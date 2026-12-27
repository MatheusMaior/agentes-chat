/*
 * The layout rules, run inside Chromium on a laid-out screen. Each finding names its element by its classes, never by
 * its words or size, so a baseline entry survives new copy and only a new offender is new.
 */
(() => {
  const EDGE_MIN = 8;
  /** A quiet line (the agents' pair, a date, "Novas") and a bubble: closer than this reads as touching. */
  const QUIET_MIN = 4;
  /** The kit's smallest gap (`--space-1`): two things side by side in a row closer than this touch. */
  const GAP_MIN = 4;
  /** Taller than this is a layout's column or a card, not an inline item. */
  const INLINE_MAX = 120;
  const PAD_DIFF = 2;
  const PLATE_DIFF = 1;
  const GAP_DIFF = 1.5;
  /** The narrowest window a side pane floats in instead of covering the screen (`.thread-panel` in threads.css). */
  const DESKTOP_MIN = 861;
  /** Scripts written without spaces, which a line may break between any two letters (`midword`). */
  const ANY_BREAK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
  /** What `cascadeorder` compares between two CSS orders: the box, its room, its type and its paint. */
  const ORDER_PROPS = [
    "display",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "margin-top",
    "margin-right",
    "margin-bottom",
    "margin-left",
    "row-gap",
    "column-gap",
    "width",
    "height",
    "min-height",
    "font-size",
    "line-height",
    "font-weight",
    "border-top-width",
    "border-top-left-radius",
    "background-color",
    "color",
    "align-items",
    "justify-content",
    "flex-grow",
    "flex-direction",
    "grid-template-columns",
    "position",
    "box-shadow",
    "translate",
    "overflow-x",
  ];

  /** A kit button's words sit in its label: whatever a rule finds in them, it names and places as the button. */
  const worded = (el) => (el.matches(".ac-btn > .ac-btn__label") ? el.parentElement : el);
  const sig = (labelOrEl) => {
    const el = worded(labelOrEl);
    const classes = (typeof el.className === "string" ? el.className : (el.className?.baseVal ?? ""))
      .split(/\s+/)
      // A dialog's size (`ac-dialog--sm`) is its width, not what it is: a dialog keeps its name whatever its size. An
      // icon's tone (`ac-icon--faint`) is only its color: an icon keeps its name, and its baseline entry, when a screen
      // asks the kit for a tone. Other icon modifiers (`ac-icon--inline`) move the icon and stay in its name. `edgesOf`
      // in check.ts leaves the same tones out of a screen's pairs.
      .filter(
        (c) =>
          c &&
          !/^(ac-captop|ac-iconline|ac-actrow|ac-tail|ac-lay-|is-|has-)|^ac-dialog--(sm|md|lg|full)$|^ac-icon--(faint|muted|ink|ink2|ok|warn|danger)$/.test(
            c,
          ),
      )
      .slice(0, 3);
    return el.tagName.toLowerCase() + classes.map((c) => `.${c}`).join("");
  };
  /**
   * A finding named only by the kit's classes (`button.ac-btn.ac-btn--sm in section.ac-card`) would, in the baseline,
   * excuse that pair on every screen: it also carries the nearest box around it with a class of the app's own.
   */
  const UTILITY = /^(ac-|row$|stack|small$|muted$|grow$|is-|has-)/;
  const kitOnly = (signature) => !(signature?.match(/\.[\w-]+/g) ?? []).some((c) => !UTILITY.test(c.slice(1)));
  const placeOf = (el) => {
    for (let p = worded(el).parentElement; p && p !== document.body; p = p.parentElement) {
      const classes = typeof p.className === "string" ? p.className.split(/\s+/) : [];
      if (classes.some((c) => c && !UTILITY.test(c))) return sig(p);
    }
    return undefined;
  };
  const words = (el) => (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
  const style = (el) => getComputedStyle(el);
  const painted = (color) => color !== "transparent" && !/rgba\(.*,\s*0\)$/.test(color);
  const hasSurface = (s) =>
    painted(s.backgroundColor) ||
    s.boxShadow !== "none" ||
    ["Top", "Right", "Bottom", "Left"].some(
      (d) => parseFloat(s[`border${d}Width`]) > 0 && s[`border${d}Style`] !== "none",
    );
  let seenOf = new Map();
  const seen = (el) => {
    let on = seenOf.get(el);
    if (on === undefined) {
      const s = style(el);
      const r = el.getBoundingClientRect();
      on =
        s.display !== "none" &&
        s.visibility !== "hidden" &&
        +s.opacity !== 0 &&
        r.width > 1 &&
        r.height > 1 &&
        !el.closest(".sr-only,.ac-sr-only,.visually-hidden,.ac-visually-hidden,[hidden],[inert]");
      seenOf.set(el, on);
    }
    return on;
  };
  /** Children as laid out: a `display: contents` box hands its own to its parent. */
  const flow = (el) =>
    [...el.children]
      .flatMap((c) => (style(c).display === "contents" ? flow(c) : [c]))
      .filter((c) => {
        const s = style(c);
        return seen(c) && !["absolute", "fixed", "sticky"].includes(s.position);
      });
  const ownText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const PAGE_BOX =
    "main,.shell__main,.shell__pages,.shell__work,.ac-dialog,.ac-dialog__body,.ac-details,.ac-details__body";
  /** Inside a box of its own that scrolls or clips within the viewport: it can't run past the screen, only past that box. */
  const contained = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (style(p).overflowX !== "visible" && !p.matches(PAGE_BOX) && p.getBoundingClientRect().right <= innerWidth + 1)
        return true;
    }
    return false;
  };
  /** The nearest box that clips the words of `el` sideways, unless its "…" reaches them (inline all the way down). */
  const cutBy = (el) => {
    let inline = style(el).display === "inline";
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ps = style(p);
      if (ps.overflowX === "hidden" || ps.overflowX === "clip")
        return inline && ps.textOverflow === "ellipsis" ? null : p;
      if (ps.overflowX !== "visible") return null;
      inline = inline && ps.display === "inline";
    }
    return null;
  };
  const inFloat = (el) => el.closest("[data-radix-popper-content-wrapper],[data-radix-portal]");
  const textRange = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range;
  };
  /**
   * What the eye reads as the content of a box: its words, its icons, and anything with a surface of its own (a key cap,
   * a count, a face's gradient). An icon stands in the kit's square, so it counts as that, except a ✕ whose plate shows only on hover: that
   * one counts as what it draws.
   */
  const contentRect = (box) => {
    const rects = [];
    const walk = (node) => {
      if (node.nodeType === 3) {
        if (!node.textContent.trim()) return;
        // Words cut by an ellipsis end where their box does, not where the hidden rest would.
        const clip =
          style(node.parentElement).overflowX === "visible" ? null : node.parentElement.getBoundingClientRect();
        for (const r of textRange(node).getClientRects()) {
          if (r.width > 0)
            rects.push(clip ? { left: Math.max(r.left, clip.left), right: Math.min(r.right, clip.right) } : r);
        }
        return;
      }
      if (node.nodeType !== 1 || !seen(node)) return;
      const tag = node.tagName.toLowerCase();
      if (tag === "svg" && node.closest("[class*='remove']")) {
        const shapes = node.querySelectorAll("path,circle,rect,line,polyline,polygon,ellipse");
        rects.push(...[...shapes].map((s) => s.getBoundingClientRect()).filter((r) => r.width + r.height > 0));
        return;
      }
      if (
        tag === "svg" ||
        tag === "img" ||
        tag === "canvas" ||
        !node.childNodes.length ||
        // A person's face is its gradient plate (`background-image`), not the initials centred in it.
        style(node).backgroundImage !== "none" ||
        (hasSurface(style(node)) && !node.matches("[class*='remove']"))
      ) {
        rects.push(node.getBoundingClientRect());
        return;
      }
      for (const c of node.childNodes) walk(c);
    };
    for (const c of box.childNodes) walk(c);
    if (!rects.length) return null;
    return { left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)) };
  };

  /** A text node in `box` laid out on more than one line. */
  const wraps = (box) => {
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim()) continue;
      const tops = new Set([...textRange(n).getClientRects()].map((r) => Math.round(r.top)));
      if (tops.size > 1) return true;
    }
    return false;
  };

  /** A computed colour as [r, g, b, alpha], whatever its notation (`color-mix` computes to `color(srgb …)`). */
  let pen;
  const colors = new Map();
  const rgba = (color) => {
    let c = colors.get(color);
    if (!c) {
      pen ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", {
        willReadFrequently: true,
      });
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = color;
      pen.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
      c = [r, g, b, a / 255];
      colors.set(color, c);
    }
    return c;
  };
  const luminance = (rgb) => {
    const [r, g, b] = rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratioOf = (one, two) => {
    const [x, y] = [luminance(one), luminance(two)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  /** `top` laid over `under`, both [r, g, b, alpha]. */
  const laid = (top, under) => {
    const a = top[3] + under[3] * (1 - top[3]);
    if (!a) return [0, 0, 0, 0];
    const mix = (i) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a;
    return [mix(0), mix(1), mix(2), a];
  };
  /** Whether a box drawn at `r` lies behind at least half the height of words at `w`. */
  const behind = (r, w) =>
    Math.min(r.right, w.right) > Math.max(r.left, w.left) &&
    Math.min(r.bottom, w.bottom) - Math.max(r.top, w.top) > (w.bottom - w.top) / 2;
  /** Whether the ::before or ::after of `p` paints a ground of its own behind words at `w`. */
  const pseudoBehind = (p, pseudo, w) => {
    const b = getComputedStyle(p, pseudo);
    if (b.content === "none" || b.position !== "absolute") return false;
    if (b.backgroundImage === "none" && !painted(b.backgroundColor)) return false;
    // Its place is told only from its own box, unmoved: anything else may be anywhere.
    if (style(p).position === "static" || b.transform !== "none") return true;
    const box = p.getBoundingClientRect();
    const left = box.left + p.clientLeft + parseFloat(b.left);
    const top = box.top + p.clientTop + parseFloat(b.top);
    return behind({ left, top, right: left + parseFloat(b.width), bottom: top + parseFloat(b.height) }, w);
  };
  /**
   * The words of `el` and what is behind them as the screen shows them, [ink, ground] for each stop of a gradient: every
   * tint from the words down to the page laid under both, and every opacity on the way fading both. Null when a picture,
   * a canvas, a blur, a pseudo-element's ground or a box placed under them is in between.
   */
  const inkOnGround = (el, ink, w) => {
    let pairs = [[ink, [0, 0, 0, 0]]];
    for (let p = el; p; p = p.parentElement) {
      const s = style(p);
      if (pairs.some(([, ground]) => ground[3] < 0.99)) {
        if (s.backdropFilter !== "none" && s.backdropFilter) return null;
        if (/url\(|image-set|cross-fade/.test(s.backgroundImage)) return null;
        if (["::before", "::after"].some((pseudo) => pseudoBehind(p, pseudo, w))) return null;
        if (
          p !== el &&
          [...p.children].some(
            (c) =>
              !c.contains(el) &&
              style(c).position === "absolute" &&
              (c.matches("canvas,img,video,picture") || Number(style(c).zIndex) < 0 || hasSurface(style(c))) &&
              behind(c.getBoundingClientRect(), w),
          )
        )
          return null;
        // A gradient a few pixels tall is a line under the words, not their ground.
        const line = /(^|\s)[0-3](\.\d+)?px$/.test(s.backgroundSize);
        const stops =
          s.backgroundImage === "none" || line
            ? []
            : (s.backgroundImage.match(/(?:rgba?|color|oklab|oklch|hsla?)\([^()]*\)/g) ?? []);
        const flat = rgba(s.backgroundColor);
        const grounds = stops.length ? stops.map((stop) => laid(rgba(stop), flat)) : [flat];
        pairs = pairs.flatMap(([word, ground]) => grounds.map((g) => [laid(word, g), laid(ground, g)]));
      }
      const fade = p === document.documentElement ? 1 : Number(s.opacity);
      if (fade < 1) pairs = pairs.map((pair) => pair.map(([r, g, b, a]) => [r, g, b, a * fade]));
    }
    return pairs.every(([, ground]) => ground[3] > 0.99) ? pairs : null;
  };

  /** The kit's gaps between an icon and the words it leads, by the control's size (`--icon-gap`, `-sm`, `-lg`). */
  const iconGaps = () =>
    ["--icon-gap", "--icon-gap-sm", "--icon-gap-lg"]
      .map((t) => parseFloat(style(document.documentElement).getPropertyValue(t)))
      .filter((v) => v > 0);
  /** Words the eye reads: a text node laid out wider than a pixel (a visually hidden label is one pixel wide). */
  const visibleText = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim() || !seen(n.parentElement)) continue;
      if ([...textRange(n).getClientRects()].some((r) => r.width > 1 && r.height > 1)) return true;
    }
    return false;
  };
  /** Words a button has, shown or hidden at this width, but not a label only a screen reader reads (one pixel, clipped). */
  const hasWords = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim()) continue;
      const box = n.parentElement;
      const r = box.getBoundingClientRect();
      const clipped = r.width <= 1 && r.height <= 1 && style(box).position === "absolute";
      if (!clipped && !box.closest(".sr-only,.ac-sr-only,.visually-hidden")) return true;
    }
    return false;
  };
  /**
   * The glyph a flow child is, if it is only one: an `svg`, or a box around one and nothing else that shows. A control
   * (a button, a link) is its own thing, and an icon on a tile of its own (a surface: a connector's tile, a face) is
   * that tile.
   */
  const glyphOf = (el) => {
    if (el.tagName.toLowerCase() === "svg") return el;
    if (el.matches("button,a,[role=button]") || visibleText(el) || hasSurface(style(el))) return null;
    const svgs = [...el.querySelectorAll("svg")].filter(seen);
    if (svgs.length !== 1) return null;
    for (let p = svgs[0].parentElement; p && p !== el; p = p.parentElement) if (hasSurface(style(p))) return null;
    return svgs[0];
  };
  /** The kit's marks drawn without an svg: the working orbit (a canvas), the done, failed and stop squares, the wait. */
  const MARKS = "canvas.ac-pixspin,.ac-pixdone,.ac-pixfail,.ac-pixstop,.rq-wait";
  /** The mark a flow child is: one of `MARKS`, or a wordless box around one and nothing else that shows. */
  const markOf = (el) => {
    if (el.matches(MARKS)) return el;
    if (el.matches("button,a,[role=button]") || visibleText(el) || hasSurface(style(el))) return null;
    const marks = [...el.querySelectorAll(`svg,${MARKS}`)].filter(seen);
    return marks.length === 1 && marks[0].matches(MARKS) ? marks[0] : null;
  };
  /** Where what shows of a flow child starts and ends: its glyph, its plate, or its words. */
  const inkOf = (el) => {
    const glyph = glyphOf(el);
    if (glyph) return glyph.getBoundingClientRect();
    if (hasSurface(style(el))) return el.getBoundingClientRect();
    return contentRect(el);
  };
  /** An East Asian wide character (Chinese, Japanese kana, Korean, full-width forms): about two Latin ones wide. */
  const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;
  /**
   * Pills, chips, tokens and buttons with words: the `pad` rule's family. A calendar item is no pill: a block across its
   * column, Google's, its words from its start and the room after them the column's.
   */
  const PILLS =
    ".ac-btn:not(.ac-btn--icon,.ac-btn--glyph,.ac-btn--loading),.ac-token,.ac-chip,.ac-countchip,[class*='pill'],[class*='chip']:not(.ac-menu),[class*='__tag'],[class*='-tag']";
  /**
   * A card: a row with a surface of its own that starts with an icon and ends with what can be done about it (a button,
   * a link) or another icon. Pills are the `pad` rule's.
   */
  const cards = () =>
    [...document.querySelectorAll("div,li,section,article,aside")].filter((el) => {
      // A list's row or an option has no corners of its own, a field is a field.
      if (!seen(el) || el.matches(`${PILLS},[role=option]`) || el.querySelector("input,textarea,[contenteditable]"))
        return false;
      const s = style(el);
      if (!s.display.includes("flex") || s.flexDirection.startsWith("column") || !hasSurface(s)) return false;
      if (!(parseFloat(s.borderTopLeftRadius) > 0 && parseFloat(s.borderBottomRightRadius) > 0)) return false;
      const kids = flow(el);
      if (kids.length < 3) return false;
      const last = kids[kids.length - 1];
      return Boolean(glyphOf(kids[0])) && (last.matches("button,a,[role=button]") || Boolean(glyphOf(last)));
    });

  const SIDES = ["Top", "Bottom", "Left", "Right"];
  const ROW_NAME = /(^|\s|[_-])(row|card|item)(\s|$|--)/;
  /**
   * The row or card an action sits in: the first box around it with a surface, or a list row: one named so, with padding
   * of its own. A layout wrapper around buttons (`.row`, a head's actions) has neither, and no edge to be close to.
   */
  const rowOf = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      // The part of one control (a field's affix, a segmented control's, a split control's, a token's) is no action on
      // a row's edge: the control is drawn as one.
      if (
        p.matches(
          "main,[role=dialog],[role=alertdialog],.ac-dialog__foot,.ac-dialog__head,.ac-details,.ac-input-affix,.ac-seg,.ac-split,.ac-composer,.ac-token",
        )
      )
        return null;
      const s = style(p);
      if (painted(s.backgroundColor) || s.boxShadow !== "none") return { box: p, sides: SIDES };
      const lines = SIDES.filter((d) => parseFloat(s[`border${d}Width`]) > 0 && s[`border${d}Style`] !== "none");
      if (
        typeof p.className === "string" &&
        ROW_NAME.test(p.className) &&
        parseFloat(s.paddingTop) + parseFloat(s.paddingBottom) > 0
      )
        return { box: p, sides: [...new Set(["Top", "Bottom", ...lines])] };
      if (lines.length) return { box: p, sides: lines };
    }
    return null;
  };

  /** Laid out as a row: a flex row, or a grid of two or more columns. */
  const isRow = (s) =>
    (s.display.includes("flex") && !s.flexDirection.startsWith("column")) ||
    (s.display.includes("grid") && s.gridTemplateColumns.split(" ").length > 1);
  /** What a row can lead with besides a glyph: a face, a tile, a picture. */
  const FACE = ".ac-avatar,.ac-rolemark,img,canvas,video,picture";
  /** The kit's choice box that leads its words: a checkbox pill's. */
  const BOXES = ".ac-pill > .ac-check";
  /** A menu item that is a face and nothing else (`MenuFace`, on a menu's top): no row, so no row's room or height. */
  const FACE_ITEM = ".ac-face-edit";
  /** The box that lays `node` out: its parent, or past a `display: contents` one. */
  const layoutParent = (node) => {
    let p = node.parentElement;
    while (p && style(p).display === "contents") p = p.parentElement;
    return p;
  };
  /** The first words `el` shows: a text node laid out wider than a pixel. */
  const firstWords = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim() || !seen(n.parentElement) || n.parentElement.closest("textarea,select,svg")) continue;
      if ([...textRange(n).getClientRects()].some((r) => r.width > 1 && r.height > 1)) return n;
    }
    return null;
  };
  /**
   * A probe of no width as tall as the capitals of the font it sits in (`1cap` follows `font-size-adjust`). A tag and
   * `all: unset` of its own, so no page rule reaches it (`.newag__tip span { display: none }` hid a span).
   */
  const capProbe = () => {
    const p = document.createElement("geo-probe");
    p.style.cssText = "all:unset;display:inline-block;width:0;height:1cap;vertical-align:baseline";
    return p;
  };
  /** Its bottom is the line's baseline: where the capitals sit, their middle and their top. */
  const capsOf = (probe) => {
    const r = probe.getBoundingClientRect();
    probe.remove();
    return { base: r.bottom, mid: r.bottom - r.height / 2, top: r.top };
  };
  /**
   * The baseline and the capitals' middle of the line a text node starts on, by a probe right after its first letter: a
   * box of no width never moves to another line. A text node laid out straight in a flex or grid box is wrapped for
   * the moment, so the probe joins its line instead of becoming an item of its own. With `end`, the line it ends on,
   * by a probe before its last letter.
   */
  const probeAt = (text, also, end = false) => {
    const at = text.data.search(end ? /\S\s*$/ : /\S/);
    if (at < 0) return null;
    const host = layoutParent(text);
    const wrap = host && /flex|grid/.test(style(host).display) ? document.createElement("geo-probe") : null;
    if (wrap) {
      wrap.style.cssText = "all:unset";
      text.before(wrap);
      wrap.append(text);
    }
    const rest = text.splitText(end ? at : at + 1);
    const probe = capProbe();
    rest.before(probe);
    // What is compared with the capitals, read while the probe is in: a probe in a line that fits exactly can push
    // the line's last item onto the next one, and a caller can tell by it.
    const beside = also?.();
    const caps = { ...capsOf(probe), beside };
    text.appendData(rest.data);
    rest.remove();
    if (wrap) {
      wrap.before(text);
      wrap.remove();
    }
    return caps;
  };
  /** What sets where a letter's box stands on its baseline, and its capitals' height. */
  const TYPE = ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-size-adjust"];
  const capsOfType = new Map();
  /**
   * `probeAt`'s answer. A letter's box stands on the baseline as every letter's of its type and height does, so one
   * probe a type tells them all by their boxes: each probe lays the whole page out again. Not while a font is loading,
   * when the words are drawn in another's (the set's own `status` says loading for a while after it has them all).
   */
  const capsAt = (text, end = false) => {
    const at = text.data.search(end ? /\S\s*$/ : /\S/);
    if (at < 0) return null;
    const letter = document.createRange();
    letter.setStart(text, at);
    letter.setEnd(text, at + 1);
    const box = letter.getClientRects()[0];
    if (!box || [...document.fonts].some((f) => f.status === "loading")) return probeAt(text, null, end);
    const s = style(text.parentElement);
    const type = [...TYPE.map((p) => s.getPropertyValue(p)), box.height.toFixed(2)].join("|");
    let caps = capsOfType.get(type);
    if (!caps) {
      const { base, mid, top } = probeAt(text, null, end);
      caps = { base: base - box.top, mid: mid - box.top, top: top - box.top };
      capsOfType.set(type, caps);
    }
    return { base: box.top + caps.base, mid: box.top + caps.mid, top: box.top + caps.top };
  };
  /** The capitals' middle of the line an inline box sits on, by a probe right after it, in its parent's type. */
  const capsAfter = (el) => {
    const probe = capProbe();
    el.after(probe);
    return capsOf(probe);
  };
  const lineHeightOf = (el) => {
    const s = style(el);
    const lh = parseFloat(s.lineHeight);
    return Number.isFinite(lh) ? lh : parseFloat(s.fontSize) * 1.2;
  };
  /** The children of `el` as laid out, words in text nodes too: a `display: contents` box hands its own to its parent. */
  const flowNodes = (el) =>
    [...el.childNodes].flatMap((n) => {
      if (n.nodeType === 3) return n.textContent.trim() ? [n] : [];
      if (n.nodeType !== 1) return [];
      if (style(n).display === "contents") return flowNodes(n);
      return seen(n) && !["absolute", "fixed", "sticky"].includes(style(n).position) ? [n] : [];
    });
  const wordsOf = (node) => (node.nodeType === 3 ? node : firstWords(node));
  /** The last words `el` shows: a text node laid out wider than a pixel. */
  const lastWords = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let last = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim() || !seen(n.parentElement) || n.parentElement.closest("textarea,select,svg")) continue;
      if ([...textRange(n).getClientRects()].some((r) => r.width > 1 && r.height > 1)) last = n;
    }
    return last;
  };
  /** Two boxes on one line: they share more than half the shorter one's height. */
  const sameLine = (a, b) =>
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.bottom - a.top, b.bottom - b.top) / 2;
  const textRects = (node) => {
    // A clamped text still lays out the lines it cuts: only the ones that show count.
    const box = node.nodeType === 3 ? node.parentElement : node;
    const end = style(box).webkitLineClamp === "none" ? Infinity : box.getBoundingClientRect().bottom;
    return [...textRange(node).getClientRects()].filter(
      (r) => r.width > 1 && r.height > 1 && (r.top + r.bottom) / 2 < end,
    );
  };
  /** The distinct lines a set of boxes covers, however their type sizes differ on each line. */
  const lineCount = (rects) => {
    const lines = [];
    for (const r of [...rects].sort((a, b) => a.top - b.top)) {
      const line = lines.find((l) => sameLine(l, r));
      if (line) {
        line.top = Math.min(line.top, r.top);
        line.bottom = Math.max(line.bottom, r.bottom);
      } else lines.push({ top: r.top, bottom: r.bottom });
    }
    return lines.length;
  };
  /** A list's row or item by its class: `.issue-list__row`, `.nt-item`, `.roles-row--base`, not `.home-row__face`. */
  const ROW_ITEM = /(^|\s|[_-])(row|item)(\s|$|--)/;
  /** Selected, current, picked or checked: a row that shows a plate at rest. */
  const PICKED =
    "[aria-selected=true],[aria-current]:not([aria-current=false]),[data-state=checked],.is-selected,.is-on,.is-cur,.is-picked,.is-active";
  /** The nearest box that clips or scrolls what runs past it. */
  const clipperOf = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = style(p);
      if (s.overflowX !== "visible" || s.overflowY !== "visible") return p;
    }
    return null;
  };
  /** A box shadow's layers drawn outside the box: offsets, blur and spread, each with a color that shows. */
  const outerShadows = (value) =>
    value === "none"
      ? []
      : value
          .split(/,(?![^(]*\))/)
          .filter((l) => !/\binset\b/.test(l))
          .map((l) => {
            const color = l.match(/rgba?\([^)]*\)|#[\da-f]+|[a-z]+(?=\s|$)/i)?.[0] ?? "";
            const [x = 0, y = 0, blur = 0, spread = 0] = (
              l.replace(/rgba?\([^)]*\)/, "").match(/-?[\d.]+px/g) ?? []
            ).map(parseFloat);
            return { x, y, blur, spread, color };
          })
          .filter((l) => painted(l.color));
  /**
   * How far a box's rings reach past each of its sides: its outline, and each shadow drawn outside it with a spread or
   * a blur of 2px at most. A soft drop shadow fades out on its own, so a box that cuts it cuts no line.
   */
  const ringReach = (s) => {
    const reach = { top: 0, bottom: 0, left: 0, right: 0 };
    for (const l of outerShadows(s.boxShadow)) {
      if (!(l.spread > 0 || l.blur <= 2)) continue;
      const grow = l.spread + l.blur;
      reach.top = Math.max(reach.top, grow - l.y);
      reach.bottom = Math.max(reach.bottom, grow + l.y);
      reach.left = Math.max(reach.left, grow - l.x);
      reach.right = Math.max(reach.right, grow + l.x);
    }
    if (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) {
      const o = parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset);
      for (const side of Object.keys(reach)) reach[side] = Math.max(reach[side], o);
    }
    return reach;
  };
  /** A length a token holds, as laid out: a custom property keeps its `calc()` unevaluated. */
  const lengthOf = (token) => {
    const p = document.createElement("geo-probe");
    p.style.cssText = `all:unset;display:block;position:absolute;width:0;height:var(${token},0px)`;
    document.body.append(p);
    const h = p.getBoundingClientRect().height;
    p.remove();
    return h;
  };
  /**
   * Whether a page's toolbar holds its parts on one row: each at its own width, the search at its floor, and the gaps
   * between them. Mirrors `fitsOneRow` in packages/ui/src/components/Toolbar.tsx, which sets `data-stack` when they
   * don't: a captured screen can't run it, so `detect` and `styles` do it here at each width.
   */
  const fitsOneRow = (bar) => {
    const parts = [...bar.children].filter((p) => style(p).display !== "none");
    let need = (parseFloat(style(bar).columnGap) || 0) * Math.max(0, parts.length - 1);
    for (const p of parts)
      need += p.classList.contains("ac-toolbar__search")
        ? parseFloat(style(p).minWidth) || 0
        : p.getBoundingClientRect().width;
    return need <= bar.clientWidth + 0.5;
  };
  /** Stacked, whether the search at its floor and the actions share the top row. Mirrors `topRowFits` in Toolbar.tsx. */
  const topRowFits = (bar) => {
    const search = bar.querySelector(":scope > .ac-toolbar__search");
    const actions = bar.querySelector(":scope > .ac-toolbar__actions");
    if (!search || !actions) return true;
    const gap = parseFloat(style(bar).columnGap) || 0;
    const floor = parseFloat(style(search).minWidth) || 0;
    return floor + gap + actions.getBoundingClientRect().width <= bar.clientWidth - 0.5;
  };
  const stackToolbars = () => {
    for (const bar of document.querySelectorAll(".ac-toolbar:has(> .ac-toolbar__search)")) {
      bar.removeAttribute("data-stack");
      if (!fitsOneRow(bar)) bar.setAttribute("data-stack", topRowFits(bar) ? "" : "split");
    }
  };
  /** What a toolbar's rows hold, each once: its search field, filters and toggles, a segmented control, buttons, selects. */
  const TOOL =
    ".ac-searchfield,.ac-seg,.ac-filter,.ac-filtertoggle,.ac-select__trigger,.ac-btn,button,[role=button],input,select";
  const toolsOf = (bar) => {
    const all = [...bar.querySelectorAll(TOOL)].filter(
      (el) => seen(el) && !el.matches(".ac-searchfield__clear,.ac-filter__clear"),
    );
    return all.filter((el) => !all.some((o) => o !== el && o.contains(el)));
  };
  const CONTROL = "button,input,select,textarea,[role=button],[role=combobox],[role=switch],[role=tab],.ac-seg";
  /** A page's own head, or what starts one: where `pagetop` stops looking for a page's first line. */
  const HEADS = ".ac-pagehead,.ac-back,.settings__head,.issue-page__bar";
  /** What a box shows first, in its flow: a head, a control, a line of words or a row of them. */
  const firstLine = (root) => {
    let box = root;
    for (let depth = 0; depth < 16; depth++) {
      const kids = [...box.children]
        .flatMap((c) => (style(c).display === "contents" ? [...c.children] : [c]))
        .filter((c) => seen(c) && !["absolute", "fixed"].includes(style(c).position));
      const first = kids.find(
        (k) => k.matches(CONTROL) || visibleText(k) || [...k.querySelectorAll(CONTROL)].some(seen),
      );
      if (!first) return box === root ? null : box;
      if (first.matches(`${HEADS},${CONTROL}`) || ownText(first) || isRow(style(first))) return first;
      box = first;
    }
    return box;
  };
  /** A label drawn as a pill beside a name: a chip, a tag, a badge. */
  const PILL_LABEL = ".ac-chip,.agp-tag,[class*='pill'],[class*='badge']";
  /** What takes the focus from a key or a script: controls, links, a fold's line, a roving item. */
  const FOCUSABLE = "a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]";
  /** The rings a box draws, as one string: what focusing a control changes on it or on a box around it. */
  const ringLook = (s) => `${s.outlineStyle} ${s.outlineWidth} ${s.outlineOffset} ${s.boxShadow}`;
  /**
   * Whether a box is the containing block of an absolutely positioned box inside it (`fixed`: of a fixed one): what
   * clips such a box is its containing block and the boxes around that, never a box it escapes on the way.
   */
  const holds = (s, fixed) =>
    (!fixed && s.position !== "static") ||
    [s.transform, s.translate, s.rotate, s.scale, s.filter, s.backdropFilter, s.perspective].some(
      (v) => v !== "none",
    ) ||
    /\b(paint|layout|strict|content)\b/.test(s.contain) ||
    /size/.test(s.containerType) ||
    /\b(transform|translate|rotate|scale|filter|perspective)\b/.test(s.willChange);
  /** The edges of the padding box: where a box's overflow clips what it holds. */
  const paddingEdges = (box, s) => {
    const r = box.getBoundingClientRect();
    return {
      top: r.top + parseFloat(s.borderTopWidth),
      bottom: r.bottom - parseFloat(s.borderBottomWidth),
      left: r.left + parseFloat(s.borderLeftWidth),
      right: r.right - parseFloat(s.borderRightWidth),
    };
  };
  /**
   * The edges of an open fold's content box (`::details-content`, the box under its line that grows as it opens): from
   * the line's foot, as wide as the fold's content box less its own margins, as tall as its height and padding.
   */
  const foldEdges = (details, d) => {
    const s = style(details);
    const r = details.getBoundingClientRect();
    const line = details.querySelector(":scope > summary");
    const top =
      (line
        ? line.getBoundingClientRect().bottom + parseFloat(style(line).marginBottom)
        : r.top + parseFloat(s.borderTopWidth) + parseFloat(s.paddingTop)) + parseFloat(d.marginTop);
    const pad = d.boxSizing === "border-box" ? 0 : parseFloat(d.paddingTop) + parseFloat(d.paddingBottom);
    return {
      top,
      bottom: top + parseFloat(d.height) + pad,
      left: r.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft) + parseFloat(d.marginLeft),
      right: r.right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight) - parseFloat(d.marginRight),
    };
  };
  /**
   * The boxes that clip what `n` paints, nearest first: each box up its containing blocks whose overflow isn't visible
   * or that contains its paint, and an open fold's content for what isn't the fold's line. With the edges of each clip,
   * the axes it clips, and on which sides it has more to scroll to.
   */
  const clipsOf = (n) => {
    const found = [];
    const clipOf = (box, s, edges, scroller) => {
      const paint = /\b(paint|strict|content)\b/.test(s.contain);
      const x = s.overflowX !== "visible" || paint;
      const y = s.overflowY !== "visible" || paint;
      if (!x && !y) return;
      const scrolls = (overflow) => scroller && (overflow === "auto" || overflow === "scroll");
      const more = {
        top: scrolls(s.overflowY) && box.scrollTop > 0.5,
        bottom: scrolls(s.overflowY) && box.scrollHeight - box.clientHeight - box.scrollTop > 0.5,
        left: scrolls(s.overflowX) && box.scrollLeft > 0.5,
        right: scrolls(s.overflowX) && box.scrollWidth - box.clientWidth - box.scrollLeft > 0.5,
      };
      found.push({ box, edges, x, y, more });
    };
    let position = style(n).position;
    const escapes = (s) => (position === "absolute" && !holds(s, false)) || (position === "fixed" && !holds(s, true));
    for (let child = n, p = n.parentElement; p && p !== document.documentElement; child = p, p = p.parentElement) {
      if (p.tagName === "DETAILS" && p.open && child !== p.querySelector(":scope > summary")) {
        const d = getComputedStyle(p, "::details-content");
        if (!escapes(d)) {
          clipOf(p, d, foldEdges(p, d), false);
          position = d.position;
        }
      }
      const s = style(p);
      if (escapes(s)) continue;
      clipOf(p, s, paddingEdges(p, s), true);
      position = s.position;
    }
    return found;
  };
  /**
   * How far past its box each side of `n` a ring may reach before a box cuts it for good, nearest box first. A side on
   * the window's edge, or with more to scroll to, cuts nothing: a scroller moves the control off that edge, so no box
   * around it cuts the ring there either (a page's column inside the window's).
   */
  const roomOf = (n) => {
    const a = n.getBoundingClientRect();
    const scrolls = { top: false, bottom: false, left: false, right: false };
    return clipsOf(n).map(({ box, edges: e, x, y, more }) => {
      for (const side of Object.keys(scrolls)) scrolls[side] ||= more[side];
      const sides = [
        ["top", y && e.top > 0.5, a.top - e.top],
        ["bottom", y && e.bottom < innerHeight - 0.5, e.bottom - a.bottom],
        ["left", x && e.left > 0.5, a.left - e.left],
        ["right", x && e.right < innerWidth - 0.5, e.right - a.right],
      ];
      return { box, room: sides.filter(([side, clips, px]) => clips && !scrolls[side] && px >= -0.5) };
    });
  };
  /** More than any ring reaches past its box (the kit's, 6px at most; `focusring` throws on a longer one). */
  const RING_ROOM = 8;
  /** The looks `focusring` has focused a control of in this tab, at each width (a sheet may draw another ring there). */
  const looked = new Set();
  /**
   * The boxes a focus inside them can draw a ring on, read from the sheets: a rule with `:focus-within`, or with a focus
   * in its `:has()`, that sets an outline or a shadow on the box, or on it or a box around it a custom property some ring
   * is drawn with. Each is read as if every box had the focus, its `:not(…focus…)` as true: it takes in too much at most.
   */
  const focusRules = new WeakMap();
  const NOT = /:not\((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\)/g;
  const readFocusRules = (list, found) => {
    for (const r of list) {
      const inner = r.styleSheet ?? r;
      if (inner.cssRules) readFocusRules(inner.cssRules, found);
      if (!(r instanceof CSSStyleRule)) continue;
      const sets = r.style.cssText;
      for (const [ring] of sets.matchAll(/(?<=^|; )(outline|box-shadow|--)[^;]*/g))
        for (const [name] of ring.matchAll(/(?<=var\()--[\w-]+/g)) found.drawnWith.add(name);
      if (!/:focus-within|:has\(.*:focus/s.test(r.selectorText)) continue;
      // In a rule nested in another, `&` stands for that one: read as any box.
      const box = r.selectorText.includes("&")
        ? "*"
        : r.selectorText
            .replace(NOT, (m) => (m.includes(":focus") ? ":where(*)" : m))
            .replace(/:focus(-within|-visible)?/g, ":where(*)");
      if (/(^|; )(outline|box-shadow|all\b)/.test(sets)) found.rings.push(box);
      for (const [name] of sets.matchAll(/(?<=^|; )--[\w-]+/g)) found.names.push([name, box]);
    }
    return found;
  };
  const ringHosts = () => {
    const read = [...document.styleSheets].map((sheet) => {
      if (!focusRules.has(sheet))
        focusRules.set(sheet, readFocusRules(sheet.cssRules, { rings: [], names: [], drawnWith: new Set() }));
      return focusRules.get(sheet);
    });
    const rings = `:is(${read.flatMap((f) => f.rings).join(",")})`;
    const names = read.flatMap((f) => f.names).filter(([name]) => read.some((f) => f.drawnWith.has(name)));
    const around = `:is(${names.map(([, box]) => box).join(",")})`;
    return (p) => p.matches(rings) || p.closest(around) !== null;
  };
  /**
   * The pointer, read from the sheets: a page can't hover or press a box itself. Each rule that holds `:hover` or
   * `:active` is copied once, right after itself, with a class in its place (a class weighs what a pseudo-class does),
   * so a box given the class, with the boxes around it, looks as under the pointer or held down.
   * ponytail: a `:not(:hover)` rule keeps matching while the class is on; force the real states over DevTools
   * (`CSS.forcePseudoState`) if a rule ever needs one.
   */
  const HOVER = "geometry-hover";
  const ACTIVE = "geometry-active";
  const pointed = new WeakSet();
  const pointerSheets = () => {
    const walk = (parent) => {
      let list;
      try {
        list = parent.cssRules;
      } catch {
        return;
      }
      for (let i = list.length - 1; i >= 0; i--) {
        const r = list[i];
        if (r.styleSheet) visit(r.styleSheet);
        else if (!(r instanceof CSSStyleRule)) {
          if (r.cssRules) walk(r);
        } else if (/:(hover|active)\b/.test(r.selectorText)) {
          const selector = r.selectorText.replace(/:hover\b/g, `.${HOVER}`).replace(/:active\b/g, `.${ACTIVE}`);
          try {
            parent.insertRule(`${selector}{${r.style.cssText}}`, i + 1);
          } catch {}
        }
      }
    };
    const visit = (sheet) => {
      if (pointed.has(sheet)) return;
      pointed.add(sheet);
      walk(sheet);
    };
    for (const sheet of document.styleSheets) visit(sheet);
  };

  /** The selectors `cardbleed` looks for, by the sheet they are in. */
  const cardPadParts = new WeakMap();

  const rules = {
    edge(out) {
      // A ghost has no plate at rest: the eye reads its words, which stand inside the button's own padding.
      for (const el of document.querySelectorAll(".ac-btn:not(.ac-btn--ghost,.ac-btn--icon,.ac-btn--glyph)")) {
        if (!seen(el)) continue;
        const row = rowOf(el);
        if (!row || !seen(row.box) || words(row.box) === words(el)) continue;
        const a = el.getBoundingClientRect();
        // A capped card's body cuts what runs past its height under a fade and "See more" (`useCardCut`, which a captured
        // screen can't measure): an action there is cut, not on the card's edge.
        const cut = el.closest("[data-capped] > *");
        if (cut && row.box.contains(cut) && a.bottom > cut.getBoundingClientRect().bottom) continue;
        // Past the end of a list that scrolls inside the box: out of sight, not on the box's edge.
        let list = el.parentElement;
        while (list !== row.box && !/auto|scroll/.test(style(list).overflowY)) list = list.parentElement;
        if (list !== row.box && a.bottom > list.getBoundingClientRect().bottom) continue;
        const b = row.box.getBoundingClientRect();
        const s = style(row.box);
        const inset = {
          Top: a.top - b.top - parseFloat(s.borderTopWidth),
          Bottom: b.bottom - a.bottom - parseFloat(s.borderBottomWidth),
          Left: a.left - b.left - parseFloat(s.borderLeftWidth),
          Right: b.right - a.right - parseFloat(s.borderRightWidth),
        };
        for (const side of row.sides) {
          if (inset[side] < EDGE_MIN - 0.25)
            out.push({
              rule: "edge",
              node: el,
              el: sig(el),
              box: sig(row.box),
              side,
              px: +inset[side].toFixed(1),
              text: words(el),
            });
        }
      }
    },
    pad(out) {
      for (const el of document.querySelectorAll(PILLS)) {
        if (!seen(el)) continue;
        const s = style(el);
        if (!hasSurface(s) || s.display === "inline") continue;
        const b = el.getBoundingClientRect();
        // A frame with its actions inside (a bubble's tab): a tinted action is a plate within the frame, never on or
        // past its edge (where it also makes the frame overflow), and the words keep the same room at both ends.
        const plate = [...el.querySelectorAll(":scope > [class*='__actions'] > *")].find(
          (a) => seen(a) && painted(style(a).backgroundColor),
        );
        if (plate) {
          const p = plate.getBoundingClientRect();
          const inside = Math.min(p.left - b.left, b.right - p.right);
          if (inside < 0.5) {
            out.push({ rule: "pad", node: el, el: sig(el), side: "plate", px: +inside.toFixed(1), text: words(el) });
            continue;
          }
        }
        if (b.width > 320 || el.scrollWidth > el.clientWidth + 1) continue;
        // A face at the start of a pill sits tighter than the words at the other end (`nest` checks its corner).
        if (el.firstElementChild?.matches(".ac-avatar,.ac-rolemark,canvas,[class*='face']")) continue;
        // Words that wrap end where their widest line does, not where the box does: the right side is their rag.
        if (wraps(el)) continue;
        const c = contentRect(el);
        if (!c) continue;
        // A leading icon the kit sets by its ink (`--lead-air`, its box pulled out by the air its drawing leaves
        // before it): the ink, where the padding is kept, starts that much inside the box.
        const lead = el.querySelector(":scope > .ac-icon:first-child, :scope > .ac-swap > * > .ac-icon:first-child");
        const air = lead ? Math.max(0, -parseFloat(style(lead).marginLeft) || 0) : 0;
        const left = c.left + air - b.left;
        const right = b.right - c.right;
        if (left < 0 || right < 0) continue;
        if (Math.abs(left - right) > PAD_DIFF)
          out.push({
            rule: "pad",
            node: el,
            el: sig(el),
            left: +left.toFixed(1),
            right: +right.toFixed(1),
            text: words(el),
          });
      }
    },
    /** A card (`cards`): its first icon's glyph as far from its start as what ends it is from its end. */
    inset(out) {
      for (const el of cards()) {
        const kids = flow(el);
        const first = inkOf(kids[0]);
        const last = inkOf(kids[kids.length - 1]);
        if (!first || !last) continue;
        const b = el.getBoundingClientRect();
        const s = style(el);
        const left = first.left - b.left - parseFloat(s.borderLeftWidth);
        const right = b.right - parseFloat(s.borderRightWidth) - last.right;
        if (left < 0 || right < 0) continue;
        if (Math.abs(left - right) > PAD_DIFF)
          out.push({
            rule: "inset",
            node: el,
            el: sig(el),
            left: +left.toFixed(1),
            right: +right.toFixed(1),
            text: words(el),
          });
      }
    },
    /** In a pill or a card, the words an icon leads stand one of the kit's icon gaps from its glyph. */
    icongap(out) {
      const gaps = iconGaps();
      const want = gaps.join(" or ");
      const boxes = new Set([...document.querySelectorAll(PILLS)].filter(seen));
      for (const card of cards()) boxes.add(card);
      for (const box of boxes) {
        // An inline pill flows with its line's words and spaces, as the `pad` rule leaves it.
        if (style(box).display === "inline") continue;
        // A pill's sentence sits in a part of its frame (`__main`): its row is the one the icon is in.
        const rows = [box, ...box.querySelectorAll(":scope > [class*='__main']")];
        for (const row of rows) {
          // Words can be the row's own text, not a box of their own: its child nodes, not only its laid-out boxes.
          const nodes = [...row.childNodes].filter((n) =>
            n.nodeType === 3 ? n.textContent.trim() : n.nodeType === 1 && flow(row).includes(n),
          );
          const at = nodes.findIndex((n) => n.nodeType === 1 && glyphOf(n));
          const next = at >= 0 ? nodes[at + 1] : undefined;
          // Words, not another glyph or a count on its own plate.
          if (!next || (next.nodeType === 1 && (glyphOf(next) || !visibleText(next) || hasSurface(style(next)))))
            continue;
          const ink = next.nodeType === 3 ? textRange(next).getClientRects()[0] : contentRect(next);
          if (!ink) continue;
          const gap = ink.left - glyphOf(nodes[at]).getBoundingClientRect().right;
          if (!gaps.some((g) => Math.abs(gap - g) <= 1))
            out.push({ rule: "icongap", node: row, el: sig(row), px: +gap.toFixed(1), want, text: words(row) });
        }
      }
    },
    /**
     * A button that is only an icon is a square: its box, or the plate it shows on hover and focus when that is drawn
     * apart from its box (a `::before` set in from its sides, as `.ac-btn--glyph` does).
     */
    square(out) {
      // A select's trigger and a segmented control's part are sized by the control they belong to, and so is a canvas
      // bar's picker, which shows its value and ▾ like a select, and the ▾ half of a slides toolbar's pair ("New
      // slide" | ▾ for its layout), one control split in two (ADR 0196), as the chevron half of a split control
      // (`.ac-split`: a call's camera and its settings, the voice panel's microphone and sound). The window's own buttons
      // where the app draws them on Windows (`.ac-winbtn`, and `.cover__winbtn` on the cover, which loads no kit) are
      // Windows' size, 46 wide and as tall as the bar (ADR 0306).
      // The call card's buttons share its row's width, as a segmented control's parts do (ADR 0260 addendum of
      // 2026-12-17).
      const parts =
        "[role=combobox],[aria-haspopup=listbox],.ac-select__trigger,.ac-seg__item,[role=tab],[role=radio],.cnv-bar__pick,.sl-tools__pair > .sl-tools__open,.ac-split > .ac-btn--icon:not(:first-child),.ac-voice-toggle__more,.ac-voice-conn__acts > .ac-btn,.ac-winbtn,.cover__winbtn";
      for (const el of document.querySelectorAll("button,a.ac-btn,[role=button]")) {
        if (!seen(el) || el.matches(parts) || hasWords(el)) continue;
        // One glyph: two side by side (a face and a +) are a pill of their own.
        if ([...el.querySelectorAll("svg")].filter(seen).length !== 1) continue;
        const b = el.getBoundingClientRect();
        const before = getComputedStyle(el, "::before");
        const plate =
          before.content !== "none" && before.position === "absolute"
            ? {
                width: b.width - (parseFloat(before.left) || 0) - (parseFloat(before.right) || 0),
                height: b.height - (parseFloat(before.top) || 0) - (parseFloat(before.bottom) || 0),
              }
            : b;
        const r = { width: plate.width, height: plate.height };
        if (Math.abs(r.width - r.height) > 0.5)
          out.push({
            rule: "square",
            node: el,
            el: sig(el),
            box: placeOf(el),
            w: +r.width.toFixed(1),
            h: +r.height.toFixed(1),
          });
      }
    },
    text(out) {
      for (const el of document.body.querySelectorAll("*")) {
        if (!seen(el) || el.closest("svg,canvas,pre,code,table,textarea,input")) continue;
        const s = style(el);
        if (ownText(el)) {
          const wide = el.scrollWidth - el.clientWidth;
          const tall = el.scrollHeight - el.clientHeight;
          const clips = (v) => v === "hidden" || v === "clip";
          if (clips(s.overflowX) && wide > 1 && s.textOverflow !== "ellipsis")
            out.push({ rule: "clipped", node: el, el: sig(el), px: wide, text: words(el) });
          // A fold ends its words under a fade (a mask) with "Ver mais" under them: on purpose, not at a hard edge.
          const fold = (s.maskImage || s.webkitMaskImage || "none") !== "none";
          if (clips(s.overflowY) && tall > 2 && s.webkitLineClamp === "none" && s.textOverflow !== "ellipsis" && !fold)
            out.push({ rule: "clipped", node: el, el: sig(el), px: tall, text: words(el) });
          // Cut by a box around it instead: that box's "…" reaches only words on its own lines, not a block inside it
          // (a picker's two lines, a flex column), so they stop mid-word at its edge.
          const by = clips(s.overflowX) ? null : cutBy(el);
          if (by) {
            const edge = by.getBoundingClientRect().left + by.clientLeft + by.clientWidth;
            let start = Infinity;
            let end = -Infinity;
            for (const n of el.childNodes) {
              if (n.nodeType !== 3 || !n.textContent.trim()) continue;
              for (const r of textRange(n).getClientRects()) {
                if (r.width <= 0) continue;
                start = Math.min(start, r.left);
                end = Math.max(end, r.right);
              }
            }
            if (start < edge && end - edge > 1)
              out.push({
                rule: "clipped",
                node: el,
                el: sig(el),
                box: placeOf(el),
                px: Math.round(end - edge),
                text: words(el),
              });
          }
        }
        if (el.children.length > 1 && s.display !== "inline") {
          // An inline box's rectangle spans every line it wraps on, and a float's words flow around it: neither overlaps.
          const kids = flow(el).filter((k) => {
            const ks = style(k);
            return (k.textContent ?? "").trim() && ks.display !== "inline" && ks.float === "none";
          });
          // A turned box (a card wiggling while the board is arranged) turns its rows with it: their screen rectangles
          // then cross at the corners. Measured in the box's own untransformed space they stand as laid out.
          const turned = s.transform !== "none";
          const boxOf = (k) =>
            turned && k.offsetParent === el
              ? {
                  left: k.offsetLeft,
                  top: k.offsetTop,
                  right: k.offsetLeft + k.offsetWidth,
                  bottom: k.offsetTop + k.offsetHeight,
                }
              : k.getBoundingClientRect();
          for (let i = 0; i < kids.length; i++) {
            for (let j = i + 1; j < kids.length; j++) {
              const a = boxOf(kids[i]);
              const b = boxOf(kids[j]);
              const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              const pulled = [kids[i], kids[j]].some(
                (k) => parseFloat(style(k).marginTop) < 0 || parseFloat(style(k).marginLeft) < 0,
              );
              // Two placed in the same cell of a grid are a stack on purpose (a deck of cards, layers): one covers the other.
              const a1 = style(kids[i]);
              const b1 = style(kids[j]);
              const stacked =
                s.display.includes("grid") &&
                a1.gridRowStart !== "auto" &&
                a1.gridColumnStart !== "auto" &&
                a1.gridRowStart === b1.gridRowStart &&
                a1.gridColumnStart === b1.gridColumnStart;
              if (ox > 2 && oy > 2 && !pulled && !stacked)
                out.push({
                  rule: "overlap",
                  node: kids[i],
                  el: sig(kids[i]),
                  box: sig(kids[j]),
                  px: Math.round(Math.min(ox, oy)),
                  text: words(kids[i]),
                });
            }
          }
        }
      }
    },
    /**
     * Two buttons' boxes one over the other: the press goes to whichever is on top. A quiet button's plate shows only
     * under the pointer, so nothing looks wrong until then. What floats over a page (a menu, a pinned bar, a mark on a
     * corner) is placed out of the flow and is meant to cover.
     */
    pressover(out) {
      const placed = (el, top) => {
        for (let up = el; up && up !== top; up = up.parentElement)
          if (["absolute", "fixed", "sticky"].includes(style(up).position)) return true;
        return false;
      };
      const presses = [...document.querySelectorAll(".ac-btn, .ac-more")].filter(seen);
      // What of it shows: a button scrolled out of a dialog's body stands under the foot's, and nobody can press it.
      const boxes = presses.map((el) => {
        const r = el.getBoundingClientRect();
        const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        for (const { edges, x, y } of clipsOf(el)) {
          if (x) {
            box.left = Math.max(box.left, edges.left);
            box.right = Math.min(box.right, edges.right);
          }
          if (y) {
            box.top = Math.max(box.top, edges.top);
            box.bottom = Math.min(box.bottom, edges.bottom);
          }
        }
        return box;
      });
      for (let i = 0; i < presses.length; i++) {
        for (let j = i + 1; j < presses.length; j++) {
          const over = Math.min(
            Math.min(boxes[i].right, boxes[j].right) - Math.max(boxes[i].left, boxes[j].left),
            Math.min(boxes[i].bottom, boxes[j].bottom) - Math.max(boxes[i].top, boxes[j].top),
          );
          if (over <= PLATE_DIFF) continue;
          const [a, b] = [presses[i], presses[j]];
          if (a.contains(b) || b.contains(a)) continue;
          let top = a.parentElement;
          while (top && !top.contains(b)) top = top.parentElement;
          if (placed(a, top) || placed(b, top)) continue;
          out.push({ rule: "pressover", node: b, el: sig(b), box: sig(a), px: Math.round(over), text: words(b) });
        }
      }
    },
    /**
     * Words squeezed to a sliver beside something that keeps its width (an action, a time): a block of text on 3 lines
     * or more with fewer than about 12 characters a line, or, straight inside a row, fewer than 1.6 words a line of
     * fewer than 20 characters (an address that wraps its full lines is one word, not a squeeze). A block is what its
     * words lay out in: a `<b>` or a link inside a sentence is the sentence's. A wide character (Chinese, Japanese,
     * Korean) takes the room of two.
     */
    wordwrap(out) {
      const blocks = new Map();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent.trim()) continue;
        let block = n.parentElement;
        while (block && block !== document.body && ["inline", "contents"].includes(style(block).display))
          block = block.parentElement;
        if (!block || block === document.body) continue;
        const b = blocks.get(block) ?? { tops: [], text: "" };
        for (const r of textRects(n)) b.tops.push(r.top);
        b.text += n.textContent;
        blocks.set(block, b);
      }
      for (const [el, { tops, text }] of blocks) {
        // A week's day is as narrow as the days beside it leave: a name fills it down its event's length.
        if (!seen(el) || el.closest("svg,pre,code,table,.cal-week__ev")) continue;
        const s = style(el);
        if (s.whiteSpace.startsWith("pre") || s.whiteSpace === "break-spaces") continue;
        // Cut after its first or second line: the rest lays out, unseen.
        if (Number(s.webkitLineClamp) < 3) continue;
        // Lines by their tops: words of another size on the same line sit a few pixels off.
        const step = parseFloat(s.fontSize) * 0.6;
        let lines = 0;
        let last = -Infinity;
        for (const top of tops.sort((a, b) => a - b)) {
          if (top - last <= step) continue;
          lines += 1;
          last = top;
        }
        if (lines < 3) continue;
        const words = text.trim().replace(/\s+/g, " ");
        const parent = el.parentElement;
        const ps = style(parent);
        const row =
          ((ps.display.includes("flex") && !ps.flexDirection.startsWith("column")) ||
            (ps.display.includes("grid") && ps.gridTemplateColumns.split(" ").length > 1)) &&
          flow(parent).length >= 2;
        const room = [...words].reduce((n, ch) => n + (WIDE.test(ch) ? 2 : 1), 0);
        if (room / lines < 12 || (row && words.split(" ").length / lines < 1.6 && room / lines < 20))
          out.push({ rule: "wordwrap", node: el, el: sig(el), box: sig(parent), lines, text: words.slice(0, 60) });
      }
    },
    /**
     * Words broken inside themselves: more lines than words, so the box is narrower than its own words. `wordwrap` looks
     * only at text right inside a row; this catches it however deep the row that squeezes it is (a title beside a bar's
     * buttons, wrapped in a link or an edit-in-place). A name alone, one word of up to 30 letters ("Pesquisador" on an
     * agent's card), on two lines is broken too. A longer word fits no line and wraps, as an address or a code of one
     * piece does (told where it may break, `<wbr>`, it is still one word), and Chinese, Japanese, Korean and Thai break
     * between any two letters. A box that hyphenates
     * (`hyphens: auto`: a narrow calendar item's title) breaks a long word at its syllables on purpose.
     */
    midword(out) {
      for (const el of document.body.querySelectorAll("*")) {
        if (!ownText(el) || !seen(el) || el.closest("svg,pre,code,table") || style(el).hyphens === "auto") continue;
        let text = "";
        const tops = new Set();
        for (const n of el.childNodes) {
          if (n.nodeType !== 3) {
            // A <wbr> sits inside a word; any other element parts two.
            if (n.nodeType === 1 && n.nodeName !== "WBR") text += " ";
            continue;
          }
          text += n.textContent;
          for (const r of textRange(n).getClientRects()) if (r.width > 0) tops.add(Math.round(r.top));
        }
        const word = text.trim();
        const pieces = word.split(/\s+/).filter(Boolean);
        const count = pieces.length;
        // The lines its words may take: an address among them (a line of code) breaks every 30 letters.
        const lines = pieces.reduce((n, piece) => n + Math.ceil(piece.length / 30), 0);
        const name = count === 1 && word.length <= 30 && /^\p{L}+$/u.test(word) && !ANY_BREAK.test(word);
        if ((count >= 2 && tops.size >= 3 && tops.size > lines) || (name && tops.size >= 2))
          out.push({ rule: "midword", node: el, el: sig(el), box: placeOf(el), lines: tops.size, text: words(el) });
      }
    },
    /** A line its "…" leaves a letter or two of ("O…" for an agent's name): it says nothing, the row gave it no room. */
    stub(out) {
      for (const el of document.body.querySelectorAll("*")) {
        if (!ownText(el) || !seen(el) || el.closest("svg,pre,code,table,textarea,input")) continue;
        const s = style(el);
        // An inline box has no width of its own (`clientWidth` 0) and draws no "…": its block does.
        if (s.display === "inline" || s.textOverflow !== "ellipsis" || !["hidden", "clip"].includes(s.overflowX))
          continue;
        if (words(el).length <= 3 || el.clientWidth >= 2.5 * parseFloat(s.fontSize)) continue;
        // Its words' own width: with an ellipsis `scrollWidth` can stay a pixel past the box however much it cut ("Otto" in
        // 34px read "O…" with 35).
        let natural = el.scrollWidth;
        for (const n of el.childNodes)
          if (n.nodeType === 3) natural = Math.max(natural, textRange(n).getBoundingClientRect().width);
        if (natural - el.clientWidth > 0.5)
          out.push({ rule: "stub", node: el, el: sig(el), box: placeOf(el), px: el.clientWidth, text: words(el) });
      }
    },
    viewport(out) {
      const over = document.documentElement.scrollWidth - innerWidth;
      if (over > 1) {
        // Named by what reaches furthest, or one baseline entry for "html" would let every page overflow.
        let far = innerWidth + 1;
        let culprit = null;
        for (const el of document.body.querySelectorAll("*")) {
          if (!seen(el) || inFloat(el) || contained(el)) continue;
          const right = el.getBoundingClientRect().right;
          if (right >= far) {
            far = right;
            culprit = el;
          }
        }
        out.push({ rule: "viewport", node: culprit, el: "html", box: culprit ? sig(culprit) : undefined, px: over });
      }
      for (const el of document.body.querySelectorAll("*")) {
        if (
          !(ownText(el) || el.matches("button,a,input,select,textarea")) ||
          !seen(el) ||
          inFloat(el) ||
          el.closest("svg")
        )
          continue;
        const r = el.getBoundingClientRect();
        // Entirely outside is a closed drawer.
        if (r.right <= innerWidth + 1 || r.left >= innerWidth || r.right <= 0 || contained(el)) continue;
        out.push({ rule: "viewport", node: el, el: sig(el), px: Math.round(r.right - innerWidth), text: words(el) });
      }
    },
    plate(out) {
      const q =
        ".ac-btn--icon,[class*='__remove'],[class*='tile'],[class*='plate'],[class*='__close'],[class*='__clear']";
      for (const el of document.querySelectorAll(q)) {
        if (!seen(el) || el.children.length !== 1 || ownText(el)) continue;
        const icon = el.firstElementChild;
        if (icon.tagName.toLowerCase() !== "svg" || !seen(icon)) continue;
        // A plate drawn by `::before` (a glyph's, a pair of icons' in a row of actions) is what shows, not the box.
        const box = el.getBoundingClientRect();
        const before = getComputedStyle(el, "::before");
        const icons = icon.getBoundingClientRect();
        // One smaller than the icon is a mark in the box's corner (a state's dot), not the plate.
        const drawn =
          before.content !== "none" && before.position === "absolute" && !(parseFloat(before.width) < icons.width);
        const inset = (side) => (drawn ? parseFloat(before[side]) || 0 : 0);
        const a = {
          left: box.left + inset("left"),
          right: box.right - inset("right"),
          top: box.top + inset("top"),
          bottom: box.bottom - inset("bottom"),
        };
        const b = icons;
        const dx = (a.left + a.right - b.left - b.right) / 2;
        const dy = (a.top + a.bottom - b.top - b.bottom) / 2;
        if (Math.abs(dx) > PLATE_DIFF || Math.abs(dy) > PLATE_DIFF)
          out.push({ rule: "plate", node: el, el: sig(el), dx: +dx.toFixed(1), dy: +dy.toFixed(1) });
      }
    },
    stack(out) {
      const q = ".ac-dialog__body,.ac-form,.ac-tabpanel,form";
      // A box with no surface that keeps its controls' rings room (padding its margin gives back, `--ring-room`)
      // stands where its content does.
      const edges = (box) => {
        const r = box.getBoundingClientRect();
        const s = style(box);
        const room = (margin, padding) =>
          hasSurface(s) ? 0 : Math.max(0, Math.min(-parseFloat(margin), parseFloat(padding)));
        return {
          top: r.top + room(s.marginTop, s.paddingTop),
          bottom: r.bottom - room(s.marginBottom, s.paddingBottom),
        };
      };
      for (const el of document.querySelectorAll(q)) {
        if (!seen(el)) continue;
        const s = style(el);
        if (!s.display.includes("flex") || !s.flexDirection.startsWith("column")) continue;
        const want = parseFloat(s.rowGap);
        if (!(want > 0)) continue;
        const kids = flow(el);
        for (let i = 1; i < kids.length; i++) {
          const gap = edges(kids[i]).top - edges(kids[i - 1]).bottom;
          // Sections stand 24 apart wherever they are (the kit's `Section`), more than the parts of a form.
          const sections =
            kids[i].matches(".ac-section:not(.ac-section--divider)") && kids[i - 1].matches(".ac-section");
          if (Math.abs(gap - (sections ? 24 : want)) > GAP_DIFF)
            out.push({
              rule: "stack",
              node: kids[i],
              el: `${sig(kids[i - 1])} + ${sig(kids[i])}`,
              box: sig(el),
              px: +gap.toFixed(1),
              want: sections ? 24 : want,
              text: words(kids[i]),
            });
        }
      }
    },
    /**
     * A side pane (`.thread-panel`: a thread, search, an agent's page, a task's conversation, Auditoria's details) on a
     * desktop window floats 8px in from the window's top (the sheet's top line), right and bottom, never touching its
     * left, over a scrim (the element right before it) that covers the whole window, the sidebar included. Phones take
     * the whole screen.
     */
    floating(out) {
      if (innerWidth < DESKTOP_MIN) return;
      const GAP = 8;
      // An inline position is a test's own stand-in for a narrow window, not the app's layout. A live file's docked
      // conversation is a column of the work area beside the file's page, with no scrim, never over it (ADR 0199).
      // One opened from a dialog (a file over the viewer) hangs inside it and floats over the dialog's box, its scrim
      // dimming only the dialog: the dialog is its frame there, the window everywhere else. A file opened from a
      // conversation (`.lf-sheet`) is centered in the viewer's frame instead, 16 from every edge.
      for (const pane of document.querySelectorAll(".thread-panel:not([style], .lf-talk)")) {
        if (!seen(pane)) continue;
        const a = pane.getBoundingClientRect();
        const host = pane.parentElement?.closest(".ac-details");
        const f = host ? host.getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        const centered = pane.matches(".lf-sheet");
        const gap = centered ? 16 : GAP;
        const gaps = { Top: a.top - f.top - gap, Right: f.right - a.right - gap, Bottom: f.bottom - a.bottom - gap };
        if (centered || a.left - f.left < gap) gaps.Left = a.left - f.left - gap;
        const before = pane.previousElementSibling;
        const scrim = before?.matches(".thread-panel__scrim") ? before : null;
        const s = scrim?.getBoundingClientRect();
        const edges = s && [s.left - f.left, s.top - f.top, f.right - s.right, f.bottom - s.bottom];
        const off = edges ? edges.reduce((sum, px) => sum + Math.abs(px), 0) : Number.POSITIVE_INFINITY;
        if (off > 2)
          out.push({ rule: "floating", node: scrim ?? pane, el: sig(scrim ?? pane), box: sig(pane), side: "Scrim" });
        for (const [side, px] of Object.entries(gaps)) {
          if (Math.abs(px) > 0.5)
            out.push({
              rule: "floating",
              node: pane,
              el: sig(pane),
              box: sig(pane.parentElement),
              side,
              px: +px.toFixed(1),
            });
        }
      }
    },
    /** A message's head that shows its time with no name beside it: a face over a bare time reads as a broken line. */
    nameless(out) {
      for (const head of document.querySelectorAll(".ac-msg__head")) {
        if (!seen(head)) continue;
        const time = head.querySelector(".ac-msg__time");
        const name = head.querySelector(".ac-msg__author");
        if (!time || !seen(time)) continue;
        if (name && seen(name) && contentRect(name)) continue;
        out.push({ rule: "nameless", node: head, el: sig(head), box: placeOf(head), text: words(time) });
      }
    },
    /**
     * Two things side by side in a row, words next to a field, an icon, a pill or a button: at least the kit's smallest
     * gap between them. A box that shows a plate under the pointer (an in-place title, a link button) counts as its
     * whole box, the plate's, even at rest. A field's own affixes, a segmented control and a split control (its words
     * and the button beside them in one frame, a hairline between) are drawn as one.
     */
    touch(out) {
      const control = (el) => {
        if (el.matches("button,input,textarea,select,svg,img,canvas,[role=button],[class*='pill'],[class*='chip']"))
          return true;
        const s = style(el);
        if (hasSurface(s)) return true;
        const parent = el.parentElement;
        return ["pointer", "text"].includes(s.cursor) && (!parent || style(parent).cursor !== s.cursor);
      };
      for (const row of document.body.querySelectorAll("*")) {
        if (!seen(row) || row.closest("svg,.ac-input-affix,.ac-seg,.ac-split")) continue;
        const s = style(row);
        if (!s.display.includes("flex") || s.flexDirection.startsWith("column")) continue;
        const kids = flow(row);
        for (let i = 1; i < kids.length; i++) {
          const [a, b] = [kids[i - 1], kids[i]];
          // Words on one side, a control on the other: two controls side by side (a toolbar's ghost buttons, a pill's
          // actions, faces in a stack) are drawn as one group.
          const ca = control(a);
          if (ca === control(b) || !((ca ? b : a).textContent ?? "").trim()) continue;
          const ra = a.getBoundingClientRect();
          const rb = b.getBoundingClientRect();
          // Columns of a layout (a list beside a pane) are no inline items.
          if (Math.max(ra.height, rb.height) > INLINE_MAX) continue;
          // On different lines of a wrapping row: not side by side.
          if (Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top) <= 0) continue;
          const gap = Math.max(rb.left - ra.right, ra.left - rb.right);
          if (gap < GAP_MIN - 0.25)
            out.push({
              rule: "touch",
              node: b,
              el: `${sig(a)} + ${sig(b)}`,
              box: sig(row),
              px: +gap.toFixed(1),
              text: words(b),
            });
        }
      }
    },
    /**
     * A quiet line across the conversation sitting on a bubble above or under it, with no gap between them. Within one
     * layer only: a dialog's line lies over the bubbles of the page behind it and touches none of them.
     */
    quiet(out) {
      const layer = (el) => el.closest("[role=dialog],[role=alertdialog]");
      const bubbles = [...document.querySelectorAll(".ac-msg__text")].filter(
        (b) => seen(b) && painted(style(b).backgroundColor),
      );
      for (const line of document.querySelectorAll(".consult-pair,.ac-divider,.channel__unread")) {
        if (!seen(line)) continue;
        const l = line.getBoundingClientRect();
        const own = layer(line);
        for (const b of bubbles) {
          if (layer(b) !== own) continue;
          const r = b.getBoundingClientRect();
          if (Math.min(l.right, r.right) - Math.max(l.left, r.left) <= 0) continue;
          const gap = Math.max(r.top - l.bottom, l.top - r.bottom);
          if (gap < QUIET_MIN)
            out.push({ rule: "quiet", node: line, el: sig(line), box: sig(b), px: +gap.toFixed(1), text: words(line) });
        }
      }
    },
    /** A bubble's status and the time in it fit their box. Its hover clock fits the row even before it fades in. */
    stampout(out) {
      for (const stamp of document.querySelectorAll(".ac-msg__stamp, .ac-msg__bubble-time, .ac-msg__in-time")) {
        const s = stamp.getBoundingClientRect();
        if (!s.width || !s.height) continue;
        const b = stamp.parentElement.getBoundingClientRect();
        const px = Math.max(b.left - s.left, s.right - b.right);
        if (px > 0.5)
          out.push({
            rule: "stampout",
            node: stamp,
            el: sig(stamp),
            box: sig(stamp.parentElement),
            px: +px.toFixed(1),
            text: words(stamp),
          });
      }
    },
    /**
     * The time in a bubble, and the clock in the opposite margin even when revealed on hover, clear the words and every
     * card of its row (a card painted over it leaves the clock's last digits peeking past its edge).
     */
    stampover(out) {
      for (const stamp of document.querySelectorAll(".ac-msg__stamp, .ac-msg__bubble-time, .ac-msg__in-time")) {
        if (style(stamp).position !== "absolute") continue;
        const s = stamp.getBoundingClientRect();
        if (!s.width || !s.height) continue;
        const margin = stamp.classList.contains("ac-msg__bubble-time");
        const bubble = margin ? stamp.parentElement.querySelector(":scope > .ac-msg__body") : stamp.parentElement;
        if (!bubble) continue;
        let px = 0;
        if (margin)
          for (const card of bubble.querySelectorAll(".ac-msgcard")) {
            if (!seen(card)) continue;
            const c = card.getBoundingClientRect();
            if (Math.min(c.bottom, s.bottom) - Math.max(c.top, s.top) > 1)
              px = Math.max(px, Math.min(c.right, s.right) - Math.max(c.left, s.left));
          }
        const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!n.textContent.trim() || stamp.contains(n) || !seen(n.parentElement)) continue;
          if (n.parentElement.closest(".ac-visually-hidden")) continue;
          // A folded message still lays out the lines it cuts.
          const fold = n.parentElement.closest(".msg-clip--cut")?.getBoundingClientRect().bottom ?? Infinity;
          for (const t of textRects(n))
            if (Math.min(t.bottom, s.bottom, fold) - Math.max(t.top, s.top) > 1)
              px = Math.max(px, Math.min(t.right, s.right) - Math.max(t.left, s.left));
        }
        if (px > 0.5)
          out.push({
            rule: "stampover",
            node: stamp,
            el: sig(stamp),
            box: sig(stamp.parentElement),
            px: +px.toFixed(1),
            text: words(stamp),
          });
      }
    },
    /**
     * A grouped message's receipt (`.ac-msg__aside`, in its gutter) never sits under the row's bar
     * (`.ac-msg__actions`, measured where it stands at rest, laid out though unseen) and never leaves the row on its
     * left, at any text size.
     */
    msgaside(out) {
      for (const aside of document.querySelectorAll(".ac-msg--grouped .ac-msg__aside")) {
        if (!seen(aside)) continue;
        const row = aside.closest(".ac-msg");
        const a = aside.getBoundingClientRect();
        const r = row.getBoundingClientRect();
        const bar = row.querySelector(":scope > .ac-msg__body > .ac-msg__actions");
        const b = bar && style(bar).display !== "none" ? bar.getBoundingClientRect() : null;
        const ox = b ? Math.min(a.right, b.right) - Math.max(a.left, b.left) : 0;
        const oy = b ? Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) : 0;
        const px = Math.max(ox > 0.5 && oy > 0.5 ? Math.min(ox, oy) : 0, r.left - a.left);
        if (px > 0.5) out.push({ rule: "msgaside", node: aside, el: sig(aside), box: sig(row), px: +px.toFixed(1) });
      }
    },
    /**
     * A message that mentions me paints a plate past its words (its `--msg-block`, paid back by the list): the plate
     * never reaches into the message above or under it, whose words would then sit on its edge.
     */
    plateover(out) {
      for (const row of document.querySelectorAll(".ac-msg--mentions-me")) {
        if (!seen(row)) continue;
        const r = row.getBoundingClientRect();
        for (const near of [row.previousElementSibling, row.nextElementSibling]) {
          if (!near?.matches(".ac-msg") || !seen(near)) continue;
          const n = near.getBoundingClientRect();
          const ox = Math.min(r.right, n.right) - Math.max(r.left, n.left);
          const oy = Math.min(r.bottom, n.bottom) - Math.max(r.top, n.top);
          if (ox > 0.5 && oy > 0.5)
            out.push({ rule: "plateover", node: row, el: sig(row), box: sig(near), px: +oy.toFixed(1) });
        }
      }
    },
    /**
     * A face beside a bubble and its badge never leave their conversation's row, at its foot or over its top: a long
     * list's rows contain their paint (`content-visibility: auto`), which cuts what leaves a row's box, as it cut a
     * face's badge under the last bubble and its top while the name alone was the row. A row skipped before its first
     * frame has nothing laid out in it yet: nothing a person sees.
     */
    rowbadge(out) {
      for (const part of document.querySelectorAll(
        ".channel__messages > .ac-msg :is(.ac-avatar__badge, .ac-msg__bubble-face)",
      )) {
        if (!seen(part) || !part.checkVisibility({ contentVisibilityAuto: true })) continue;
        const row = part.closest(".channel__messages > .ac-msg");
        const p = part.getBoundingClientRect();
        const r = row.getBoundingClientRect();
        const px = Math.max(p.bottom - r.bottom, r.top - p.top);
        if (px > 0.5) out.push({ rule: "rowbadge", node: part, el: sig(part), box: sig(row), px: +px.toFixed(1) });
      }
    },
    /**
     * A line inside a message (a stopped reply, a stand-in, a request) starts where the message's words start, and so
     * do its actions when they wrap under its sentence: only a line standing alone in the conversation is centred. A
     * line set to the end (an own bubble's tab) is its look's choice.
     */
    pillstart(out) {
      for (const pill of document.querySelectorAll(".ac-msg__body > .ac-eventpill")) {
        const frame = pill.querySelector(":scope > .ac-eventpill__frame");
        if (!frame || !seen(frame)) continue;
        const main = frame.querySelector(":scope > .ac-eventpill__main");
        const actions = frame.querySelector(":scope > .ac-eventpill__actions");
        const pairs = [[frame, pill]];
        if (main && actions && seen(actions))
          if (actions.getBoundingClientRect().top >= main.getBoundingClientRect().bottom - 0.5)
            pairs.push([actions, frame]);
        for (const [el, box] of pairs) {
          const b = box.getBoundingClientRect();
          const s = style(box);
          const left = b.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft);
          const right = b.right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight);
          const r = el.getBoundingClientRect();
          const px = r.left - left;
          if (px > 0.5 && Math.abs(px - (right - r.right)) < 1)
            out.push({ rule: "pillstart", node: el, el: sig(el), box: sig(box), px: +px.toFixed(1) });
        }
      }
    },
    /** An event immediately under a text bubble shares its speaker-side edge and the two small facing corners. */
    pilljoin(out) {
      for (const pill of document.querySelectorAll(
        '.ac-msg[data-look="bubbles"] > .ac-msg__body > .ac-msg__text + .ac-eventpill',
      )) {
        const bubble = pill.previousElementSibling;
        const frame = pill.querySelector(":scope > .ac-eventpill__frame");
        if (!frame || !seen(frame) || !seen(bubble)) continue;
        const own = pill.closest(".ac-msg").classList.contains("ac-msg--own");
        const edge = own ? "right" : "left";
        const side = own ? "Right" : "Left";
        const offset = frame.getBoundingClientRect()[edge] - bubble.getBoundingClientRect()[edge];
        const top = parseFloat(style(frame)[`borderTop${side}Radius`]);
        const bottom = parseFloat(style(bubble)[`borderBottom${side}Radius`]);
        const outer = parseFloat(style(frame)[`borderBottom${side}Radius`]);
        if (Math.abs(offset) > 0.5 || top !== bottom || top >= outer)
          out.push({
            rule: "pilljoin",
            node: frame,
            el: sig(frame),
            box: sig(bubble),
            side: edge,
            top,
            bottom,
            offset,
          });
      }
    },
    /**
     * A box that scrolls for a few px: margins, a border or rounding past its edge show a scrollbar (and let the wheel
     * nudge it) over content that, to the eye, fits. The check keeps one only if it stays in a taller window
     * (`lasting` in check.ts). A box with no class of its own is named by the nearest one with a class around it, so
     * its baseline entry can't excuse every other nameless box.
     */
    sliver(out) {
      const SLIVER_MAX = 4;
      for (const el of document.body.querySelectorAll("*")) {
        const y = style(el).overflowY;
        if ((y !== "auto" && y !== "scroll") || el.matches("textarea,input,select") || !seen(el)) continue;
        const px = el.scrollHeight - el.clientHeight;
        if (!(px > 0 && px < SLIVER_MAX)) continue;
        let box;
        if (sig(el) === el.tagName.toLowerCase())
          for (let p = el.parentElement; !box && p && p !== document.body; p = p.parentElement)
            if (sig(p) !== p.tagName.toLowerCase()) box = sig(p);
        out.push({ rule: "sliver", node: el, el: sig(el), ...(box ? { box } : {}), px });
      }
    },
    /**
     * A square (a face, a tile, a picture or a box with a surface, 24 to 64px) leading a row, with words on three or more
     * lines beside it and nothing under it: it owns a column while the words are squeezed. Face, name and role go on one
     * line, the rest under them at the row's full width (MediaRow). A channel's or a thread's messages keep their face
     * column. A conversation with no faces (`data-faces="false"`, a DM whose sides say who spoke) shows none at all. A
     * file's card in the composer (`ComposerFile`) is one height whatever it holds: its picture is as tall as its three
     * lines at most, the name cut in the middle to fit, so nothing beside it is squeezed.
     */
    squarecol(out) {
      for (const face of document.querySelectorAll("[data-faces='false'] .ac-msg__avatar")) {
        if (seen(face)) out.push({ rule: "squarecol", node: face, el: sig(face), box: placeOf(face), lines: 0 });
      }
      for (const row of document.body.querySelectorAll("*")) {
        if (!seen(row) || row.matches(".ac-msg, .ac-composer__file") || row.closest("svg") || !isRow(style(row)))
          continue;
        const kids = flow(row);
        if (kids.length < 2) continue;
        const square = kids[0];
        const r = square.getBoundingClientRect();
        if (r.width < 23.5 || r.width > 64.5 || Math.abs(r.width - r.height) > 1) continue;
        if (
          !square.matches(FACE) &&
          !square.querySelector(":scope > img, :scope > canvas") &&
          !hasSurface(style(square))
        )
          continue;
        // What ends the row after the words (a count, "Novo") sits on the row's middle in a column of its own: between
        // two lines, it is none of theirs.
        const words = kids.slice(1).find((k) => visibleText(k));
        const end = words ? words.getBoundingClientRect().right : Number.POSITIVE_INFINITY;
        const beside = [];
        for (const kid of kids.slice(1)) {
          if (kid !== words && kid.getBoundingClientRect().left >= end - 1) continue;
          const walker = document.createTreeWalker(kid, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!n.textContent.trim() || !seen(n.parentElement)) continue;
            beside.push(...textRects(n).filter((t) => t.left >= r.right - 1));
          }
        }
        const lines = lineCount(beside);
        if (lines < 3) continue;
        const under = kids.slice(1).some((k) => {
          const b = k.getBoundingClientRect();
          return b.top >= r.bottom - 0.5 && b.left < r.right && b.right > r.left;
        });
        if (!under) out.push({ rule: "squarecol", node: square, el: sig(square), box: sig(row), lines });
      }
    },
    /**
     * A face or a mark in an option keeps the row's room around it while the option is highlighted: 6 above and below
     * (10 on touch) and 6 from its start, so it never touches the highlight's edge (OptionRow). A list row with a plate
     * at rest (a fill: selected, current) keeps 8 around its lead; one between hairlines, 8 above and below. A face that
     * is the item itself (`FACE_ITEM`) has no row around it.
     */
    rim(out) {
      const touch = matchMedia("(pointer: coarse)").matches;
      const leadOf = (row) => {
        const first = flow(row)[0];
        if (!first) return null;
        const inner = first.matches(".ac-menu__leading") ? flow(first)[0] : first;
        return inner && (inner.matches(FACE) || inner.tagName.toLowerCase() === "svg") && seen(inner) ? inner : null;
      };
      const room = (lead, row) => {
        const a = lead.getBoundingClientRect();
        const b = row.getBoundingClientRect();
        const s = style(row);
        return {
          top: a.top - b.top - parseFloat(s.borderTopWidth),
          bottom: b.bottom - parseFloat(s.borderBottomWidth) - a.bottom,
          start: a.left - b.left - parseFloat(s.borderLeftWidth),
          end: b.right - parseFloat(s.borderRightWidth) - a.right,
        };
      };
      const options = new Set(
        [...document.querySelectorAll("[role=option],[role^=menuitem],.ac-menu__item")].filter(seen),
      );
      for (const opt of options) {
        const lead = opt.matches(FACE_ITEM) ? null : leadOf(opt);
        if (!lead) continue;
        const had = opt.hasAttribute("data-highlighted");
        if (!had) opt.setAttribute("data-highlighted", "");
        const px = room(lead, opt);
        if (!had) opt.removeAttribute("data-highlighted");
        const block = touch ? 10 : 6;
        const short = [
          ["top", px.top, block],
          ["bottom", px.bottom, block],
          ["start", px.start, 6],
        ].find(([, v, want]) => v < want - 0.5);
        if (short)
          out.push({ rule: "rim", node: opt, el: sig(lead), box: sig(opt), side: short[0], px: +short[1].toFixed(1) });
      }
      for (const row of document.querySelectorAll("li,[role=row],[role=listitem],[class*='row'],[class*='item']")) {
        if (!seen(row) || options.has(row) || row.closest("[role=option],[role^=menuitem],.ac-menu__item,svg"))
          continue;
        if (!row.matches("li,[role=row],[role=listitem]") && !ROW_ITEM.test(row.className)) continue;
        const s = style(row);
        if (!isRow(s)) continue;
        // A plate (a fill, a shadow) shows every side; hairlines only the room above and below.
        const plate = painted(s.backgroundColor) || s.boxShadow !== "none";
        const lined = SIDES.some((d) => parseFloat(s[`border${d}Width`]) > 0 && s[`border${d}Style`] !== "none");
        if (!plate && !lined) continue;
        const lead = leadOf(row);
        if (!lead) continue;
        const px = room(lead, row);
        const short = (plate ? ["top", "bottom", "start"] : ["top", "bottom"])
          .map((side) => [side, px[side]])
          .find(([, v]) => v < 7.5);
        if (short)
          out.push({ rule: "rim", node: row, el: sig(lead), box: sig(row), side: short[0], px: +short[1].toFixed(1) });
      }
    },
    /**
     * Words right after an inline box that leads with a face or a glyph (an inline-flex name with its face) sit on the
     * baseline of that box's own words, within 0.5px. An inline-flex box's baseline is its first item's: a face's initial.
     */
    inlinebase(out) {
      for (const box of document.body.querySelectorAll("*")) {
        if (!seen(box) || !/^inline-(flex|grid)$/.test(style(box).display)) continue;
        const nodes = flowNodes(box);
        const lead = nodes[0];
        if (lead?.nodeType !== 1 || !(lead.matches(FACE) || glyphOf(lead))) continue;
        const own = nodes.slice(1).map(wordsOf).find(Boolean);
        if (!own) continue;
        let next = null;
        for (let at = box; at && !next; at = at.parentElement) {
          for (let n = at.nextSibling; n; n = n.nextSibling) {
            if (n.nodeType === 3 && n.textContent.trim()) next = n;
            else if (n.nodeType === 1 && seen(n) && style(n).display.startsWith("inline")) next = firstWords(n);
            if (next || (n.nodeType === 1 && seen(n))) break;
          }
          if (!at.parentElement || style(at.parentElement).display !== "inline") break;
        }
        if (!next) continue;
        const a = capsAt(own);
        const b = capsAt(next);
        if (!a || !b) continue;
        const px = b.base - a.base;
        // The words after it wrapped to the next line: no line to share.
        if (Math.abs(px) > lineHeightOf(box) / 2) continue;
        if (Math.abs(px) > 0.5)
          out.push({
            rule: "inlinebase",
            node: box,
            el: sig(box),
            box: placeOf(box),
            px: +px.toFixed(1),
            text: words(box),
          });
      }
    },
    /**
     * Rule 10 in a row: a way out that reads on from one line of words (a link or a button with no plate, 16 or less
     * after where they end, in a row that keeps one line: Resolve after a widget's failure) stands on their baseline
     * within 1px. Placed by its box instead (at its row's foot, a padding counted from the box beside it) it drifts off
     * them, a line or a whole card away, as soon as that box changes. After two lines (a title and its line) an action
     * ends the row, centred on them; a row that wraps may send it under its words (`.ac-actline`).
     */
    actbase(out) {
      const CONTROL = "a,button,input,select,textarea,[role=button],[role=combobox]";
      /** The boxes of every line of words `node` shows. */
      const shown = (node) => {
        if (node.nodeType === 3) return textRects(node);
        const rects = [];
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode())
          if (n.textContent.trim() && seen(n.parentElement) && !n.parentElement.closest("textarea,select,svg"))
            rects.push(...textRects(n));
        return rects;
      };
      for (const el of document.body.querySelectorAll("a,button,[role=button]")) {
        if (!seen(el) || el.closest("svg") || hasSurface(style(el))) continue;
        const own = firstWords(el);
        if (!own) continue;
        // Up through the boxes that hold only it, to its row's item.
        let item = el;
        for (let p = layoutParent(item); p && !isRow(style(p)) && flowNodes(p).length === 1; p = layoutParent(p))
          item = p;
        const row = layoutParent(item);
        if (!row || !seen(row)) continue;
        const s = style(row);
        if (!s.display.includes("flex") || s.flexDirection.startsWith("column") || s.flexWrap !== "nowrap") continue;
        const nodes = flowNodes(row);
        const prev = nodes[nodes.indexOf(item) - 1];
        // After words: text, or a box of words with no plate, never another control.
        if (!prev || (prev.nodeType === 1 && (prev.matches(CONTROL) || hasSurface(style(prev))))) continue;
        const before = prev.nodeType === 3 ? prev : lastWords(prev);
        if (!before || lineCount(shown(prev)) !== 1) continue;
        // Words of a control of their own (a card one picks, a fan of them) are that control's, not a line it reads on from.
        const owner = before.parentElement.closest(CONTROL);
        if (owner && prev !== owner && prev.contains(owner)) continue;
        // Where its words end: their last letter, or their box's edge where they end in "…" (cut words lay out whole).
        const end = Math.min(
          Math.max(...textRects(before).map((r) => r.right)),
          prev.nodeType === 3 ? Number.POSITIVE_INFINITY : prev.getBoundingClientRect().right,
        );
        const gap = el.getBoundingClientRect().left - end;
        if (gap < -0.5 || gap > 16.5) continue;
        const a = capsAt(before, true);
        const b = capsAt(own);
        if (!a || !b) continue;
        const px = b.base - a.base;
        if (Math.abs(px) > 1)
          out.push({ rule: "actbase", node: el, el: sig(el), box: sig(row), px: +px.toFixed(1), text: words(el) });
      }
    },
    /**
     * A glyph's middle on its line's capitals' middle, within 1px, where the eye centres a sign beside words: a row's
     * lead (a glyph, or a face no taller than 1.25 lines) on its first line, and a glyph inside or after words (an svg, or
     * a wordless box around one: a hint's ⓘ, a mark) on those words, in a line of text or in a row, and a face that is a
     * word of its line (`.ac-who`) on that line. The kit's marks that draw no svg (`MARKS`: the working orbit, the done,
     * failed and stop squares, the wait) are glyphs here too, and so is the box that leads a checkbox pill (`BOXES`). A
     * person's initials sit within 0.5px of their tile's middle.
     */
    iconmid(out) {
      const push = (node, part, px, row) =>
        out.push({
          rule: "iconmid",
          node,
          el: sig(node),
          box: row ? sig(row) : placeOf(node),
          part,
          px: +px.toFixed(1),
        });
      const leads = new Set();
      for (const row of document.body.querySelectorAll("*")) {
        if (!seen(row) || row.closest("svg") || !isRow(style(row))) continue;
        const nodes = flowNodes(row);
        const lead = nodes[0];
        if (lead?.nodeType !== 1) continue;
        const mark = glyphOf(lead) ?? markOf(lead) ?? (lead.matches(`${FACE},${BOXES}`) ? lead : null);
        if (!mark) continue;
        const text = nodes.slice(1).map(wordsOf).find(Boolean);
        if (!text) continue;
        const box = mark.getBoundingClientRect();
        if (box.height > 1.25 * lineHeightOf(text.parentElement) + 0.5) continue;
        leads.add(mark);
        leads.add(lead);
        // On the first line's capitals instead (a face line, a name that rises, an option card's face): `captop`'s.
        const risen = text.parentElement.closest(".ac-captop");
        if (row.matches(".ac-faceline") || (risen && risen !== row && row.contains(risen))) continue;
        if (row.matches(".ac-option") && lead.matches(FACE)) continue;
        // A row that wrapped puts its words under the lead, not beside it: no line to share.
        const first = textRects(text)[0];
        if (!first || Math.min(first.bottom, box.bottom) <= Math.max(first.top, box.top)) continue;
        if (Math.abs((box.top + box.bottom) / 2 - (capsAt(text)?.mid ?? 0)) <= 1) continue;
        const caps = probeAt(text, () => mark.getBoundingClientRect());
        // The probe moved the lead (a line that fit exactly and wrapped): this layout can't be measured this way.
        if (!caps || Math.abs(caps.beside.top - box.top) > 0.5) continue;
        const px = (box.top + box.bottom) / 2 - caps.mid;
        if (Math.abs(px) > 1) push(lead, "lead", px, row);
      }
      const glyphs = `svg,${MARKS}`;
      for (const svg of document.body.querySelectorAll(glyphs)) {
        if (!seen(svg) || leads.has(svg) || svg.parentElement?.closest("svg,.ac-avatar,.ac-rolemark")) continue;
        let glyph = svg;
        for (let p = svg.parentElement; p && p !== document.body; p = p.parentElement) {
          const ps = style(p);
          if (ps.display === "contents") continue;
          if (visibleText(p) || hasSurface(ps) || [...p.querySelectorAll(glyphs)].filter(seen).length !== 1) break;
          if (p.matches("button,a,[role=button]") && !p.matches(".ac-hint")) break;
          if (style(glyph).display.startsWith("inline") && !ps.display.startsWith("inline")) break;
          glyph = p;
        }
        if (leads.has(glyph)) continue;
        const box = glyph.getBoundingClientRect();
        if (box.height < 8) continue;
        let caps = null;
        if (style(glyph).display.startsWith("inline")) {
          let line = glyph.parentElement;
          while (line && style(line).display === "inline") line = line.parentElement;
          if (!line || box.height > 1.25 * lineHeightOf(line) + 0.5) continue;
          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          let shares = false;
          for (let n = walker.nextNode(); n && !shares; n = walker.nextNode()) {
            if (!n.textContent.trim() || glyph.contains(n) || !seen(n.parentElement)) continue;
            let inline = true;
            for (let p = n.parentElement; p && p !== line; p = p.parentElement)
              if (style(p).display !== "inline") inline = false;
            shares = inline && textRects(n).some((t) => sameLine(t, box));
          }
          if (shares) caps = capsAfter(glyph);
        } else {
          const row = layoutParent(glyph);
          if (!row || !isRow(style(row))) continue;
          const nodes = flowNodes(row);
          const at = nodes.indexOf(glyph);
          const words = at > 0 ? nodes[at - 1] : null;
          const before = words ? wordsOf(words) : null;
          if (!before || box.height > 1.25 * lineHeightOf(before.parentElement) + 0.5) continue;
          // After words on one line, on that line. In a row of two lines or more (a select's name and its line, a
          // setting's name over its value) a glyph ends the control, centred on it.
          const lines = [];
          const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode())
            if (n.textContent.trim() && !glyph.contains(n) && seen(n.parentElement)) lines.push(textRects(n));
          // A wrapped text beside taller words overlaps them line after line, and would chain into one.
          const wraps = lines.some((rects) => lineCount(rects) > 1);
          if (!wraps && lineCount(lines.flat()) === 1 && lines.flat().some((t) => sameLine(t, box))) {
            if (Math.abs((box.top + box.bottom) / 2 - (capsAt(before)?.mid ?? 0)) <= 1) continue;
            caps = probeAt(before, () => glyph.getBoundingClientRect());
            // As for a lead: the probe moved the glyph, so this layout can't be measured this way.
            if (caps && Math.abs(caps.beside.top - box.top) > 0.5) continue;
          }
        }
        if (!caps) continue;
        const px = (box.top + box.bottom) / 2 - caps.mid;
        if (Math.abs(px) > 1) push(glyph, "inline", px);
      }
      for (const face of document.querySelectorAll(".ac-who > .ac-avatar")) {
        if (!seen(face) || leads.has(face)) continue;
        const r = face.getBoundingClientRect();
        const px = (r.top + r.bottom) / 2 - capsAfter(face).mid;
        if (Math.abs(px) > 1) push(face, "word", px);
      }
      for (const face of document.querySelectorAll(".ac-avatar")) {
        if (!seen(face) || face.querySelector("img,canvas")) continue;
        const text = firstWords(face);
        const caps = text && capsAt(text);
        if (!caps) continue;
        const r = face.getBoundingClientRect();
        const px = caps.mid - (r.top + r.bottom) / 2;
        if (Math.abs(px) > 0.5) push(face, "initials", px);
      }
    },
    /**
     * In a stack of fields (a box holding two or more), each field's control is as wide as the field and as tall as the
     * stack's usual control, within 1 and 0.5px. A button that shows a value is drawn as a select, never a plain button.
     * A control that grows with what it holds (a chip field's tokens, picks on a second line) a line or more past its
     * min-height is measured by that min-height: its first line is the one that matches.
     */
    fieldwidth(out) {
      const LABEL = ".ac-field__label,.ac-field__label-row,.ac-hintline";
      const TOGGLE =
        "[role=checkbox],[role=radio],[role=switch],[role=radiogroup],input[type=checkbox],input[type=radio]";
      const heightOf = (c) => {
        const h = c.getBoundingClientRect().height;
        if (c.matches("textarea") || c.querySelector("textarea")) return h;
        const min = parseFloat(style(c).minHeight) || 0;
        return min > 0 && h - min >= 16 ? min : h;
      };
      const stacks = new Set();
      for (const field of document.querySelectorAll(".ac-field")) {
        const p = layoutParent(field);
        if (p && seen(field)) stacks.add(p);
      }
      for (const stack of stacks) {
        const pairs = flow(stack)
          .filter((f) => f.matches(".ac-field:not(.ac-field--inline)"))
          .map((field) => [field, flow(field).find((c) => !c.matches(LABEL))]);
        if (pairs.length < 2) continue;
        // What a person fills or picks: a help line in the control's place is no control.
        const CONTROL =
          "input,select,textarea,button,[role=combobox],[role=button],[contenteditable],.ac-select,.ac-seg,.ac-input-affix";
        const controls = pairs.filter(
          ([, c]) =>
            c && (c.matches(CONTROL) || c.querySelector(CONTROL)) && !c.matches(TOGGLE) && !c.querySelector(TOGGLE),
        );
        const count = new Map();
        for (const [, c] of controls) {
          // A field that grows with its words is as tall as they are (a test's page, laid out nowhere, leaves it none).
          if (c.matches(".ac-input--grow")) continue;
          const h = Math.round(heightOf(c) * 2) / 2;
          count.set(h, (count.get(h) ?? 0) + 1);
        }
        const usual = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
        for (const [field, control] of controls) {
          const fs = style(field);
          const inner =
            field.getBoundingClientRect().width -
            parseFloat(fs.paddingLeft) -
            parseFloat(fs.paddingRight) -
            parseFloat(fs.borderLeftWidth) -
            parseFloat(fs.borderRightWidth);
          const c = control.getBoundingClientRect();
          const h = heightOf(control);
          const base = { rule: "fieldwidth", node: control, el: sig(control), box: sig(field) };
          if (control.matches(".ac-btn")) out.push({ ...base, drawn: "button", text: words(control) });
          if (Math.abs(c.width - inner) > 1) out.push({ ...base, side: "width", px: +(c.width - inner).toFixed(1) });
          const tall = control.matches("textarea") || control.querySelector("textarea") || h > 2 * usual;
          if (!tall && Math.abs(h - usual) > 0.5) out.push({ ...base, side: "height", px: +(h - usual).toFixed(1) });
        }
      }
    },
    /**
     * Rounded inside rounded: a plate or a face near a corner of the box it sits on, with room between them, has that
     * box's corner less the room (`outer - gap`). In a fully round pill that makes what sits at its ends fully round. A
     * thing flush with the edge is `corner`'s. Percent corners resolve against the box, every corner clamps to half the
     * shorter side, as the browser draws them. Only on the surfaces built to it (the notice island, toasts, the kit's
     * notices and the computer's stage): elsewhere a card's buttons keep the kit's own corner.
     */
    nest(out) {
      const NESTED = ".ni,.ac-toast,.ac-notice,.cmp-banner";
      const CORNERS = [
        ["TopLeft", "Top", "Left"],
        ["TopRight", "Top", "Right"],
        ["BottomLeft", "Bottom", "Left"],
        ["BottomRight", "Bottom", "Right"],
      ];
      const REACH = 24;
      const radius = (s, name, r) => {
        const v = s[`border${name}Radius`].split(" ")[0];
        const px = v.endsWith("%") ? (parseFloat(v) / 100) * r.width : parseFloat(v);
        return Math.min(px || 0, r.width / 2, r.height / 2);
      };
      for (const el of document.body.querySelectorAll("*")) {
        if (!seen(el) || el.closest("svg")) continue;
        const s = style(el);
        if (!hasSurface(s) && !el.matches(FACE)) continue;
        // What a rounded box between them clips (a face's canvas, a tile's picture) takes that box's corner, not its own.
        let box = el.parentElement;
        let clipped = false;
        for (; box && box !== document.body && !hasSurface(style(box)); box = box.parentElement) {
          const ps = style(box);
          if (ps.overflowX !== "visible" && parseFloat(ps.borderTopLeftRadius) > 0) clipped = true;
        }
        if (clipped || !box || box === document.body || !box.matches(NESTED)) continue;
        const bs = style(box);
        const a = el.getBoundingClientRect();
        const b = box.getBoundingClientRect();
        const gap = {
          Top: a.top - b.top - parseFloat(bs.borderTopWidth),
          Bottom: b.bottom - parseFloat(bs.borderBottomWidth) - a.bottom,
          Left: a.left - b.left - parseFloat(bs.borderLeftWidth),
          Right: b.right - parseFloat(bs.borderRightWidth) - a.right,
        };
        // An agent's cut corner (`--radius-agent`) is its mark, not a curve to follow.
        const cut = el.matches(".ac-avatar--agent:not(.ac-avatar--framed)") ? "BottomLeft" : null;
        for (const [name, v, h] of CORNERS) {
          if (name === cut || gap[v] > REACH || gap[h] > REACH) continue;
          const g = Math.min(gap[v], gap[h]);
          if (g < 1) continue;
          const want = radius(bs, name, b) - g;
          if (!(want > 2)) continue;
          const own = radius(s, name, a);
          if (Math.abs(own - want) > 1.5)
            out.push({
              rule: "nest",
              node: el,
              el: sig(el),
              box: sig(box),
              side: name,
              px: +own.toFixed(1),
              want: +want.toFixed(1),
            });
        }
      }
    },
    /**
     * A ring (an inset shadow, an outline, a border on both sides of a corner, a masked line like an agent's aura) whose
     * corner meets the rounded inside corner of the box clipping it is rounded exactly as much: less and the clip cuts
     * it there, more and it curves off the corner, leaving what the box shows past it. A row filled at rest (selected,
     * current) inside a rounded box, clear of its edges, has rounded corners of its own.
     */
    corner(out) {
      const CORNERS = [
        ["TopLeft", "Top", "Left"],
        ["TopRight", "Top", "Right"],
        ["BottomLeft", "Bottom", "Left"],
        ["BottomRight", "Bottom", "Right"],
      ];
      for (const el of document.body.querySelectorAll("*")) {
        if (!seen(el) || el.closest("svg")) continue;
        const s = style(el);
        const ringed =
          s.boxShadow.includes("inset") ||
          (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) ||
          (s.maskImage !== "none" && /exclude|xor/.test(s.maskComposite || s.webkitMaskComposite || ""));
        const lined = (side) => parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== "none";
        const rung = CORNERS.filter(([, v, h]) => ringed || (lined(v) && lined(h)));
        const clip = rung.length ? clipperOf(el) : null;
        if (clip) {
          const cs = style(clip);
          const a = el.getBoundingClientRect();
          const b = clip.getBoundingClientRect();
          const edge = {
            Top: b.top + parseFloat(cs.borderTopWidth),
            Bottom: b.bottom - parseFloat(cs.borderBottomWidth),
            Left: b.left + parseFloat(cs.borderLeftWidth),
            Right: b.right - parseFloat(cs.borderRightWidth),
          };
          const at = { Top: a.top, Bottom: a.bottom, Left: a.left, Right: a.right };
          for (const [name, v, h] of rung) {
            const want = parseFloat(cs[`border${name}Radius`]) - parseFloat(cs[`border${v}Width`]);
            if (!(want > 0.5) || Math.abs(at[v] - edge[v]) > 1 || Math.abs(at[h] - edge[h]) > 1) continue;
            const own = parseFloat(s[`border${name}Radius`]);
            if (Math.abs(own - want) > 0.5)
              out.push({ rule: "corner", node: el, el: sig(el), box: sig(clip), side: name, px: own, want });
          }
        }
        if (!el.matches(PICKED) || !painted(s.backgroundColor)) continue;
        if (CORNERS.some(([name]) => parseFloat(s[`border${name}Radius`]) > 0)) continue;
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const ps = style(p);
          if (!CORNERS.some(([name]) => parseFloat(ps[`border${name}Radius`]) > 0)) continue;
          if (!hasSurface(ps) && ps.overflowX === "visible") continue;
          const a = el.getBoundingClientRect();
          const b = p.getBoundingClientRect();
          if (a.left > b.left + 1 && a.right < b.right - 1 && a.top > b.top + 1 && a.bottom < b.bottom - 1)
            out.push({ rule: "corner", node: el, el: sig(el), box: sig(p), side: "square" });
          break;
        }
      }
    },
    /**
     * A ring drawn outside a box (an outline, or a box shadow with a spread, or a blur of 2px at most) cut by the box that
     * clips or scrolls it, on a side where the box itself is inside it: a border that shows only at the corners.
     */
    clip(out) {
      for (const el of document.body.querySelectorAll("*")) {
        // Inside a row `content-visibility` skips (a conversation's rows before their first frame), the row keeps its
        // placeholder height while its content is measured whole, spilling over the rows below: nothing a person sees.
        if (!seen(el) || el.closest("svg") || !el.checkVisibility({ contentVisibilityAuto: true })) continue;
        const reach = ringReach(style(el));
        if (!Object.values(reach).some((v) => v > 0.5)) continue;
        const clip = clipperOf(el);
        if (!clip) continue;
        const cs = style(clip);
        const a = el.getBoundingClientRect();
        const b = clip.getBoundingClientRect();
        const pad = {
          top: b.top + parseFloat(cs.borderTopWidth),
          bottom: b.bottom - parseFloat(cs.borderBottomWidth),
          left: b.left + parseFloat(cs.borderLeftWidth),
          right: b.right - parseFloat(cs.borderRightWidth),
        };
        // A side of the clip on the window's own edge cuts nothing the window wouldn't. Nor does a scroller's side with
        // more to scroll to: what it cuts there shows whole once scrolled (the work's sheet ends above the window's edge).
        const more = {
          top: clip.scrollTop > 0.5,
          bottom: clip.scrollHeight - clip.clientHeight - clip.scrollTop > 0.5,
          left: clip.scrollLeft > 0.5,
          right: clip.scrollWidth - clip.clientWidth - clip.scrollLeft > 0.5,
        };
        const scrolls = (overflow) => overflow === "auto" || overflow === "scroll";
        const cut = [
          ["top", cs.overflowY, pad.top > 0.5 && a.top >= pad.top - 0.5 && a.top - reach.top < pad.top - 0.5],
          [
            "bottom",
            cs.overflowY,
            pad.bottom < innerHeight - 0.5 &&
              a.bottom <= pad.bottom + 0.5 &&
              a.bottom + reach.bottom > pad.bottom + 0.5,
          ],
          ["left", cs.overflowX, pad.left > 0.5 && a.left >= pad.left - 0.5 && a.left - reach.left < pad.left - 0.5],
          [
            "right",
            cs.overflowX,
            pad.right < innerWidth - 0.5 && a.right <= pad.right + 0.5 && a.right + reach.right > pad.right + 0.5,
          ],
        ].find(([side, overflow, hit]) => hit && overflow !== "visible" && !(scrolls(overflow) && more[side]));
        if (cut) out.push({ rule: "clip", node: el, el: sig(el), box: sig(clip), side: cut[0] });
      }
    },
    /**
     * A popover's own actions (its primary button, its actions' row, the field at its foot) cut by its box: scrolled out
     * of sight instead of pinned to its foot. The box, not the window: where a captured screen puts it isn't Radix's.
     */
    actions(out) {
      for (const pop of document.querySelectorAll(".ac-popover")) {
        if (!seen(pop)) continue;
        const p = pop.getBoundingClientRect();
        for (const el of pop.querySelectorAll(
          ".ac-btn--primary,[class*='actions'] > .ac-btn,[class*='__foot'] input",
        )) {
          if (!seen(el)) continue;
          const r = el.getBoundingClientRect();
          const px = Math.max(r.bottom - p.bottom, p.top - r.top);
          if (px > 0.5)
            out.push({ rule: "actions", node: el, el: sig(el), box: sig(pop), px: +px.toFixed(1), text: words(el) });
        }
      }
    },
    /**
     * A page's first line (its head, a way back, Settings' heading) starts `--page-top` under its page's top and
     * `--page-x` in from its side, within 0.5px: every page, Settings, the wiki and the calendar included. Side by side,
     * Settings' section starts where its nav does. The agent page's sky is that page's own top. A ghost may reach out
     * by its plate, as the kit puts one at a row's edge: its icon and words then stand on the side.
     */
    pagetop(out) {
      const roots = [
        ...document.querySelectorAll(".shell__main > .page:not(.agp),.settings,.wiki__center,.cal-bar"),
      ].map((root) => [root, ["Top", "Left"]]);
      for (const body of document.querySelectorAll(".settings__body")) {
        const nav = body.parentElement?.querySelector(":scope > .settings__nav");
        if (nav && seen(nav) && body.getBoundingClientRect().top < nav.getBoundingClientRect().bottom)
          roots.push([body, ["Top"]]);
      }
      if (!roots.length) return;
      const want = { Top: lengthOf("--page-top"), Left: lengthOf("--page-x") };
      for (const [root, sides] of roots) {
        if (!seen(root)) continue;
        const line = firstLine(root);
        // An empty page's state sits in its middle, by design.
        if (!line || line.closest(".ac-empty")) continue;
        const a = line.getBoundingClientRect();
        const b = root.getBoundingClientRect();
        const s = style(root);
        // A page scrolled down is measured as it stands at its top.
        let scrolled = 0;
        for (let p = line; p !== root; p = p.parentElement) scrolled += p.parentElement.scrollTop;
        const at = {
          Top: a.top - b.top - parseFloat(s.borderTopWidth) + scrolled,
          Left: a.left - b.left - parseFloat(s.borderLeftWidth),
        };
        const reach = line.matches(".ac-btn--ghost") ? parseFloat(style(line).paddingLeft) : 0;
        for (const side of sides) {
          const px = at[side] - want[side];
          if (Math.abs(px) > 0.5 && !(side === "Left" && Math.abs(px + reach) <= 0.5))
            out.push({ rule: "pagetop", node: line, el: sig(line), box: sig(root), side, px: +px.toFixed(1) });
        }
      }
    },
    /**
     * A list's heading (a GroupHeading, or one line of words right above a list or a card of rows) starts on the list's
     * outer edge within 0.5px (the card's, or its rows' plates'), and ends 8 above it within 1. Right under a page's
     * toolbar or head, it starts 16 under it. A card's own title over the rows inside it is the card's.
     */
    groupedge(out) {
      const LIST = "ul,ol,[role=list],.list-card,.ac-list";
      const inFlow = (n) => seen(n) && !["absolute", "fixed"].includes(style(n).position);
      // A list, or a card of rows (its own children are rows, or it holds settings rows). A control is no list.
      const isList = (el) => {
        if (el.matches(LIST)) return true;
        if (el.matches(`${CONTROL},a,[role=radiogroup],[role=tablist]`) || !hasSurface(style(el))) return false;
        if (el.querySelector(":scope > .settings-rows")) return true;
        const kids = flow(el);
        return kids.length >= 2 && kids.every((k) => typeof k.className === "string" && ROW_ITEM.test(k.className));
      };
      const nextOf = (el) => {
        for (let n = el.nextElementSibling; n; n = n.nextElementSibling) if (inFlow(n)) return n;
        return null;
      };
      // The box before it, or before the group it opens (up to the page's column).
      const prevOf = (el) => {
        for (let at = el, up = 0; at && up < 4; at = at.parentElement, up++)
          for (let n = at.previousElementSibling; n; n = n.previousElementSibling) if (inFlow(n)) return n;
        return null;
      };
      for (const head of document.querySelectorAll(
        ".ac-grouphead,h2,h3,h4,[role=heading],[class*='head'],[class*='title']",
      )) {
        // Not a list's heading: a page's or a dialog's head, a disclosure (its own button), a menu's heading (on its
        // items' words by design), or words in a card or in rendered text.
        if (
          !seen(head) ||
          head.matches(".ac-pagehead,.ac-dialog__head,button,a") ||
          head.closest("svg,.md,[class*='card'],.ac-menu,.ac-popover,[role=menu],[role=listbox]")
        )
          continue;
        const list = nextOf(head);
        if (!list || !isList(list)) continue;
        const lines = [];
        const walker = document.createTreeWalker(head, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode())
          if (n.textContent.trim() && seen(n.parentElement)) lines.push(...textRects(n));
        const ink = lines.length && lineCount(lines) === 1 ? contentRect(head) : null;
        if (!ink) continue;
        const l = list.getBoundingClientRect();
        const row = hasSurface(style(list)) ? null : flow(list)[0];
        const edge = row ? row.getBoundingClientRect().left : l.left;
        // A card's own title over the rows inside it, which run to the card's sides where no words start (a table's
        // groups, an import's): the card's, whatever its class.
        let host = head.parentElement;
        while (host && host !== document.body && !hasSurface(style(host))) host = host.parentElement;
        if (host && host !== document.body && host.contains(list)) {
          const inner = host.getBoundingClientRect().left + parseFloat(style(host).borderLeftWidth);
          if (Math.abs(edge - inner) <= 1) continue;
          // A card's own head, its first line (a service's mark and name over its steps): the card's 12, not a list's.
          if (flow(host)[0]?.contains(head)) continue;
        }
        const h = head.getBoundingClientRect();
        const base = { rule: "groupedge", node: head, el: sig(head), box: sig(list) };
        if (Math.abs(ink.left - edge) > 0.5) out.push({ ...base, side: "Left", px: +(ink.left - edge).toFixed(1) });
        if (Math.abs(l.top - h.bottom - 8) > 1)
          out.push({ ...base, side: "Bottom", px: +(l.top - h.bottom).toFixed(1) });
        const prev = prevOf(head);
        if (prev?.matches(".ac-toolbar,.ac-pagehead")) {
          const gap = h.top - prev.getBoundingClientRect().bottom;
          if (Math.abs(gap - 16) > 1) out.push({ ...base, side: "Top", px: +gap.toFixed(1) });
        }
      }
    },
    /**
     * Menu rows are their kind's height, within 0.5px: a line 32, a name over its description 50, a list with faces 36
     * (40, 58 and 44 on touch), a wrapped name or description by its extra lines. In a select's list where some options
     * have a description, one without takes theirs. They stand 2 apart, the first
     * `--menu-pad` under the menu's top. Headings, separators, the reactions' row and a face that changes the photo on
     * top (`MenuFace`, no row) keep their own. A listbox laid out as a grid is cards to pick from, no menu.
     */
    menuitem(out) {
      const touch = matchMedia("(pointer: coarse)").matches;
      const MENU = ".ac-menu,[role=menu],[role=listbox]";
      const ITEM = "[role^=menuitem],[role=option],.ac-menu__item";
      const OWN = `.ac-menu__reactions,.ac-menu__heading,.ac-menu__separator,[role=separator],${FACE_ITEM}`;
      // Mirrors components.css: every option of one list is one height.
      const EVEN =
        ":is(.ac-menu--select, .ac-tz__list):has(.ac-menu__desc):not(:has(.ac-menu__leading > :is(.ac-avatar, .ac-rolemark))) :is(.ac-menu__item, .ac-tz__option)";
      const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      for (const menu of document.querySelectorAll(MENU)) {
        if (!seen(menu) || menu.parentElement?.closest(MENU)) continue;
        if (!menu.matches(".ac-menu") && style(menu).display === "grid") continue;
        const items = [...menu.querySelectorAll(ITEM)].filter(
          (el) => seen(el) && !el.closest(OWN) && !el.parentElement.closest(ITEM),
        );
        if (!items.length) continue;
        // The palette (⌘K) finds people and agents among the rest: its rows are option rows whatever a query found,
        // one height as it's typed.
        const faces =
          menu.matches(".ac-palette__list") ||
          items.some((el) => el.querySelector(":scope > .ac-menu__leading > .ac-avatar, :scope > .ac-avatar"));
        const own = [...menu.querySelectorAll(OWN)].filter((x) => style(x).display !== "none");
        // A name or a description that wraps (a long one, a narrow window) adds its lines: words wrap, never cut.
        const grown = (box) => {
          if (!box || !seen(box)) return 0;
          const lh = parseFloat(style(box).lineHeight);
          return lh > 0 ? Math.max(0, Math.round(box.getBoundingClientRect().height / lh) - 1) * lh : 0;
        };
        for (const [i, el] of items.entries()) {
          const desc = [...el.querySelectorAll(".ac-menu__desc")].some(seen);
          // A value at the end of a one-line row wraps beside the name (`.ac-menu__hint`): the taller sets the row.
          const extra = desc
            ? grown(el.querySelector(".ac-menu__label > :first-child:not(.ac-menu__desc)")) +
              grown(el.querySelector(".ac-menu__desc"))
            : Math.max(
                grown(el.querySelector(".ac-menu__label, .ac-filter__label")),
                grown(el.querySelector(":scope > .ac-menu__hint")),
              );
          // A glyph-led action among faces lays its description under its name, as a menu without faces does.
          const label = desc && el.querySelector(".ac-menu__label");
          const option = faces && !(label && style(label).flexDirection === "column");
          const described = touch ? 58 : 50;
          const natural = (option ? (touch ? 44 : 36) : desc ? described : touch ? 40 : 32) + extra;
          // A select's list where some options say more under their name: one with nothing under it takes their room
          // (the kit's min-height, so its own wrapped lines still count).
          const want = !option && !desc && el.matches(EVEN) ? Math.max(described, natural) : natural;
          const r = el.getBoundingClientRect();
          const base = { rule: "menuitem", node: el, el: sig(el), box: sig(menu) };
          if (Math.abs(r.height - want) > 0.5) out.push({ ...base, side: "height", px: +r.height.toFixed(1), want });
          const prev = items[i - 1];
          if (prev && !own.some((x) => follows(prev, x) && follows(x, el))) {
            const p = prev.getBoundingClientRect();
            // Side by side (a grid of them) is no column.
            if (r.top >= p.bottom - 1 && Math.abs(r.top - p.bottom - 2) > 0.5)
              out.push({ ...base, side: "gap", px: +(r.top - p.bottom).toFixed(1), want: 2 });
          }
        }
        // The first row on the menu's room, when nothing comes before it (a search field, a heading, a note).
        const first = items[0];
        const pad = parseFloat(style(menu).getPropertyValue("--menu-pad"));
        const before = [...menu.querySelectorAll("*")].some(
          (x) => seen(x) && !x.contains(first) && follows(x, first) && (visibleText(x) || x.matches(CONTROL)),
        );
        if (Number.isFinite(pad) && !before) {
          // Where it lies with the list at its start: one opened on its chosen row, far down, is scrolled past the first.
          let scrolled = 0;
          for (let p = first.parentElement; p && menu.contains(p); p = p.parentElement) scrolled += p.scrollTop;
          const top =
            scrolled +
            first.getBoundingClientRect().top -
            menu.getBoundingClientRect().top -
            parseFloat(style(menu).borderTopWidth);
          if (Math.abs(top - pad) > 0.5)
            out.push({
              rule: "menuitem",
              node: first,
              el: sig(first),
              box: sig(menu),
              side: "Top",
              px: +top.toFixed(1),
              want: pad,
            });
        }
      }
    },
    /** Optional logos, actions or switches must not move the other columns in an aligned settings section. */
    settingcols(out) {
      for (const section of document.querySelectorAll(".ac-section--aligned")) {
        const rtl = style(section).direction === "rtl";
        for (const [selector, edge] of [
          [".ac-setrow__text .ac-setrow__title", rtl ? "right" : "left"],
          [".ac-setrow__end > :not(.ac-switch, .ac-more, .ac-setrow__value)", rtl ? "left" : "right"],
          [".ac-setrow__end:has(> .ac-switch) > .ac-setrow__value", rtl ? "left" : "right"],
          [".ac-setrow__end > .ac-switch", rtl ? "left" : "right"],
        ]) {
          let first;
          for (const el of section.querySelectorAll(`:scope > .ac-setrow > ${selector}`)) {
            if (!seen(el)) continue;
            const x = el.getBoundingClientRect()[edge];
            first ??= x;
            const px = Math.abs(x - first);
            if (px > 0.5) out.push({ rule: "settingcols", node: el, el: sig(el), box: sig(section), px });
          }
        }
      }
    },
    /**
     * A list's row (a settings row, a kit list row, any `-row` or `__row` with a hairline or a plate that holds a
     * control) keeps as much room above what it holds as below, within 1px, and at least 8: its controls, faces, tiles
     * and pills by their boxes, its words by their lines (a line that rises to a face's top, `.ac-captop`, by its
     * capitals). A box taller than a row, or a card, is left to `inset`; a setting with no box (`.ac-setrow`) has no edge.
     */
    rowpad(out) {
      const NAMED = ".settings-row,.ac-list__row";
      const ROW = /(^|\s)[\w-]*[^\s-](-|__)row(\s|$|--)/;
      const HOLDS =
        "button,input,select,textarea,[role=button],[role=combobox],[role=switch],.ac-select__trigger,.ac-seg";
      for (const row of document.querySelectorAll(`${NAMED},[class*='-row'],[class*='__row']`)) {
        if (!seen(row) || row.closest("svg")) continue;
        const s = style(row);
        if (!row.matches(NAMED)) {
          const lined = SIDES.some((d) => parseFloat(s[`border${d}Width`]) > 0 && s[`border${d}Style`] !== "none");
          if (!ROW.test(row.className) || !(lined || hasSurface(s))) continue;
          if (![...row.querySelectorAll(HOLDS)].some(seen)) continue;
        }
        const b = row.getBoundingClientRect();
        const card =
          hasSurface(s) && parseFloat(s.borderTopLeftRadius) > 0 && parseFloat(s.borderBottomRightRadius) > 0;
        if (b.height > 160 || card) continue;
        let top = Infinity;
        let bottom = -Infinity;
        const add = (t, u) => {
          top = Math.min(top, t);
          bottom = Math.max(bottom, u);
        };
        const walk = (node) => {
          for (const n of node.childNodes) {
            if (n.nodeType === 3) {
              const rects = n.textContent.trim() && seen(layoutParent(n)) ? textRects(n) : [];
              if (!rects.length) continue;
              // Its lines' box: their words' box and half the leading, or the box they lay out in when it fits them
              // (a cell's padding is the row's room; a box stretched past its lines isn't).
              const lead = (r) => Math.max(0, (lineHeightOf(n.parentElement) - r.height) / 2);
              const first = rects[0];
              const last = rects[rects.length - 1];
              let lines = { top: first.top - lead(first), bottom: last.bottom + lead(last) };
              let host = n.parentElement;
              while (host !== row && ["inline", "contents"].includes(style(host).display)) host = host.parentElement;
              if (host !== row) {
                const hs = style(host);
                const r = host.getBoundingClientRect();
                const inner = {
                  top: r.top + parseFloat(hs.borderTopWidth) + parseFloat(hs.paddingTop),
                  bottom: r.bottom - parseFloat(hs.borderBottomWidth) - parseFloat(hs.paddingBottom),
                };
                if (Math.abs(inner.bottom - inner.top - (lines.bottom - lines.top)) <= 2) lines = inner;
              }
              const risen = n.parentElement.closest(".ac-captop");
              const caps = risen && row.contains(risen) ? capsAt(n) : null;
              add(caps ? caps.top : lines.top, lines.bottom);
              continue;
            }
            if (n.nodeType !== 1) continue;
            // A `display: contents` box has no box of its own: its children lay out in the row (a settings line's
            // name and status in its phone grid).
            if (style(n).display === "contents") {
              walk(n);
              continue;
            }
            if (!seen(n) || ["absolute", "fixed"].includes(style(n).position)) continue;
            // An ⓘ in a line of words counts by its glyph: its 24px target has no plate to see.
            if (n.matches(".ac-hint")) {
              walk(n);
              continue;
            }
            // A MediaRow's lead takes its slot, as tall as a face, however small the glyph in it.
            if (n.matches(".ac-mediarow__face")) {
              const r = n.getBoundingClientRect();
              add(r.top, r.bottom);
              continue;
            }
            // A plate or a control as tall as the row (its whole row a button) holds the row's content: look inside.
            // So does the line of a row that opens under it (`.ac-foldrow__head`): the row's room is above what the
            // line holds and below what it unfolds.
            const full = n.getBoundingClientRect().height >= b.height - 1 || n.matches(".ac-foldrow__head");
            if ((n.matches(`${HOLDS},${FACE},svg`) || hasSurface(style(n))) && !full) {
              const r = n.getBoundingClientRect();
              add(r.top, r.bottom);
              continue;
            }
            walk(n);
          }
        };
        walk(row);
        if (!Number.isFinite(top) || !Number.isFinite(bottom)) continue;
        const above = top - b.top - parseFloat(s.borderTopWidth);
        const below = b.bottom - parseFloat(s.borderBottomWidth) - bottom;
        if (Math.abs(above - below) > 1 || Math.min(above, below) < 7.5)
          out.push({
            rule: "rowpad",
            node: row,
            el: sig(row),
            box: placeOf(row),
            above: +above.toFixed(1),
            below: +below.toFixed(1),
          });
      }
    },
    /** A select shows what it holds: words, a face or a mark, never an empty box (a value its options don't have). */
    emptyselect(out) {
      for (const el of document.querySelectorAll(".ac-select__trigger,[role=combobox][aria-haspopup=listbox]")) {
        if (!seen(el) || el.matches("input,textarea")) continue;
        const value = el.querySelector(".ac-select__value") ?? el;
        const picture = [...value.querySelectorAll(`img,canvas,svg,${FACE}`)].some(
          (p) => seen(p) && !p.matches("[class*='chev']") && !p.closest("[class*='chev']"),
        );
        if (!visibleText(value) && !picture) out.push({ rule: "emptyselect", node: el, el: sig(el), box: placeOf(el) });
      }
    },
    /**
     * From 761px, a page's toolbar on one row puts its search first and every other control at its end, packed: each
     * the toolbar's gap from the next within 0.5px, the last on the toolbar's edge.
     */
    toolorder(out) {
      if (innerWidth < 761) return;
      for (const bar of document.querySelectorAll(".ac-toolbar:not([data-stack])")) {
        const search = bar.querySelector(":scope > .ac-toolbar__search");
        if (!seen(bar) || !search || !seen(search)) continue;
        const tools = toolsOf(bar).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
        const base = { rule: "toolorder", box: sig(bar) };
        if (tools[0] && !search.contains(tools[0])) {
          out.push({ ...base, node: tools[0], el: sig(tools[0]), side: "first" });
          continue;
        }
        const rest = tools.filter((t) => !search.contains(t));
        const gap = parseFloat(style(bar).columnGap) || 0;
        for (let i = 1; i < rest.length; i++) {
          const px = rest[i].getBoundingClientRect().left - rest[i - 1].getBoundingClientRect().right;
          if (Math.abs(px - gap) > 0.5)
            out.push({ ...base, node: rest[i], el: sig(rest[i]), side: "gap", px: +px.toFixed(1) });
        }
        const last = rest[rest.length - 1];
        if (last) {
          const s = style(bar);
          const edge = bar.getBoundingClientRect().right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight);
          const px = edge - last.getBoundingClientRect().right;
          if (Math.abs(px) > 0.5) out.push({ ...base, node: last, el: sig(last), side: "end", px: +px.toFixed(1) });
        }
      }
    },
    /**
     * A toolbar's controls by rows: a page's toolbar keeps one row from 761px, two at most once it stacks (under 761 or
     * with `data-stack`), and no control sits alone on a row beside an empty stretch, unless it fills the row (a search,
     * a stacked toolbar's control). From 761px a toolbar without a search wraps its chips, as a list of tags does.
     */
    toolrow(out) {
      for (const bar of document.querySelectorAll(".ac-toolbar")) {
        if (!seen(bar)) continue;
        const rows = [];
        for (const t of toolsOf(bar)) {
          const r = t.getBoundingClientRect();
          const row = rows.find((x) => Math.abs(x.top - r.top) <= 2);
          if (row) row.items.push(t);
          else rows.push({ top: r.top, items: [t] });
        }
        if (rows.length < 2) continue;
        rows.sort((a, b) => a.top - b.top);
        const base = { rule: "toolrow", box: sig(bar), rows: rows.length };
        const stacked = bar.hasAttribute("data-stack") || innerWidth < 761;
        const page = Boolean(bar.querySelector(":scope > .ac-toolbar__search"));
        const second = rows[stacked ? 2 : 1]?.items[0];
        if (second && (stacked || page)) out.push({ ...base, node: second, el: sig(second), side: "rows" });
        for (const { items } of rows) {
          const only = items.length === 1 ? items[0] : null;
          if (!only) continue;
          if (only.getBoundingClientRect().width >= 0.9 * bar.clientWidth || (!page && !stacked)) continue;
          out.push({ ...base, node: only, el: sig(only), side: "alone" });
        }
      }
    },
    /**
     * A picture taller than 1.25 lines leading two lines or more (an `.ac-faceline`, a face, a tile, a logo): the first
     * line's capitals start at its top within 1px. A pill on that line (or ending the row on it, `.ac-captail`) doesn't
     * rise: it never starts above the picture's top, and the name centres on it instead (measured in a MediaRow
     * `--beside`, whose face box holds the picture, as a `--button` row's does). A card's cover, as tall as the card
     * that clips it, starts at the card's edge: no line starts there.
     */
    captop(out) {
      for (const row of document.body.querySelectorAll("*")) {
        if (!seen(row) || row.closest("svg") || !isRow(style(row))) continue;
        const nodes = flowNodes(row);
        const wordsBeside = row.matches(".ac-mediarow--beside");
        // A MediaRow whose words stand beside its face (`--beside`) or a row that is one action (`--button`, whose name
        // and role wrap beside the face): its face box holds the picture.
        const faceBox = wordsBeside || row.matches(".ac-mediarow--button");
        const pic = faceBox && nodes[0]?.nodeType === 1 ? nodes[0].firstElementChild : nodes[0];
        // A check's or a radio's look, in a row that is itself the button, leads as that control does: no picture.
        if (pic?.nodeType !== 1 || pic.matches(`${CONTROL},a,.ac-check,.ac-radio`)) continue;
        const tile =
          !pic.matches(PILL_LABEL) &&
          hasSurface(style(pic)) &&
          !visibleText(pic) &&
          Math.abs(pic.getBoundingClientRect().width - pic.getBoundingClientRect().height) <= 1;
        if (!pic.matches(FACE) && !tile && (visibleText(pic) || !pic.querySelector(":scope > img, :scope > canvas")))
          continue;
        const text = nodes.slice(1).map(wordsOf).find(Boolean);
        if (!text) continue;
        const p = pic.getBoundingClientRect();
        if (style(row).overflow === "hidden" && p.height >= row.getBoundingClientRect().height - 2) continue;
        if (!row.matches(".ac-faceline") && p.height <= 1.25 * lineHeightOf(text.parentElement) + 0.5) continue;
        const beside = [];
        for (const node of nodes.slice(1)) {
          if (node.nodeType === 3) {
            beside.push(...textRects(node));
            continue;
          }
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode())
            if (n.textContent.trim() && seen(n.parentElement)) {
              // A line that a box of the row's own hides (a role that wrapped past the name's one line) isn't there.
              const clip = clipperOf(n.parentElement);
              const end = clip && row.contains(clip) ? clip.getBoundingClientRect().bottom : Infinity;
              beside.push(...textRects(n).filter((r) => (r.top + r.bottom) / 2 < end));
            }
        }
        // Beside it is right of it and level with it: a line under it at the row's width (a MediaRow's facts) is not.
        if (lineCount(beside.filter((t) => t.left >= p.right - 1 && t.top < p.bottom - 1)) < 2) continue;
        const line = textRects(text)[0];
        const tail = [...row.querySelectorAll(":scope > .ac-captail")];
        const pills = nodes
          .slice(1)
          .filter((n) => n.nodeType === 1)
          .flatMap((n) => [...(n.matches(PILL_LABEL) ? [n] : []), ...n.querySelectorAll(PILL_LABEL)])
          .filter(
            (x) => seen(x) && (tail.some((c) => c.contains(x)) || (line && sameLine(x.getBoundingClientRect(), line))),
          );
        const base = { rule: "captop", node: pic, el: sig(pic), box: sig(row) };
        if (pills.length) {
          for (const x of pills) {
            const px = x.getBoundingClientRect().top - p.top;
            if (px < -0.5) out.push({ ...base, node: x, el: sig(x), part: "pill", px: +px.toFixed(1) });
          }
          // ponytail: the name's centring on its pill is measured in `--beside` rows only; every pill row once their
          // offenders are counted.
          const pill = pills[0].getBoundingClientRect();
          const name = wordsBeside ? capsAt(text) : null;
          const off = name ? pill.top + pill.height / 2 - name.mid : 0;
          if (Math.abs(off) > 1) out.push({ ...base, part: "pillmid", px: +off.toFixed(1) });
          continue;
        }
        const caps = capsAt(text);
        if (caps && Math.abs(caps.top - p.top) > 1)
          out.push({ ...base, part: "caps", px: +(caps.top - p.top).toFixed(1) });
      }
    },
    /**
     * A list's times (each row's `time`, `__time` or `.nt-tm` at its end) end on one right edge, within 0.5px: a popover's
     * list of rows (`.thread-pop__list`) too, where a row with a × beside its time and one without share the list.
     */
    timeedge(out) {
      const LIST = "ul,ol,.list-card,[role=list],[role=feed],.thread-pop__list";
      const isTime = (el) => el.matches("time,.nt-tm") || /(^|\s)[\w-]+__time(\s|$)/.test(el.className);
      for (const list of document.querySelectorAll(LIST)) {
        if (!seen(list)) continue;
        const ends = [];
        for (const row of flow(list)) {
          const r = row.getBoundingClientRect();
          const times = [...row.querySelectorAll("*")].filter(
            (t) => typeof t.className === "string" && isTime(t) && seen(t) && t.closest(LIST) === list,
          );
          const end = times
            .map((t) => [t, t.getBoundingClientRect().right])
            .filter(([, right]) => right > r.left + 0.6 * r.width)
            .sort((a, b) => b[1] - a[1])[0];
          if (end) ends.push(end);
        }
        if (ends.length < 2) continue;
        const edge = Math.max(...ends.map(([, right]) => right));
        for (const [t, right] of ends)
          if (edge - right > 0.5)
            out.push({ rule: "timeedge", node: t, el: sig(t), box: sig(list), px: +(edge - right).toFixed(1) });
      }
    },
    /**
     * A control a row's own press covers: a link or a button that reaches the row's edges with a pseudo-element
     * (`.tm-hit`, a card's stretched link: `::after` absolute over the nearest positioned box) is the topmost thing at
     * the middle of another control in that box, so a pointer never gets to the control. The control goes above the
     * press: `position: relative` and `z-index: 1` (`.tm-lead`, `.opens-agent`). Only what the window shows: the browser
     * says what is on top at a point of the window alone (a list's rows further down share the first rows' rules).
     */
    covered(out) {
      const PRESS = "a[href],button,[role=button]";
      for (const press of document.querySelectorAll(PRESS)) {
        if (style(press).position !== "static" || !seen(press)) continue;
        const stretched = ["::before", "::after"].some((part) => {
          const s = getComputedStyle(press, part);
          return s.position === "absolute" && s.content !== "none" && s.content !== "normal";
        });
        if (!stretched) continue;
        let box = press.parentElement;
        while (box && box !== document.body && style(box).position === "static") box = box.parentElement;
        if (!box || box === document.body) continue;
        for (const control of box.querySelectorAll(`${PRESS},input,select,textarea`)) {
          if (control === press || press.contains(control) || control.contains(press) || !seen(control)) continue;
          // Out of reach on purpose until the row is hovered (a row's ⋯): then it shows, above the press.
          if (style(control).pointerEvents === "none") continue;
          const r = control.getBoundingClientRect();
          const x = r.left + r.width / 2;
          const y = r.top + r.height / 2;
          if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
          const hit = document.elementFromPoint(x, y);
          if (hit && press.contains(hit)) out.push({ rule: "covered", node: control, el: sig(control), box: sig(box) });
        }
      }
    },
    /**
     * A call tile's camera or sky (a canvas, a video) is the tile's size: a canvas drawn for another shape (a square on
     * a narrow stage) that sizes its box by its own pixels keeps that shape in a wider tile, its picture cropped. An
     * agent's screen keeps its own shape and covers the tile: smaller than it, it leaves dark bars. The stage's main
     * tile gives a shared screen its whole shape, whatever the name under it, and room to be seen over tall captions.
     */
    tilefill(out) {
      for (const box of document.querySelectorAll(".ac-call-tile__video, .ac-call-tile__backdrop")) {
        if (!seen(box)) continue;
        const b = box.getBoundingClientRect();
        for (const el of box.querySelectorAll(":scope > :is(canvas, video)")) {
          const r = el.getBoundingClientRect();
          if (Math.abs(r.width - b.width) > 1 || Math.abs(r.height - b.height) > 1)
            out.push({ rule: "tilefill", node: el, el: sig(el), box: sig(box), px: +(r.height - b.height).toFixed(1) });
        }
      }
      for (const box of document.querySelectorAll(".call-agent-screen")) {
        const el = box.querySelector(".dsk-screen");
        if (!el || !seen(el)) continue;
        const b = box.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const px = Math.min(r.width - b.width, r.height - b.height);
        if (px < -1) out.push({ rule: "tilefill", node: el, el: sig(el), box: sig(box), px: +px.toFixed(1) });
      }
      for (const slot of document.querySelectorAll(".call-tile-slot[data-main][data-sharing]")) {
        const box = slot.querySelector(".ac-call-tile__video");
        const shape = Number.parseFloat(slot.style.getPropertyValue("--screen-shape"));
        if (!box || !shape || !seen(slot)) continue;
        const r = box.getBoundingClientRect();
        const px = Math.min(r.height - r.width / shape, r.height - 48);
        if (px < -2) out.push({ rule: "tilefill", node: slot, el: sig(slot), box: sig(box), px: +px.toFixed(1) });
      }
    },
    /**
     * Rule 30: what scrolls inside a column whose thumb is clear (`scroll-column` in layout.css) has a clear one too. The
     * color doesn't inherit there, so a box in neither list of names (layout.css, the kit's components.css) shows its
     * thumb while the column hides its own.
     */
    scrollthumb(out) {
      const thumb = (el) => style(el).getPropertyValue("--scroll-thumb");
      const columns = [...document.querySelectorAll("body *")].filter(
        (el) => style(el).containerName.split(" ").includes("scroll-column") && thumb(el) === "transparent",
      );
      const scrolls = (s) =>
        s.scrollbarWidth !== "none" && [s.overflowX, s.overflowY].some((o) => o === "auto" || o === "scroll");
      const found = new Map();
      for (const column of columns)
        for (const el of column.querySelectorAll("*"))
          if (scrolls(style(el)) && thumb(el) !== "transparent") found.set(el, column);
      for (const [el, column] of found) out.push({ rule: "scrollthumb", node: el, el: sig(el), box: sig(column) });
    },
    /**
     * A call's tiles stand in rows centred in their box within 1 px, the last one too: fewer tiles than the row above
     * them stand under its middle, never under its start.
     */
    tilerow(out) {
      for (const box of document.querySelectorAll(".call-grid[data-fit], .call-mini__tiles")) {
        if (!seen(box)) continue;
        const b = box.getBoundingClientRect();
        const rows = new Map();
        for (const tile of box.children) {
          const r = tile.getBoundingClientRect();
          const row = rows.get(Math.round(r.top)) ?? { left: r.left, right: r.right, tile };
          rows.set(Math.round(r.top), {
            ...row,
            left: Math.min(row.left, r.left),
            right: Math.max(row.right, r.right),
          });
        }
        for (const { left, right, tile } of rows.values()) {
          const px = (left + right) / 2 - (b.left + box.clientLeft + box.clientWidth / 2);
          if (Math.abs(px) > 1)
            out.push({ rule: "tilerow", node: tile, el: sig(tile), box: sig(box), px: +px.toFixed(1) });
        }
      }
    },
    /**
     * A call's stage holds still. A small tile in its strip has a height of its own: WebKit, which this check can't run,
     * keeps the grid's height on one sized by `aspect-ratio`. The captions have about five lines' room from their first
     * one, unless the person dragged them (`--captions-h`), so what is over them never moves as they fill. On the film,
     * where nobody scrolls, no caption is cut by its box's top. A long name gives way to the mark of who is in control.
     */
    callstill(out) {
      for (const tile of document.querySelectorAll(".call-stage__strip > .call-tile-slot")) {
        if (seen(tile) && style(tile).aspectRatio !== "auto")
          out.push({ rule: "callstill", node: tile, el: sig(tile), box: sig(tile.parentElement) });
      }
      for (const chip of document.querySelectorAll(".ac-call-tile__foot > .ac-call-tile__chip[data-control]")) {
        const mark = chip.firstElementChild;
        if (!mark || !seen(mark)) continue;
        const px = mark.getBoundingClientRect().right - chip.getBoundingClientRect().right;
        if (px > 1) out.push({ rule: "callstill", node: chip, el: sig(chip), px: +px.toFixed(1) });
      }
      for (const box of document.querySelectorAll(".call-stage .call-captions")) {
        if (!seen(box)) continue;
        const b = box.getBoundingClientRect();
        const stage = box.closest(".call-stage").clientHeight;
        if (!style(box).getPropertyValue("--captions-h") && stage >= 480 && b.height < 110)
          out.push({ rule: "callstill", node: box, el: sig(box), px: +b.height.toFixed(1) });
        if (!box.closest(".rec-view")) continue;
        for (const line of box.children) {
          const r = line.getBoundingClientRect();
          // One with no room left stands in the next column, past the box's side.
          if (r.left < b.right - 1 && r.top < b.top - 1)
            out.push({ rule: "callstill", node: line, el: sig(line), box: sig(box), px: +(b.top - r.top).toFixed(1) });
        }
      }
    },
    /**
     * What opens in a side pane (the side panel, an aside, a split's column) takes the pane's width: a box in it that
     * holds the view's cards, sections or lists sets no px max-width, whether or not it binds at this width. The pane
     * sizes its view: a split's column grows with the window, so a page's reading width that fits it at 1280 leaves the
     * view short of the pane's edge at 1512. A conversation's own widths (its messages, its composer) are the chat's.
     */
    panefill(out) {
      const PANE = "aside,.page-split > *";
      const HOLDS = ":scope > :is(section,article,form,ul,ol,table,.ac-card)";
      for (const pane of document.querySelectorAll(PANE)) {
        if (!seen(pane)) continue;
        for (const box of pane.querySelectorAll("*")) {
          if (box.matches(PANE) || box.closest(".shell__main--chat") || box.parentElement.closest(PANE) !== pane)
            continue;
          const s = style(box);
          if (!s.maxWidth.endsWith("px") || !/^(block|flex|grid|flow-root|list-item)$/.test(s.display)) continue;
          if (!seen(box) || !box.querySelector(HOLDS)) continue;
          out.push({ rule: "panefill", node: box, el: sig(box), box: sig(pane), maxWidth: s.maxWidth });
        }
      }
    },
    /**
     * Words squeezed beside their actions: in a row (a flex row, or a grid of 2+ columns), words of 12 or more
     * characters outside any control take 3 or more lines beside a group of actions on their line, the actions hold
     * 20% or more of the row, and the same words would take fewer lines with the actions' width added. A lone × is no
     * action: it stays beside its title. The fix is the kit's `.ac-actline`, which puts the actions under the words.
     */
    squeeze(out) {
      // A docked request is itself one button. Its "View" still has to yield to the action's words, even if
      // only one word would wrap. The control check below deliberately skips words inside buttons.
      for (const row of document.querySelectorAll(".rq-stub")) {
        const what = row.querySelector(".rq-stub__what");
        const view = row.querySelector(".rq-stub__where");
        if (!what || !view || !seen(what)) continue;
        const lines = lineCount(textRects(what));
        if (lines > 1 && sameLine(what.getBoundingClientRect(), view.getBoundingClientRect()))
          out.push({ rule: "squeeze", node: what, el: sig(what), box: sig(row), lines, text: words(what) });
      }
      const ACT =
        "button,[role=button],a.ac-btn,a[class*='btn'],select,[role=switch],[role=combobox],[role=menuitem],[role=tab],input[type=checkbox],input[type=radio]";
      // A close, and the ⋯ the kit keeps beside it (`.ac-details__close`), stay beside the title by design.
      const isClose = (c) =>
        /^(fechar|close|dispensar|dismiss)\b/i.test(c.getAttribute("aria-label") ?? c.getAttribute("title") ?? "") ||
        /(^|[\s_-])close\b/.test(typeof c.className === "string" ? c.className : "") ||
        Boolean(c.closest(".ac-details__close,.ac-dialog__close"));
      /** Words `el` shows outside any control: its text nodes laid out wider than a pixel. */
      const loose = (el) => {
        const found = [];
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const box = n.parentElement;
          if (!n.textContent.trim() || !box || box.closest(ACT) || box.closest("svg,pre,code,textarea") || !seen(box))
            continue;
          const rects = textRects(n);
          if (rects.length) found.push({ node: n, rects });
        }
        return found;
      };
      const controlsOf = (el) =>
        (el.matches(ACT) ? [el] : [...el.querySelectorAll(ACT)]).filter(
          (c) => seen(c) && !c.parentElement.closest(ACT) && !isClose(c),
        );
      const isActions = (el) =>
        !el.matches("[class*='chip'],[class*='pill'],[class*='badge'],.ac-chip,.ac-token") &&
        (el.matches(ACT) || Boolean(el.querySelector(ACT))) &&
        loose(el).length === 0;
      for (const row of document.body.querySelectorAll("*")) {
        if (row.closest("svg,pre,code,table,[data-radix-popper-content-wrapper]") || !seen(row)) continue;
        const s = style(row);
        if (!isRow(s)) continue;
        const kids = flow(row);
        if (kids.length < 2) continue;
        const acts = kids.filter((k) => isActions(k) && controlsOf(k).length);
        if (!acts.length) continue;
        for (const t of kids) {
          if (acts.includes(t) || t.matches(ACT)) continue;
          const texts = loose(t);
          // The text node that wraps most, and its one-line length.
          let lines = 0;
          let length = 0;
          let node = null;
          for (const x of texts) {
            const n = new Set(x.rects.map((r) => Math.round(r.top))).size;
            const l = x.rects.reduce((sum, r) => sum + r.width, 0);
            if (n > lines || (n === lines && l > length)) [lines, length, node] = [n, l, x.node];
          }
          if (!node || node.textContent.trim().length < 12 || lines < 3) continue;
          const tr = t.getBoundingClientRect();
          // A wide block that tall is a layout's column (a page beside its sidebar), not words beside their actions.
          if (tr.height > 800 && tr.width > 320) continue;
          // Actions after the words, on their lines: a face or a check before the words is the row's lead.
          const beside = acts.filter((a) => {
            const ar = a.getBoundingClientRect();
            return Math.min(ar.bottom, tr.bottom) - Math.max(ar.top, tr.top) > 4 && ar.left >= tr.right - 2;
          });
          const ctrls = beside.flatMap(controlsOf);
          if (!ctrls.length) continue;
          const rs = ctrls.map((c) => c.getBoundingClientRect());
          const actsW = Math.max(...rs.map((r) => r.right)) - Math.min(...rs.map((r) => r.left));
          const share = actsW / row.getBoundingClientRect().width;
          const room = tr.width + actsW + (parseFloat(s.columnGap) || 0);
          const wouldBe = Math.max(1, Math.ceil((length * 1.08) / room));
          if (share >= 0.2 && wouldBe < lines)
            out.push({
              rule: "squeeze",
              node: t,
              el: sig(t),
              box: sig(row),
              lines,
              share: +share.toFixed(2),
              text: words(t),
            });
        }
      }
    },
    /**
     * On a phone, a lone main button fills what holds it (rule 23): the only button in a card, a request's foot, a
     * notice, a dialog's foot, an empty state or a MediaRow's end that went under the row, and a primary, at 90% or
     * more of that box's width inside its padding. One beside a ghost (Cancelar, Ver) is a pair, not lone, except in a
     * dialog's foot, whose buttons the kit stacks at the sheet's width: its main one fills it beside others too. Phone
     * widths only (`PHONE_ONLY` in check.ts).
     */
    loneprimary(out) {
      if (innerWidth >= 640) return;
      const HOLDS = ".ac-card,.rq__foot,.outage,.ac-dialog__foot,.ac-empty__actions,.ac-mediarow__end--wrap";
      for (const box of document.querySelectorAll(HOLDS)) {
        if (!seen(box)) continue;
        const buttons = [...box.querySelectorAll(".ac-btn")].filter(
          (b) => seen(b) && b.parentElement.closest(HOLDS) === box,
        );
        const only = box.matches(".ac-dialog .ac-dialog__foot")
          ? buttons.find((b) => b.matches(".ac-btn--primary"))
          : buttons.length === 1
            ? buttons[0]
            : undefined;
        if (!only?.matches(".ac-btn--primary")) continue;
        // An agent's request keeps its capsule in the agent's tone at its words' width on every screen, as the phone app
        // does (ADR 0277).
        if (only.matches(".ac-btn--tint")) continue;
        const s = style(box);
        const inside =
          box.getBoundingClientRect().width -
          parseFloat(s.paddingLeft) -
          parseFloat(s.paddingRight) -
          parseFloat(s.borderLeftWidth) -
          parseFloat(s.borderRightWidth);
        const width = only.getBoundingClientRect().width;
        if (width < 0.9 * inside - 0.5)
          out.push({
            rule: "loneprimary",
            node: only,
            el: sig(only),
            box: sig(box),
            share: +(width / inside).toFixed(2),
            text: words(only),
          });
      }
    },
    /**
     * On a phone a notice's action (the kit's `Notice`) goes under its words, never beside them where it squeezes them
     * into a column, and its lone plated button takes 90% or more of the notice's width inside its padding, the one a
     * group of actions holds too. A ghost keeps its own width. Phone widths only (`PHONE_ONLY` in check.ts).
     */
    noticeact(out) {
      if (innerWidth >= 640) return;
      for (const box of document.querySelectorAll(".ac-notice")) {
        if (!seen(box)) continue;
        const [text, ...acts] = flow(box);
        if (!text || !acts.length) continue;
        const under = text.getBoundingClientRect().bottom - 1;
        const beside = acts.find((a) => a.getBoundingClientRect().top < under);
        const lone = acts.length === 1 && acts[0].matches(".ac-acts") ? flow(acts[0]) : acts;
        const only = lone.length === 1 && lone[0].matches(".ac-btn:not(.ac-btn--ghost)") ? lone[0] : null;
        const s = style(box);
        const inside = box.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
        const share = only ? only.getBoundingClientRect().width / inside : 1;
        const narrow = share < 0.9;
        if (beside || narrow)
          out.push({
            rule: "noticeact",
            node: beside ?? only,
            el: sig(beside ?? only),
            box: sig(box),
            ...(beside ? { beside: true } : { share: +share.toFixed(2) }),
            text: words(beside ?? only),
          });
      }
    },
    /**
     * Buttons side by side stand 8 apart (rule 8): two plated ones, or two icon buttons' plates (each its whole box, a
     * glyph's too: `.ac-btn--glyph`), in a row of actions (`.ac-acts`) too. A ghost with words reads by its words
     * (`.ac-acts`), unless it is a toggle there (`aria-pressed`), whose plate stays while on. After a head's own actions
     * (`.ac-dialog__acts`, `.ac-details__actions`) its close is one more button, 8 from the last. The parts of one
     * control (a split button, a segmented control, a token's ×, an event pill's actions, a message's bar) are drawn
     * as one, and so are the strips of format toggles (the composer's and the wiki editor's) and the composer's own
     * tools, 4 apart.
     */
    btngap(out) {
      const kind = (el) => {
        if (!el.matches(".ac-btn")) return null;
        if (!el.matches(".ac-btn--ghost")) return "plate";
        return el.matches(".ac-btn--icon,.ac-btn--glyph,.ac-acts > [aria-pressed]") ? "icon" : null;
      };
      const plateOf = (el) => {
        const r = el.getBoundingClientRect();
        if (!el.matches(".ac-btn--glyph")) return r;
        const air = parseFloat(getComputedStyle(el, "::before").left) || 0;
        return { left: r.left + air, right: r.right - air, top: r.top + air, bottom: r.bottom - air };
      };
      // The canvas's tool strips and the spreadsheet's, the document's and the slides' toolbars (ADR 0196) are drawn
      // as one too, like the format bars.
      const ONE =
        ".ac-split,.ac-seg,.ac-token,.ac-eventpill,.ac-msg__actions,.ac-formatbar,.ac-composer__tools,.wiki-bar,.cnv-bar,.cnv-dock,.cnv-zoom,.sheet-tools,.sl-tools,[role=menu],[role=menubar],svg";
      for (const row of document.body.querySelectorAll("*")) {
        if (!seen(row) || row.closest(ONE) || !isRow(style(row))) continue;
        const kids = flow(row);
        for (let i = 1; i < kids.length; i++) {
          const [a, b] = [kids[i - 1], kids[i]];
          const k = kind(a);
          if (!k || k !== kind(b)) continue;
          const [ra, rb] = [plateOf(a), plateOf(b)];
          if (!sameLine(ra, rb)) continue;
          // In a reversed row (a request's main button first in its words, last on its right) the second comes first.
          const gap = Math.max(rb.left - ra.right, ra.left - rb.right);
          const want = 8;
          if (Math.abs(gap - want) > 0.5)
            out.push({
              rule: "btngap",
              node: b,
              el: `${sig(a)} + ${sig(b)}`,
              box: sig(row),
              px: +gap.toFixed(1),
              text: words(b),
            });
        }
      }
      // The head's last action and the first of its close group sit in two boxes: the pairs above never meet them.
      for (const acts of document.querySelectorAll(".ac-dialog__acts,.ac-details__actions")) {
        const close = acts.parentElement?.nextElementSibling;
        if (
          !seen(acts) ||
          !close?.matches(".ac-dialog__close,.ac-details__close") ||
          acts.closest(":has(> .ac-dialog__cover)")
        )
          continue;
        const [a, b] = [flow(acts).at(-1), flow(close)[0]];
        if (!a?.matches(".ac-btn") || !b?.matches(".ac-btn")) continue;
        const [ra, rb] = [plateOf(a), plateOf(b)];
        if (!sameLine(ra, rb)) continue;
        const gap = rb.left - ra.right;
        if (Math.abs(gap - 8) > 0.5)
          out.push({
            rule: "btngap",
            node: b,
            el: `${sig(a)} + ${sig(b)}`,
            box: sig(acts.parentElement.parentElement),
            px: +gap.toFixed(1),
            text: words(b),
          });
      }
    },
    /**
     * A footer's buttons (a dialog's, a viewer's) never split one over the other while they fit side by side there:
     * words before them (the footer's note) took the first row's room. They are one group, beside the words or on a
     * row of their own under them (rule 17).
     */
    btnsplit(out) {
      for (const row of document.body.querySelectorAll(".ac-dialog__foot,.ac-dialog__foot-acts,.ac-details__foot")) {
        if (!seen(row)) continue;
        const s = style(row);
        if (!isRow(s) || !s.flexWrap.startsWith("wrap")) continue;
        const buttons = flow(row).filter((k) => k.matches(".ac-btn"));
        if (buttons.length < 2) continue;
        const rects = buttons.map((b) => b.getBoundingClientRect());
        if (rects.every((r) => sameLine(rects[0], r))) continue;
        const outer = (b, r) =>
          r.width + (parseFloat(style(b).marginLeft) || 0) + (parseFloat(style(b).marginRight) || 0);
        const need =
          buttons.reduce((sum, b, i) => sum + outer(b, rects[i]), 0) +
          (parseFloat(s.columnGap) || 0) * (buttons.length - 1);
        const room = row.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
        if (need <= room + 0.5)
          out.push({
            rule: "btnsplit",
            node: row,
            el: sig(row),
            px: +(room - need).toFixed(1),
            text: words(buttons[0]),
          });
      }
    },
    /**
     * Controls side by side share one height (rule 7): in a toolbar or a page head, and in any row of the kit's
     * controls (a plated button, a select, a field, a date, a filter, a search field, a segmented control), two on one
     * line are as tall as each other.
     */
    toolheight(out) {
      const KIT =
        ".ac-btn:not(.ac-btn--ghost),.ac-select__trigger,.ac-input,.ac-date__trigger,.ac-filtertoggle,.ac-filter,.ac-searchfield,.ac-seg";
      const pairs = new Map();
      const check = (list, box) => {
        for (let i = 1; i < list.length; i++) {
          const [a, b] = [list[i - 1], list[i]];
          const [ra, rb] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
          if (!sameLine(ra, rb) || Math.abs(ra.height - rb.height) <= 0.5) continue;
          pairs.set(`${sig(a)} + ${sig(b)} ${sig(box)}`, {
            rule: "toolheight",
            node: b,
            el: `${sig(a)} + ${sig(b)}`,
            box: sig(box),
            px: +(rb.height - ra.height).toFixed(1),
          });
        }
      };
      // By line, then from the start: a line's controls come together, whatever their heights.
      const order = (els) =>
        els
          .map((el) => [el, el.getBoundingClientRect()])
          .sort(([, x], [, y]) => Math.round(x.top) - Math.round(y.top) || x.left - y.left)
          .map(([el]) => el);
      for (const bar of document.querySelectorAll(".ac-toolbar,.ac-pagehead__bar,.ac-pagehead__actions")) {
        if (!seen(bar)) continue;
        const all = [...bar.querySelectorAll(KIT)].filter((el) => seen(el));
        check(
          order(
            all.filter((el) => !all.some((o) => o !== el && o.contains(el))).filter((el) => !el.closest(".ac-menu")),
          ),
          bar,
        );
      }
      for (const row of document.body.querySelectorAll("*")) {
        if (!seen(row) || row.closest(".ac-toolbar,.ac-pagehead__bar,.ac-pagehead__actions,svg")) continue;
        const s = style(row);
        if (!s.display.includes("flex") || s.flexDirection.startsWith("column")) continue;
        const controls = flow(row).filter((k) => k.matches(KIT));
        if (controls.length > 1) check(controls, row);
      }
      out.push(...pairs.values());
    },
    /**
     * A fact keeps its value on one line (rule 17): a value that wraps is a finding, unless its fact is alone on its
     * line and as wide as the strip, which only a value longer than the strip is. A line of facts (`.ac-factline`,
     * a task card's) is held the same: it wraps between facts, never inside one.
     */
    factwrap(out) {
      for (const value of document.querySelectorAll(".ac-facts__value, .ac-factline__fact")) {
        if (!seen(value)) continue;
        const rects = [];
        const walker = document.createTreeWalker(value, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent.trim()) rects.push(...textRects(n));
        if (lineCount(rects) < 2) continue;
        const item = value.closest(".ac-facts__item, .ac-factline__fact") ?? value;
        const strip = value.closest(".ac-facts, .ac-factline") ?? item;
        const r = item.getBoundingClientRect();
        const alone = [...strip.querySelectorAll(".ac-facts__item, .ac-factline__fact")].every(
          (o) => o === item || !seen(o) || !sameLine(o.getBoundingClientRect(), r),
        );
        if (alone && r.width >= strip.clientWidth - 1) continue;
        out.push({ rule: "factwrap", node: value, el: sig(value), box: sig(strip), text: words(value) });
      }
    },
    /**
     * Desfazer goes at the end of its sentence (rule 18): an undo (`[data-undo]`, or a control reading Desfazer, Refazer,
     * Undo or Redo in a receipt) flows inline in its sentence's block, never a flex or grid item beside the sentence.
     */
    undoinline(out) {
      // One undo of its sentence: a group's own Desfazer tudo stays in its head.
      const UNDO = /^(desfazer|refazer|undo|redo)\b(?!\s+(tudo|all)\b)/i;
      const found = new Set([
        ...document.querySelectorAll("[data-undo]"),
        ...[...document.querySelectorAll("[class*='ag-rc'] :is(button,a,[role=button])")].filter((el) =>
          UNDO.test(words(el)),
        ),
      ]);
      for (const el of found) {
        if (!seen(el)) continue;
        const parent = layoutParent(el);
        if (parent && /flex|grid/.test(style(parent).display))
          out.push({ rule: "undoinline", node: el, el: sig(el), box: sig(parent), text: words(el) });
      }
    },
    /**
     * An ⓘ follows its label's last word (`.ac-hintline`), never a line of its own under the label: a label a page's
     * sheet makes a block or a flex box takes the line's whole width and leaves the ⓘ alone under it.
     */
    hintalone(out) {
      for (const hint of document.querySelectorAll(".ac-hintline > .ac-hint")) {
        const line = hint.parentElement;
        const label = line.firstElementChild;
        if (label === hint || !seen(hint) || !seen(label)) continue;
        const h = hint.getBoundingClientRect();
        if ((h.top + h.bottom) / 2 > label.getBoundingClientRect().bottom)
          out.push({ rule: "hintalone", node: hint, el: sig(label), box: sig(line), text: words(label) });
      }
    },
    /**
     * The working line's own controls (the globe, Ver, the stop) end it at its end from the first frame: one beside
     * words that grow nothing would jump to the end once the time comes in before it.
     */
    barend(out) {
      for (const bar of document.querySelectorAll('.ac-typing[data-active="true"]')) {
        const last = bar.lastElementChild;
        if (!seen(bar) || !last?.matches(".stop-run-wrap, .ac-typing__browser, .ac-typing__see") || !seen(last))
          continue;
        const s = style(bar);
        const end = bar.getBoundingClientRect().right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight);
        const free = end - last.getBoundingClientRect().right - parseFloat(style(last).marginRight);
        if (free > 1) out.push({ rule: "barend", node: last, el: sig(last), box: sig(bar), px: +free.toFixed(1) });
      }
    },
    /**
     * A count or a dot placed on an icon (a sidebar tile's, an icon button's) stands on the icon: one end of it centred
     * within 4px of a corner of the icon's box. Out at the corner of a tile with no plate at rest, it floated off the
     * icon it counts. One on a control with a plate (a round button, a chosen tile) stands on that plate and is left
     * alone, as are a face's (no icon under it).
     */
    iconmark(out) {
      const NEAR = 4;
      for (const mark of document.querySelectorAll(".ac-count, .ac-countchip, .sidebar__tile-dot")) {
        if (!seen(mark) || style(mark).position !== "absolute") continue;
        const host = mark.offsetParent;
        if (!host || host === document.body) continue;
        const icon = [...host.querySelectorAll("svg.ac-icon")].find(
          (s) => !mark.contains(s) && !s.closest(".ac-avatar") && seen(s),
        );
        if (!icon) continue;
        let plated = false;
        for (let p = icon.parentElement; p && !plated; p = p === host ? null : p.parentElement)
          plated = hasSurface(style(p));
        if (plated) continue;
        const m = mark.getBoundingClientRect();
        const i = icon.getBoundingClientRect();
        const r = m.height / 2;
        const ends = [m.left + r, m.right - r].map((x) => [x, m.top + r]);
        const corners = [i.left, i.right].flatMap((x) => [i.top, i.bottom].map((y) => [x, y]));
        const off = Math.min(...ends.flatMap(([x, y]) => corners.map(([cx, cy]) => Math.hypot(x - cx, y - cy))));
        if (off > NEAR) out.push({ rule: "iconmark", node: mark, el: sig(mark), box: sig(host), px: +off.toFixed(1) });
      }
    },
    /**
     * A voice channel's tree (`.voice-roster` in calls.css) hangs from its row's speaker icon: the trunk's middle on the
     * icon's middle and its top 3 below the icon, each within half a pixel. The trunk's top is a number in the CSS, not
     * the row's height, so it has to follow the row on a phone or touch screen (36 tall) as on a desktop (32). Measured
     * while a closed drawer hides it too: hidden, it is still laid out.
     */
    treetrunk(out) {
      const GAP = 3;
      for (const list of document.querySelectorAll(".voice-roster")) {
        const row = list.querySelector(":scope > .voice-roster__row");
        const prev = list.previousElementSibling;
        const item = prev?.matches(".sidebar__item") ? prev : prev?.querySelector(":scope > .sidebar__item");
        const icon = item?.querySelector(":scope > svg.ac-icon");
        if (!row || !icon || style(list).display === "none" || style(icon).display === "none") continue;
        const trunk = getComputedStyle(row, "::before");
        const r = row.getBoundingClientRect();
        const i = icon.getBoundingClientRect();
        const x = r.left + row.clientLeft + parseFloat(trunk.left) + parseFloat(trunk.width) / 2;
        const dx = x - (i.left + i.width / 2);
        const dy = r.top + row.clientTop + parseFloat(trunk.top) - i.bottom - GAP;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)
          out.push({
            rule: "treetrunk",
            node: list,
            el: sig(list),
            box: sig(item),
            dx: +dx.toFixed(2),
            dy: +dy.toFixed(2),
          });
      }
    },
    /**
     * A count that calls on someone (an unread or waiting count: the sidebar's, the bell's) shows against what is
     * behind it, its fill at least 3:1 (rule 19). A neutral count (`--quiet`) is a fact, not a call.
     */
    countfill(out) {
      const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const rgba = (color) => {
        paint.clearRect(0, 0, 1, 1);
        paint.fillStyle = "#000";
        paint.fillStyle = color;
        paint.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
        return { r, g, b, a: a / 255 };
      };
      const over = (top, under) => ({
        r: top.r * top.a + under.r * (1 - top.a),
        g: top.g * top.a + under.g * (1 - top.a),
        b: top.b * top.a + under.b * (1 - top.a),
        a: 1,
      });
      const luminance = ({ r, g, b }) =>
        [r, g, b]
          .map((v) => v / 255)
          .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
          .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      /** What shows behind `el`: its ancestors' fills laid over each other, down to the page's white. */
      const behind = (el) => {
        const layers = [];
        for (let p = el.parentElement; p; p = p.parentElement) {
          const c = rgba(style(p).backgroundColor);
          if (c.a > 0) layers.push(c);
          if (c.a >= 1) break;
        }
        return layers.reduceRight((under, top) => over(top, under), { r: 255, g: 255, b: 255, a: 1 });
      };
      for (const count of document.querySelectorAll(".sidebar__unread:not(.sidebar__unread--quiet)")) {
        if (!seen(count) || !visibleText(count)) continue;
        const back = behind(count);
        const fill = over(rgba(style(count).backgroundColor), back);
        const [hi, lo] = [luminance(fill), luminance(back)].sort((x, y) => y - x);
        const ratio = (hi + 0.05) / (lo + 0.05);
        if (ratio < 3)
          out.push({ rule: "countfill", node: count, el: sig(count), box: placeOf(count), ratio: +ratio.toFixed(2) });
      }
    },
    /**
     * A day's column of the calendar: one that starts while another is on lies over it, stepped in (`layoutDay`), and
     * never over the first line of its name.
     */
    calstack(out) {
      for (const col of document.body.querySelectorAll(".cal-week__col")) {
        const items = [...col.querySelectorAll(":scope > :is(.cal-week__ev, .cal-week__more)")].filter(seen);
        for (const a of items) {
          const name = a.querySelector(".cal-ev__name") ?? a;
          const lines = document.createRange();
          lines.selectNodeContents(name);
          const line = lines.getClientRects()[0];
          if (!line) continue;
          for (const b of items) {
            const [over, under] = [b, a].map((el) => Number(el.classList.contains("is-over")));
            const after = Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
            if (a === b || over < under || (over === under && !after)) continue;
            const r = b.getBoundingClientRect();
            // A cut name lays out past its own block, where nobody sees it.
            const across = Math.min(line.right, r.right, a.getBoundingClientRect().right) - Math.max(line.left, r.left);
            const down = Math.min(line.bottom, r.bottom) - Math.max(line.top, r.top);
            if (across > 1 && down > 1)
              out.push({ rule: "calstack", node: b, el: sig(b), box: sig(a), px: +Math.min(across, down).toFixed(1) });
          }
        }
      }
    },
    /**
     * A strip that scrolls sideways on a page (the task board, a row of chips or tabs) runs out over the page's side
     * room (`--page-x`) to the work area's edge, its own padding putting its first item on the page's line: what
     * scrolls slides under the work area's edge. One that stops in that room, on the page's padding line or a ring's
     * width past it, cuts its items in mid-air. Only on a side where the box that frames it (the nearest that clips or
     * shows a surface: the work area, a split's column, a card) meets the work area's edge: in a card or a field it
     * stops at that box's edge, which shows.
     */
    bleed(out) {
      let room = null;
      for (const strip of document.querySelectorAll(".shell__main *")) {
        const s = style(strip);
        if (!/^(auto|scroll)$/.test(s.overflowX) || strip.scrollWidth <= strip.clientWidth + 1) continue;
        if (strip.matches("textarea,input,select") || !seen(strip) || hasSurface(s)) continue;
        const main = strip.parentElement.closest(".shell__main");
        let frame = strip.parentElement;
        while (frame !== main && !hasSurface(style(frame)) && style(frame).overflowX === "visible")
          frame = frame.parentElement;
        const edges = (el) => {
          const left = el.getBoundingClientRect().left + el.clientLeft;
          return { left, right: left + el.clientWidth };
        };
        const area = edges(main);
        const box = edges(frame);
        const r = strip.getBoundingClientRect();
        const short = { left: r.left - box.left, right: box.right - r.right };
        room ??= lengthOf("--page-x");
        const sides = ["left", "right"].filter(
          (side) => Math.abs(box[side] - area[side]) <= 0.5 && short[side] > 0.5 && short[side] <= room + 0.5,
        );
        if (!sides.length) continue;
        let page = strip;
        while (page.parentElement !== main) page = page.parentElement;
        const px = Math.max(...sides.map((side) => short[side]));
        out.push({
          rule: "bleed",
          node: strip,
          el: sig(strip),
          box: sig(page),
          side: sides.join(" "),
          px: +px.toFixed(1),
        });
      }
    },
    /**
     * A wrapping row keeps one start edge: when one of its lines starts at the row's start with room to spare, no other
     * line is pushed away from it, by an auto margin (a time left, a status floating at the end under buttons) or by
     * the row ending its lines at the end (buttons under "Mudar quando perguntar"). A line set in by a fixed margin (an
     * outcome on its item's words) and rows that end or centre every line are left alone, and so is a control under
     * words alone: a row's own control at its end (a settings row's switch, a member's role).
     */
    /**
     * A form's column filled: what stands in a dialog's body, its tools row (anything but a search and its filters), a
     * form or a section and holds a field or a select is as wide as that column, so the width of a value never sets it
     * and a choice never moves it (a picker in a row meant for a search took its content's width).
     */
    formfill(out) {
      const STACK = ".ac-dialog__body,.ac-dialog__tools,.ac-form,.ac-section,.ac-details__body,.ac-disclosure__body";
      const FILTER = ".ac-searchfield,.ac-btn,.ac-seg,.ac-filter,.ac-dialog__tools > .ac-select";
      for (const stack of document.querySelectorAll(STACK)) {
        if (!seen(stack)) continue;
        const ss = style(stack);
        const inner = stack.clientWidth - parseFloat(ss.paddingLeft) - parseFloat(ss.paddingRight);
        if (inner <= 0) continue;
        for (const child of flow(stack)) {
          if (child.matches(FILTER)) continue;
          if (!child.matches(".ac-field,.ac-select") && !child.querySelector(".ac-field,.ac-select")) continue;
          // A row of its own (a field beside a button) is that row's business; a column's child fills it.
          const short = inner - child.getBoundingClientRect().width;
          if (short > 1)
            out.push({ rule: "formfill", node: child, el: sig(child), box: sig(stack), px: +short.toFixed(1) });
        }
      }
    },
    /**
     * No empty band in a column: a box in a flex column is as tall as what it holds. A flex basis in a column is a
     * height, so a row's `flex: 1 1 200px` (`.list-col`) reused under an app's mark made a 200px box under a two-line
     * title, a band of empty card before what came next; a row that turns into a column on a phone does the same to
     * each of its items. A box that fills its column's free room (as tall with no basis), one with a surface of its own
     * (a banner, a well) and one that scrolls are its layout's choice.
     */
    band(out) {
      const BAND_MIN = 16;
      for (const el of document.body.querySelectorAll("*")) {
        const parent = layoutParent(el);
        if (!parent || !seen(el)) continue;
        const ps = style(parent);
        if (!ps.display.includes("flex") || ps.flexDirection !== "column") continue;
        const s = style(el);
        if (!/px$/.test(s.flexBasis) || !(parseFloat(s.flexBasis) > BAND_MIN)) continue;
        if (hasSurface(s) || /auto|scroll/.test(s.overflowY) || ["absolute", "fixed"].includes(s.position)) continue;
        if (el.matches("img,canvas,video,svg,iframe,picture,input,textarea,select,button")) continue;
        // Its height with the basis left to its content: what the basis added is the band.
        const tall = el.getBoundingClientRect().height;
        const kept = [el.style.getPropertyValue("flex-basis"), el.style.getPropertyPriority("flex-basis")];
        el.style.setProperty("flex-basis", "auto", "important");
        const natural = el.getBoundingClientRect().height;
        if (kept[0]) el.style.setProperty("flex-basis", kept[0], kept[1]);
        else el.style.removeProperty("flex-basis");
        const px = tall - natural;
        if (px >= BAND_MIN)
          out.push({ rule: "band", node: el, el: sig(el), box: sig(parent), px: +px.toFixed(1), text: words(el) });
      }
    },
    /**
     * One height for the rows of one option list (`OptionList`, `OptionLinks`): a row of one line of title, with no
     * description, side words, tree guide or foot, is as tall as every other such row of its list, the chosen one in
     * its attached card (`.ac-optcard`) too. A list-wide height that misses a row, or that beats a layout's own, shows
     * as one row a step off the rest. Tiles, cards and flat links size to what they hold.
     */
    optheight(out) {
      for (const list of document.querySelectorAll(".ac-optlist")) {
        if (!seen(list) || list.matches(".ac-optlist--tiles,.ac-optlist--cards,.ac-optlinks--flat")) continue;
        const rows = [...list.querySelectorAll(":scope > .ac-optrow, :scope > .ac-optcard > .ac-optrow")].filter(
          (row) => {
            if (!seen(row)) return false;
            if (row.querySelector(".ac-optrow__desc,.ac-optrow__side,.ac-optrow__guide,.ac-optrow__foot")) return false;
            const title = row.querySelector(".ac-optrow__title");
            return Boolean(title && seen(title) && lineCount(textRects(title)) === 1);
          },
        );
        if (rows.length < 2) continue;
        const heights = rows.map((row) => row.getBoundingClientRect().height);
        // The height most of them have (the shorter on a tie): the rows off it are the findings.
        const count = new Map();
        for (const h of heights) count.set(Math.round(h), (count.get(Math.round(h)) ?? 0) + 1);
        const [want] = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
        for (const [i, row] of rows.entries())
          if (Math.abs(heights[i] - want) > 1)
            out.push({
              rule: "optheight",
              node: row,
              el: sig(row),
              box: sig(list),
              px: +heights[i].toFixed(1),
              want,
              text: words(row),
            });
      }
    },
    /**
     * A picture whose box waits for the picture: an `<img>` with no width and height, no aspect-ratio and no size from
     * its CSS is 0 tall until it loads, then pushes everything under it down. Seen on a screen where pictures don't
     * load: such a box has no height.
     */
    imgsize(out) {
      for (const img of document.querySelectorAll("img")) {
        if (img.closest(".sr-only,.ac-sr-only,.visually-hidden,.ac-visually-hidden,[hidden],[inert]")) continue;
        const s = style(img);
        if (s.display === "none" || s.visibility === "hidden") continue;
        if (img.hasAttribute("width") && img.hasAttribute("height")) continue;
        if (s.aspectRatio && s.aspectRatio !== "auto" && !s.aspectRatio.startsWith("auto ")) continue;
        const r = img.getBoundingClientRect();
        if (r.width >= 2 && r.height >= 2) continue;
        const parent = img.parentElement;
        const p = parent?.getBoundingClientRect();
        if (!p || p.width < 2) continue;
        out.push({ rule: "imgsize", node: img, el: sig(img), box: parent ? sig(parent) : undefined });
      }
    },
    /**
     * Words 4.5:1 on what is behind them (3:1 from 24px, or 18.66px bold), as they are drawn: every tint and every
     * opacity counted, a field's value as well. The tokens' own pairs are `theme-contrast.test.ts`'s;
     * this reads the pairs a screen makes. A gradient counts by its kindest stop, and a picture, a canvas or a blur
     * behind the words has no one colour to measure: left out. So is what is off, waits for its next content
     * (`aria-busy`, and a `Refreshing` list while its dimming outlasts it), is a message's words on their way to the
     * server (what `.ac-msg--pending` fades, components.css) or steps back while another is picked (`data-dim`), which
     * may fade. Once per theme, on the desktop: a width changes no colour.
     */
    contrast(out) {
      if (innerWidth < 640) return;
      const read = new Map();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode())
        if (!read.has(n.parentElement) && /[\p{L}\p{N}]/u.test(n.textContent))
          read.set(n.parentElement, textRange(n).getBoundingClientRect());
      for (const field of document.querySelectorAll("input,textarea"))
        if (/[\p{L}\p{N}]/u.test(field.value) && !/^(checkbox|radio|range|color|file|hidden|image)$/.test(field.type))
          read.set(field, field.getBoundingClientRect());
      // On its way in or out: read when it is still.
      const moving = new Set(document.getAnimations().map((a) => a.effect?.target));
      for (const [el, at] of read) {
        if (
          !seen(el) ||
          el.closest(
            "script,style,svg,[aria-hidden=true],[aria-busy=true],.ac-refreshing[data-busy],:disabled,[aria-disabled=true],[data-disabled],[data-dim]:not([data-dim=false]),.ac-msg--pending > .ac-msg__body > :not(.ac-msg__head, .ac-msg__own-foot, .ac-msg__foot, .ac-visually-hidden)",
          )
        )
          continue;
        const s = style(el);
        const size = parseFloat(s.fontSize);
        const ink = rgba(s.color);
        let shown = ink[3];
        let still = true;
        for (let p = el; p !== document.documentElement; p = p.parentElement) {
          shown *= Number(style(p).opacity);
          still &&= !moving.has(p);
        }
        // Out of sight until the pointer is on its row: read when it shows.
        if (!still || shown < 0.05) continue;
        const pairs = inkOnGround(el, ink, at);
        if (!pairs) continue;
        const ratio = Math.max(...pairs.map(([word, ground]) => ratioOf(word, ground)));
        const want = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
        if (ratio < want - 0.05)
          out.push({
            rule: "contrast",
            node: el,
            el: sig(el),
            box: el.parentElement ? sig(el.parentElement) : undefined,
            ratio: +ratio.toFixed(2),
            text: words(el) || el.value?.slice(0, 40),
          });
      }
    },
    /**
     * A time or a count on one line: "10:42 PM", "12 agents" never break, a narrow column wrapping "PM" under the
     * figures. Short words only (a sentence that holds a time is no time).
     */
    nowrapmeta(out) {
      const META = /(^|\s)([\w-]+__(time|when|count|clock)|ac-num|ac-count|ac-countchip)(\s|$)/;
      for (const el of document.querySelectorAll("time,[class]")) {
        if (el.tagName !== "TIME" && !(typeof el.className === "string" && META.test(el.className))) continue;
        if (!seen(el) || el.children.length > 2) continue;
        const text = words(el);
        if (!text || text.length > 24) continue;
        // Its words' lines only: a mark beside them (a wait's clock) is a box of its own height, not a line.
        const tops = new Set();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let t = walker.nextNode(); t; t = walker.nextNode())
          for (const r of textRange(t).getClientRects()) if (r.width > 0.5) tops.add(Math.round(r.top / 4));
        if (tops.size > 1) out.push({ rule: "nowrapmeta", node: el, el: sig(el), text });
      }
    },
    /**
     * A title and its count (`.ac-titlecount`: "Tarefas abertas 3"): one line at any width, the count whole beside the
     * title. The title gives way first (an ellipsis); a count under its title, or cut, reads as a stray number.
     */
    titlecount(out) {
      for (const el of document.querySelectorAll(".ac-titlecount")) {
        if (!seen(el)) continue;
        const kids = [...el.children].filter(seen);
        const count = kids.at(-1);
        if (kids.length < 2 || !count) continue;
        const box = el.getBoundingClientRect();
        const c = count.getBoundingClientRect();
        const top = Math.min(...[...kids[0].getClientRects()].map((r) => r.top));
        const cut = c.right > box.right + 0.5 || count.scrollWidth > count.clientWidth + 0.5;
        if (Math.abs(c.top - top) > 2 || cut) out.push({ rule: "titlecount", node: el, el: sig(el), text: words(el) });
      }
    },
    /**
     * Words a background is clipped to (`background-clip: text`, a light running across them) are that box's own:
     * WebKit (Safari, the Mac app's window) leaves out of the clip the words of a box inside it that it draws apart (an
     * inline-block, or a box while it animates), and words with no colour of their own then show as a gap. The check
     * runs with animations off, so it counts every box of its own in between (not inline, positioned, transformed,
     * clipping or faded): stricter than WebKit, never looser. A name in a colour of its own is no such word.
     */
    textclip(out) {
      for (const el of document.querySelectorAll("[class],[style]")) {
        const s = style(el);
        if (s.backgroundClip !== "text" && s.webkitBackgroundClip !== "text") continue;
        if (!seen(el)) continue;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let t = walker.nextNode(); t; t = walker.nextNode()) {
          const host = t.parentElement;
          if (!host || host === el || !t.textContent.trim() || painted(style(host).color)) continue;
          let apart = null;
          for (let p = host; p && p !== el && !apart; p = p.parentElement) {
            const ps = style(p);
            if (
              (ps.display !== "inline" && ps.display !== "contents") ||
              ps.position !== "static" ||
              ps.transform !== "none" ||
              ps.overflowX !== "visible" ||
              +ps.opacity < 1
            )
              apart = p;
          }
          if (apart) {
            out.push({ rule: "textclip", node: el, el: sig(el), box: sig(apart), text: words(el) });
            break;
          }
        }
      }
    },
    /**
     * A row's hover plate (an absolute `::before` under it, as `.ac-optlinks--flat` and the sidebar draw theirs) stays
     * inside the row's own box, and 8 or more from a hairline above or below it: a plate past its row reads as the row
     * next to it, one on a divider as stuck to it.
     */
    platein(out) {
      const ROW = /(^|\s)[\w-]*(row|item|opt|link|entry)[\w-]*(\s|$)/;
      const line = (s, side) => parseFloat(s[`border${side}Width`]) >= 1 && s[`border${side}Style`] !== "none";
      for (const el of document.querySelectorAll("[class]")) {
        if (typeof el.className !== "string" || !ROW.test(el.className) || !seen(el)) continue;
        const b = getComputedStyle(el, "::before");
        if (b.content === "none" || b.position !== "absolute" || !(parseFloat(b.zIndex) < 0 || b.zIndex === "auto"))
          continue;
        if (parseFloat(b.borderTopLeftRadius) <= 0) continue;
        const box = el.getBoundingClientRect();
        const inset = (side) => parseFloat(b[side]) || 0;
        const plate = {
          left: box.left + inset("left"),
          right: box.right - inset("right"),
          top: box.top + inset("top"),
          bottom: box.bottom - inset("bottom"),
        };
        const out_ = Math.max(
          box.left - plate.left,
          plate.right - box.right,
          box.top - plate.top,
          plate.bottom - box.bottom,
        );
        const base = {
          rule: "platein",
          node: el,
          el: sig(el),
          box: el.parentElement ? sig(el.parentElement) : undefined,
        };
        if (out_ > 0.5) {
          out.push({ ...base, side: "out", px: +out_.toFixed(1) });
          continue;
        }
        const s = style(el);
        const prev = el.previousElementSibling;
        const next = el.nextElementSibling;
        const gaps = [];
        if (line(s, "Top")) gaps.push(plate.top - box.top);
        if (line(s, "Bottom")) gaps.push(box.bottom - plate.bottom);
        if (prev && seen(prev) && line(style(prev), "Bottom"))
          gaps.push(plate.top - prev.getBoundingClientRect().bottom);
        if (next && seen(next) && line(style(next), "Top")) gaps.push(next.getBoundingClientRect().top - plate.bottom);
        const near = Math.min(...gaps);
        if (gaps.length && near < EDGE_MIN - 0.5) out.push({ ...base, side: "line", px: +near.toFixed(1) });
      }
    },
    /**
     * A ghost at an end of a row of actions (`.ac-acts`) reaches out by its plate, so its icon or words sit on the
     * row's padding line: its plate, shown on hover, still stands `EDGE_MIN` from the sides of the row or card around
     * it. A padding thinner than the plate and those 8 puts the plate on the edge. Where something hovers (a pointer's
     * widths): a phone's touch shows no plate. Not a glyph (a close's ×, the ⋯ that ends
     * an `EventPill`): its box reaches out by its air too, on purpose, its ink on the padding line (`closebtn`, `pad`).
     */
    ghostedge(out) {
      // The nearest box whose sides show: a ground, a shadow's hairline or a side border (a named row's own edges are
      // its top and bottom, `rowOf`).
      const sidesOf = (el) => {
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          if (
            p.matches(
              "main,[role=dialog],[role=alertdialog],.ac-dialog__foot,.ac-dialog__head,.ac-details,.ac-composer",
            )
          )
            return null;
          const s = style(p);
          const sides =
            painted(s.backgroundColor) || s.boxShadow !== "none"
              ? ["Left", "Right"]
              : ["Left", "Right"].filter(
                  (d) => parseFloat(s[`border${d}Width`]) > 0 && s[`border${d}Style`] !== "none",
                );
          if (sides.length) return { box: p, sides };
        }
        return null;
      };
      if (innerWidth < 640) return;
      for (const el of document.querySelectorAll(
        ".ac-acts > .ac-btn--ghost:not(.ac-btn--glyph,.ac-eventpill .ac-more)",
      )) {
        if (!seen(el)) continue;
        const row = sidesOf(el);
        if (!row || !seen(row.box)) continue;
        const a = el.getBoundingClientRect();
        const b = row.box.getBoundingClientRect();
        const s = style(row.box);
        const inset = {
          Left: a.left - b.left - parseFloat(s.borderLeftWidth),
          Right: b.right - a.right - parseFloat(s.borderRightWidth),
        };
        for (const side of ["Left", "Right"]) {
          if (row.sides.includes(side) && inset[side] < EDGE_MIN - 0.25)
            out.push({
              rule: "ghostedge",
              node: el,
              el: sig(el),
              box: sig(row.box),
              side,
              px: +inset[side].toFixed(1),
            });
        }
      }
    },
    /**
     * One close: an icon button named Close is the kit's `.ac-close`, and in a dialog's head its × ink ends on the
     * dialog's padding line (the glyph's 5.2 of 20 units of air reach past it). Not the window's own close where the app
     * draws it (`.ac-winbtn`, Windows): it closes the window, drawn as Windows draws its own (ADR 0306). Nor closing a
     * thread (`.side-thread__action`), which marks it done, with a check.
     */
    closebtn(out) {
      const NAMED = /^(close|fechar|cerrar|fermer|schließen|chiudi)\b/i;
      for (const btn of document.querySelectorAll("button,[role=button]")) {
        // A toggle ("Fechar barra lateral" on the sidebar's button) opens as well as closes: not a close.
        if (
          !seen(btn) ||
          ownText(btn) ||
          words(btn) ||
          !btn.querySelector("svg") ||
          btn.hasAttribute("aria-expanded") ||
          btn.matches(".ac-winbtn,.cover__winbtn,.side-thread__action")
        )
          continue;
        const name = btn.getAttribute("aria-label") ?? btn.getAttribute("title") ?? "";
        if (!NAMED.test(name.trim())) continue;
        const base = { rule: "closebtn", node: btn, el: sig(btn) };
        if (!btn.matches(".ac-close")) {
          out.push({ ...base, side: "kind" });
          continue;
        }
        const dialog = btn.closest(".ac-dialog,.ac-details");
        const head = btn.closest(".ac-dialog__head,.ac-details__bar");
        const icon = btn.querySelector("svg");
        // After the head's own actions the close is one more plate among them, and on a cover it sits on its glass.
        if (
          !dialog ||
          !head ||
          !icon ||
          dialog.matches(":has(> .ac-dialog__cover)") ||
          head.querySelector(".ac-dialog__acts,.ac-details__actions:not(:empty)")
        )
          continue;
        const pad = parseFloat(
          style(dialog).getPropertyValue(dialog.matches(".ac-details") ? "--details-pad" : "--dialog-pad"),
        );
        const ir = icon.getBoundingClientRect();
        const ink = ir.right - (ir.width * 5.2) / 20;
        const line = dialog.getBoundingClientRect().right - parseFloat(style(dialog).borderRightWidth) - pad;
        if (Math.abs(ink - line) > 1)
          out.push({ ...base, box: sig(dialog), side: "ink", px: +(ink - line).toFixed(1) });
      }
    },
    /**
     * The docked column's header ends where the conversation's header beside it does, within 0.5px, so the lines under
     * the two meet, before any script has measured either. Loading, what a conversation's header holds never makes it
     * taller than a header's own least height, within 1px, or its line moves as the conversation comes.
     */
    headmeet(out) {
      for (const head of document.querySelectorAll(".channel__skeleton > .channel__header:not(.thread-head)")) {
        const px = seen(head) ? head.getBoundingClientRect().height - (parseFloat(style(head).minHeight) || 0) : 0;
        if (px > 1) out.push({ rule: "headmeet", node: head, el: sig(head), px: +px.toFixed(1) });
      }
      for (const head of document.querySelectorAll(".shell__pages > .members-side > .side-col__head")) {
        const pages = head.closest(".shell__pages");
        const page = [...pages.querySelectorAll(":scope > .shell__main > .channel__header")].find(seen);
        if (!page || !seen(head)) continue;
        const px = head.getBoundingClientRect().bottom - page.getBoundingClientRect().bottom;
        if (Math.abs(px) > 0.5)
          out.push({ rule: "headmeet", node: head, el: sig(head), box: sig(page), px: +px.toFixed(1) });
      }
    },
    /**
     * Over a phone's whole screen, the least height of the details' header is a page's header there (56), or the height it
     * sets for itself (`--side-head-h`). Words that wrap may still grow it. Phone widths only (`PHONE_ONLY` in check.ts).
     */
    sidehead(out) {
      if (innerWidth >= 640) return;
      for (const head of document.querySelectorAll(".side-col__head")) {
        if (!seen(head)) continue;
        const own = parseFloat(style(head).getPropertyValue("--side-head-h")) || 56;
        const px = parseFloat(style(head).minHeight) - own;
        if (px) out.push({ rule: "sidehead", node: head, el: sig(head), px: +px.toFixed(1) });
      }
    },
    /**
     * Rule 8: an icon button in a header (a `header`, the sidebar's top, a dialog's or a details' head) shows its plate
     * under the pointer and held down, and a toggle (`aria-pressed`) keeps it while on: each looked at off and on,
     * whichever the screen caught. A plate is a painted box, or a painted `::before` or `::after` over the whole box (a
     * glyph's), never only the icon's colour. A channel header's button keeps its plate while what it opens is open
     * (`aria-expanded`) too: only there, as the kit's ⋯ in a dialog's head shows none. Not looked at: a bar that is no
     * `header`. A hover plate kept under `@media (hover: hover)` reads as missing where the page has no hover (a phone's
     * width): keep a header's out of it.
     */
    headplate(out) {
      pointerSheets();
      // A status dot or a faded plate is no plate.
      const plated = (el) =>
        [null, "::before", "::after"].some((at) => {
          const s = getComputedStyle(el, at);
          const whole =
            !at ||
            (s.content !== "none" &&
              +s.opacity > 0 &&
              s.visibility !== "hidden" &&
              parseFloat(s.width) >= el.clientWidth - 1 &&
              parseFloat(s.height) >= el.clientHeight - 1);
          return whole && (painted(s.backgroundColor) || s.backgroundImage !== "none");
        });
      const buttons = ":is(.ac-btn--icon,.ac-btn--glyph):not(:disabled,[aria-disabled=true])";
      for (const btn of document.querySelectorAll(buttons)) {
        const head = btn.closest("header,.sidebar__top,.ac-dialog__head,.ac-details__head");
        if (!head || !seen(btn)) continue;
        // The pointer is over the button and every box around it. Each one's class comes back as it was.
        const chain = [];
        for (let p = btn; p; p = p.parentElement) chain.push([p, p.getAttribute("class")]);
        const missed = [];
        const point = (state) => {
          for (const [cls, how] of [
            [HOVER, "hover"],
            [ACTIVE, "press"],
          ]) {
            for (const [p] of chain) p.classList.add(cls);
            if (!plated(btn)) missed.push(state ? `${state}+${how}` : how);
          }
          for (const [p, cls] of chain) {
            if (cls === null) p.removeAttribute("class");
            else p.setAttribute("class", cls);
          }
        };
        const toggles = [
          ["aria-pressed", "on"],
          ["aria-expanded", "open"],
        ].filter(([attr]) => btn.hasAttribute(attr) && (attr === "aria-pressed" || btn.matches(".channel__icon")));
        const was = toggles.map(([attr]) => [attr, btn.getAttribute(attr)]);
        for (const [attr] of toggles) btn.setAttribute(attr, "false");
        point("");
        for (const [attr, state] of toggles) {
          btn.setAttribute(attr, "true");
          if (!plated(btn)) missed.push(state);
          point(state);
          btn.setAttribute(attr, "false");
        }
        for (const [attr, value] of was) btn.setAttribute(attr, value);
        if (missed.length)
          out.push({ rule: "headplate", node: btn, el: sig(btn), box: sig(head), side: missed.join(" ") });
      }
    },
    /**
     * Rule 8: a conversation header's glyph (a control among its glyphs, `.channel__acts`, that shows no words) is the
     * 32 box every glyph there is. A mark with a chevron and an outline of its own, beside four glyphs on a phone, left
     * the line under the name "Your r…".
     */
    headglyph(out) {
      const side = parseFloat(style(document.documentElement).getPropertyValue("--control-h-sm")) || 32;
      for (const el of document.querySelectorAll(".channel__acts > :is(button, a, [role=button])")) {
        if (!seen(el)) continue;
        let shows = false;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n && !shows; n = walker.nextNode())
          shows = Boolean(n.textContent.trim()) && seen(n.parentElement);
        if (shows) continue;
        const r = el.getBoundingClientRect();
        if (Math.abs(r.width - side) > 0.5 || Math.abs(r.height - side) > 0.5)
          out.push({
            rule: "headglyph",
            node: el,
            el: sig(el),
            box: placeOf(el),
            w: +r.width.toFixed(1),
            h: +r.height.toFixed(1),
          });
      }
    },
    /**
     * The requests docked over the composer follow its field: the same room on both sides (ADR 0273, addendum of
     * 2026-12-25). Capped at a message card's 440, the tray hung from the field's start with its other half empty.
     */
    dockwidth(out) {
      for (const field of document.querySelectorAll("[data-docked-field]")) {
        const dock = field.parentElement?.querySelector(":scope > .rq-dock");
        if (!dock || !seen(dock) || !seen(field)) continue;
        const d = dock.getBoundingClientRect();
        const f = field.getBoundingClientRect();
        const px = f.right - d.right - (d.left - f.left);
        if (Math.abs(px) > 1) out.push({ rule: "dockwidth", node: dock, el: sig(dock), px: +px.toFixed(1) });
      }
    },
    /**
     * A part made to reach a card's edges (`margin` or `inset` of `calc(-1 * var(--card-pad))`) only where a card or a
     * dialog's body sets `--card-pad`: anywhere else the reach is lost and the part sits off its box's padding.
     */
    cardbleed(out) {
      const walk = (list, selectors) => {
        for (const r of list) {
          if (r.cssRules && !(r instanceof CSSStyleRule)) walk(r.cssRules, selectors);
          else if (r instanceof CSSStyleRule) {
            const t = r.style.cssText;
            if (/(margin|inset|left|right)[^;]*-1\s*\*\s*var\(--card-pad/.test(t)) selectors.push(r.selectorText);
            if (r.cssRules?.length) walk(r.cssRules, selectors);
          }
        }
        return selectors;
      };
      // Each sheet read once: the app's holds thousands of rules, the same ones on every screen.
      const selectors = [...document.styleSheets].flatMap((sheet) => {
        try {
          if (!cardPadParts.has(sheet)) cardPadParts.set(sheet, walk(sheet.cssRules, []));
        } catch {}
        return cardPadParts.get(sheet) ?? [];
      });
      const HOST =
        ".ac-card,.ac-dialog__body,.ac-dialog__list:has(> .ac-setrows--dialog),.ac-details__body,[style*='--card-pad']";
      for (const sel of selectors) {
        let found;
        try {
          found = document.querySelectorAll(sel);
        } catch {
          continue;
        }
        for (const el of found) {
          if (!seen(el) || el.parentElement?.closest(HOST)) continue;
          out.push({ rule: "cardbleed", node: el, el: sig(el) });
        }
      }
    },
    /**
     * Every modal is the kit's dialog (`Dialog`, `DetailsDialog`): one scrim, one inset, one close, one way out. A
     * phone's sheet (`useModalSheet`) is no dialog: flush with the screen's right and bottom edges and short of its
     * left one, or the search's, over the whole screen. Any other modal as wide as the screen is a dialog made by hand.
     */
    dialogshell(out) {
      for (const d of document.querySelectorAll("[role=dialog][aria-modal=true],[role=alertdialog]")) {
        if (!seen(d) || d.matches(".ac-dialog,.ac-details")) continue;
        const r = d.getBoundingClientRect();
        const side = r.left >= 1 || d.matches(".search-sheet");
        if (side && style(d).position === "fixed" && innerWidth - r.right < 1 && innerHeight - r.bottom < 1) continue;
        out.push({ rule: "dialogshell", node: d, el: sig(d) });
      }
    },
    /**
     * A page's own empty state stands in the page's room (`EmptyState size="page"`): the dashed box is for a notice in a
     * frame, and for an error (`ErrorState`, `.error-state`).
     */
    pagebox(out) {
      for (const empty of document.querySelectorAll(".page > .ac-empty:not([class*='ac-empty--'], .error-state)")) {
        if (seen(empty)) out.push({ rule: "pagebox", node: empty, el: sig(empty), box: sig(empty.parentElement) });
      }
    },
    /** A layout piece (`Stack`, `Row`) holds its children: none runs past its box. A row with no room wraps (`wrap`). */
    pieceout(out) {
      for (const piece of document.body.querySelectorAll(".ac-lay-stack, .ac-lay-row")) {
        const s = style(piece);
        if (!seen(piece) || s.overflowX !== "visible" || s.overflowY !== "visible") continue;
        const p = piece.getBoundingClientRect();
        for (const kid of flow(piece)) {
          const k = kid.getBoundingClientRect();
          const px = Math.max(p.left - k.left, k.right - p.right, p.top - k.top, k.bottom - p.bottom);
          if (px > 0.5)
            out.push({
              rule: "pieceout",
              node: kid,
              el: sig(kid),
              box: sig(piece),
              px: +px.toFixed(1),
              text: words(kid),
            });
        }
      }
    },
    strayend(out) {
      // The computed value keeps "auto" where the resolved one is already in pixels.
      const auto = (el) => {
        try {
          return String(el.computedStyleMap().get("margin-left")) === "auto";
        } catch {
          return false;
        }
      };
      const control = (el) => el.matches(CONTROL) || !!el.querySelector(CONTROL);
      for (const row of document.body.querySelectorAll("*")) {
        // A settings row's end (its value, its control) stays on the row's end side, under the words or not.
        if (!seen(row) || row.matches(".ac-setrow")) continue;
        const s = style(row);
        if (!s.display.includes("flex") || s.flexDirection !== "row" || s.flexWrap !== "wrap" || s.direction === "rtl")
          continue;
        // Chrome 158 serializes `flex-end` and `flex-start` as `flow-end` and `flow-start`; older ones keep them.
        const toEnd = ["flex-end", "flow-end", "end", "right"].includes(s.justifyContent);
        if (!toEnd && !["normal", "flex-start", "flow-start", "start", "left"].includes(s.justifyContent)) continue;
        const kids = flow(row);
        if (kids.length < 2) continue;
        const r = row.getBoundingClientRect();
        const start = r.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft);
        const end = r.right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight);
        const lines = [];
        for (const kid of kids) {
          const k = kid.getBoundingClientRect();
          const line = lines.find((l) => sameLine(l.box, k));
          if (line) line.kids.push([kid, k]);
          else lines.push({ box: k, kids: [[kid, k]] });
        }
        if (lines.length < 2) continue;
        const firstOf = (line) => line.kids[0];
        const lastOf = (line) => line.kids[line.kids.length - 1];
        const anchored = lines.filter((l) => firstOf(l)[1].left <= start + 2 && lastOf(l)[1].right < end - 2);
        if (!anchored.length) continue;
        const acts = anchored.some((l) => l.kids.some(([kid]) => control(kid)));
        for (const line of lines) {
          const [kid, k] = firstOf(line);
          if (k.left > start + 2 && (toEnd || auto(kid)) && (acts || !control(kid)))
            out.push({
              rule: "strayend",
              node: kid,
              el: sig(kid),
              box: sig(row),
              px: +(k.left - start).toFixed(1),
              text: words(kid),
            });
        }
      }
    },
    /**
     * Every card in a message has the message cards' corners (`--msg-card-r`, tokens.css): one in the kit's frame
     * (`.ac-msgcard`), and anything else under the words with a face of its own and rounded corners. The words' bubble,
     * media (a GIF too), event lines and buttons are no cards.
     */
    msgcard(out) {
      const NOT_CARD =
        ".ac-msg__text,.ac-msg__head,.ac-msg-media,.ac-gif,.ac-eventpill,.ac-msg__actions,.ac-btn,.is-full,.is-surface,img,video,canvas,svg";
      const CORNERS = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"];
      for (const el of new Set(document.querySelectorAll(".ac-msg__body > *, .ac-msg__body .ac-msgcard"))) {
        if (!seen(el) || el.matches(NOT_CARD)) continue;
        const s = style(el);
        const want = parseFloat(s.getPropertyValue("--msg-card-r"));
        if (!(want > 0)) continue;
        const px = Math.max(...CORNERS.map((c) => parseFloat(s[`border${c}Radius`]) || 0));
        if (!el.matches(".ac-msgcard") && (!hasSurface(s) || !(px > 0))) continue;
        if (Math.abs(px - want) > 0.5) out.push({ rule: "msgcard", node: el, el: sig(el), px, want });
      }
    },
    /**
     * The agent at work, a conversation's last row (`.working-tail`), stands on its look's face column: its face's
     * middle is the middle of the other rows' faces within 1px, in every look (a face beside a name, beside a last
     * bubble, a compact line's small one). Only where the conversation shows a face: a DM whose sides say who spoke has
     * none to meet.
     */
    tailface(out) {
      const mid = (el) => {
        const r = el.getBoundingClientRect();
        return r.left + r.width / 2;
      };
      for (const tail of document.querySelectorAll(".working-tail")) {
        const col = tail.querySelector(":scope > .working-tail__face");
        const face = col?.querySelector(".ac-avatar");
        if (!face || !seen(face) || !tail.parentElement) continue;
        // Each row's own face that shows (a quoted message's is the quote's).
        const mids = [...tail.parentElement.querySelectorAll(":scope > .ac-msg:not(.ac-msg--own)")]
          .flatMap((row) =>
            [...row.querySelectorAll(".ac-msg__avatar .ac-avatar")]
              .filter((a) => seen(a) && !a.closest(".ac-msg__reply"))
              .slice(0, 1),
          )
          .map(mid)
          .sort((a, b) => a - b);
        if (!mids.length) continue;
        // The faces' column: their median, so one row drawn apart (a card's own face) moves nothing.
        const px = mid(face) - mids[Math.floor(mids.length / 2)];
        if (Math.abs(px) > 1)
          out.push({ rule: "tailface", node: col, el: sig(col), box: sig(tail), px: +px.toFixed(1) });
      }
    },
    /**
     * A size container (`container-type: inline-size`) takes no width from what it holds: in a box that sizes to its
     * content (a flex item that doesn't grow, an inline-block) it shrinks to nothing, and its content spills out of it,
     * a row of buttons one per line. What it holds stays within twice its width. Its own width can be 0, so `seen`
     * (wider than a pixel) can't pick it.
     */
    collapse(out) {
      for (const el of document.body.querySelectorAll("*")) {
        const s = style(el);
        if (!s.containerType.includes("size") || s.overflowX !== "visible" || s.display === "none") continue;
        if (s.visibility === "hidden" || el.closest("[hidden],[inert]") || el.getBoundingClientRect().height <= 1)
          continue;
        const spill = el.scrollWidth - el.clientWidth;
        if (spill > 1 && spill > el.clientWidth)
          out.push({ rule: "collapse", node: el, el: sig(el), px: +el.clientWidth.toFixed(1), text: words(el) });
      }
    },
    /**
     * Rule 10: a conversation header's name and the words on its line beside it (a topic, a call's clock and count)
     * share one baseline within 1 px. Pinned to one top, a smaller line beside the name sits high. Each one's baseline is
     * read where its first words start; words a box hides (a topic wrapped out of sight) don't count.
     */
    headbase(out) {
      const baseOf = (el) => {
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
          acceptNode: (n) => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP),
        });
        const text = walk.nextNode();
        if (!text) return null;
        const probe = document.createElement("span");
        probe.style.cssText = "display: inline-block; width: 0; height: 0";
        text.parentNode.insertBefore(probe, text);
        const y = probe.getBoundingClientRect().bottom;
        probe.remove();
        return y > el.getBoundingClientRect().bottom + 0.5 ? null : y;
      };
      for (const head of document.querySelectorAll(".channel__head-text")) {
        if (!seen(head)) continue;
        const [name, ...rest] = [...head.children].filter(seen);
        const base = name && baseOf(name);
        if (base == null) continue;
        const foot = name.getBoundingClientRect().bottom;
        for (const el of rest) {
          if (el.getBoundingClientRect().top >= foot) continue;
          const y = baseOf(el);
          if (y != null && Math.abs(y - base) > 1)
            out.push({ rule: "headbase", node: el, el: sig(el), box: sig(head), px: +(y - base).toFixed(1) });
        }
      }
    },
    /**
     * A call's tile keeps the shape it is drawn to (16:9, or the shape the stage's fit gives it): squeezed by its row
     * or column (a strip of small tiles that shrinks) it shows its face off-centre and cut.
     */
    ratio(out) {
      for (const el of document.querySelectorAll(".call-tile-slot")) {
        if (!seen(el)) continue;
        const m = /^([\d.]+)\s*\/\s*([\d.]+)$/.exec(style(el).aspectRatio ?? "");
        if (!m) continue;
        const want = Number(m[1]) / Number(m[2]);
        const r = el.getBoundingClientRect();
        if (!(want > 0) || r.width < 4 || r.height < 4) continue;
        const px = r.width / want - r.height;
        if (Math.abs(px) / r.height > 0.02 && Math.abs(px) > 1)
          out.push({ rule: "ratio", node: el, el: sig(el), px: +px.toFixed(1) });
      }
    },
    /**
     * A call tile's face sits in the tile's middle within 1 px: a person's photo once grew it past its share by the
     * photo's own size, pushing it down and cutting it.
     */
    tileface(out) {
      for (const tile of document.querySelectorAll(".ac-call-tile")) {
        const face = tile.querySelector(":scope > .ac-call-tile__face");
        if (!face || !seen(tile) || !seen(face)) continue;
        const t = tile.getBoundingClientRect();
        const f = face.getBoundingClientRect();
        if (t.width < 4 || t.height < 4) continue;
        const dx = f.left + f.width / 2 - (t.left + t.width / 2);
        const dy = f.top + f.height / 2 - (t.top + t.height / 2);
        const px = Math.max(Math.abs(dx), Math.abs(dy));
        if (px > 1) out.push({ rule: "tileface", node: face, el: sig(face), box: sig(tile), px: +px.toFixed(1) });
      }
    },
    /**
     * A strip of tabs or sections (a tab list, a nav) wider than its box shows that it goes on where it cuts a word: it
     * fades on that side. A word cut at its edge with no fade, or under something pinned to its end (which the strip's
     * fade never reaches), reads as broken. A captured screen ran no script, so a strip whose script keeps its fade from
     * its scroll (`useScrollEdges`' `data-fade-*`, `useScrollSides`' `data-more`) is measured with the flags that script
     * would set there.
     */
    stripcut(out) {
      for (const strip of document.body.querySelectorAll('[role="tablist"],nav')) {
        const ss = style(strip);
        const row = ss.display.includes("flex") && ss.flexDirection.startsWith("row") && ss.flexWrap === "nowrap";
        if (!row || ss.overflowX === "visible" || !seen(strip) || inFloat(strip)) continue;
        const more = {
          start: strip.scrollLeft > 1,
          end: strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1,
        };
        if (!more.start && !more.end) continue;
        const r = strip.getBoundingClientRect();
        const edge = { start: r.left + strip.clientLeft, end: r.left + strip.clientLeft + strip.clientWidth };
        const pinned = { start: false, end: false };
        // Pinned to an end (sticky, inside the strip's padding): what slides under it ends at its edge.
        const pins = [...strip.children].filter((kid) => seen(kid) && style(kid).position === "sticky");
        for (const pin of pins) {
          const p = pin.getBoundingClientRect();
          if (style(pin).right !== "auto" && p.left < edge.end) {
            edge.end = Math.min(edge.end, p.left);
            pinned.end = true;
          } else if (style(pin).left !== "auto" && p.right > edge.start) {
            edge.start = Math.max(edge.start, p.right);
            pinned.start = true;
          }
        }
        // Words a box of their own cuts first (a label with its "…") are that box's, not the strip's.
        const clipper = (el) => {
          for (let p = el; p !== strip; p = p.parentElement) if (style(p).overflowX !== "visible") return p;
          return strip;
        };
        const cut = { start: null, end: null };
        for (const el of strip.querySelectorAll("*")) {
          if (!ownText(el) || !seen(el) || pins.some((pin) => pin.contains(el)) || clipper(el) !== strip) continue;
          for (const n of el.childNodes) {
            if (n.nodeType !== 3 || !n.textContent.trim()) continue;
            for (const t of textRange(n).getClientRects()) {
              if (t.width <= 0) continue;
              if (!cut.start && t.left < edge.start - 1 && t.right > edge.start + 1) cut.start = el;
              if (!cut.end && t.left < edge.end - 1 && t.right > edge.end + 1) cut.end = el;
            }
          }
        }
        if (!cut.start && !cut.end) continue;
        // The flags as the strip's script would set them, then put back.
        const flags = ["data-fade-start", "data-fade-end", "data-more"].map((a) => [a, strip.getAttribute(a)]);
        strip.setAttribute("data-fade-start", String(more.start));
        strip.setAttribute("data-fade-end", String(more.end));
        strip.setAttribute("data-more", more.start && more.end ? "both" : more.start ? "start" : "end");
        const faded = (ss.maskImage || ss.webkitMaskImage || "none") !== "none";
        for (const [a, v] of flags) v === null ? strip.removeAttribute(a) : strip.setAttribute(a, v);
        for (const side of ["start", "end"]) {
          const el = cut[side];
          if (el && (pinned[side] || !faded))
            out.push({ rule: "stripcut", node: el, el: sig(el), box: sig(strip), side, text: words(el) });
        }
      }
    },
    /**
     * Rule 15: a control's focus ring shows whole. Each control takes the focus in turn as from a key (the pointer's
     * mark off), and every ring the focus draws, on the control, on its `::before` or `::after`, or on a box around it
     * (`:focus-within`), stays inside each box that clips it, an open fold's content included. A side on the window's
     * edge, or with more to scroll to, cuts nothing for good. Last: it moves the focus, and leaves none.
     */
    focusring(out) {
      const root = document.documentElement;
      const pointer = root.hasAttribute("data-pointer");
      root.removeAttribute("data-pointer");
      document.activeElement?.blur?.();
      const PSEUDO = ["::before", "::after"];
      // What a person can't reach is out: a box hidden from assistive tech (a decoration, the page behind a modal).
      const reachable = [...document.body.querySelectorAll(FOCUSABLE)].filter(
        (el) =>
          seen(el) &&
          !el.matches(":disabled") &&
          !el.closest("svg, [aria-hidden='true'], [inert]") &&
          el.checkVisibility({ contentVisibilityAuto: true }),
      );
      // Only what a ring could reach an edge from takes the focus, each focus costing the page a style recalculation: a
      // control near an edge itself, or in a box near one that a focus inside it can draw a ring on. And the first
      // control of each look wherever it stands, so a ring longer than `RING_ROOM` stops the check even where no such
      // control is near an edge. A control that reaches an edge only once focused is seen on that first one alone.
      const near = new Map();
      const isNear = (n) => {
        if (!near.has(n)) {
          const px = roomOf(n).flatMap(({ room }) => room.map(([, , left]) => left));
          near.set(n, Math.min(...px) < RING_ROOM);
        }
        return near.get(n);
      };
      const isHost = ringHosts();
      const inHost = (p) => p && p !== document.body && ((isNear(p) && isHost(p)) || inHost(p.parentElement));
      const controls = reachable.filter((el) => {
        const look = `${innerWidth} ${sig(el)}`;
        const first = !looked.has(look);
        looked.add(look);
        return first || isNear(el) || inHost(el.parentElement);
      });
      // Each box's rings at rest, with nothing focused: a ring the focus draws is one that differs from it.
      const rest = new Map();
      for (const el of controls)
        for (let p = el; p && p !== document.body && !rest.has(p); p = p.parentElement) rest.set(p, ringLook(style(p)));
      const pseudoRest = new Map(
        controls.map((el) => [
          el,
          PSEUDO.map((m) => {
            const s = getComputedStyle(el, m);
            return s.content === "none" ? null : ringLook(s);
          }),
        ]),
      );
      try {
        for (const el of controls) {
          el.focus({ preventScroll: true });
          if (document.activeElement !== el) continue;
          // Each box the focus drew a ring on, with how far its rings reach: the control's `::before` counts as itself.
          const rings = new Map();
          const add = (n, s) => {
            const reach = ringReach(s);
            const had = rings.get(n);
            if (had) for (const side of Object.keys(reach)) reach[side] = Math.max(reach[side], had[side]);
            rings.set(n, reach);
          };
          for (let p = el; p && p !== document.body; p = p.parentElement)
            if (ringLook(style(p)) !== rest.get(p)) add(p, style(p));
          for (const [i, at] of pseudoRest.get(el).entries()) {
            if (at === null) continue;
            const s = getComputedStyle(el, PSEUDO[i]);
            if (ringLook(s) !== at) add(el, s);
          }
          for (const [n, reach] of rings) {
            const longest = Math.max(...Object.values(reach));
            if (longest > RING_ROOM) throw new Error(`${sig(n)} has a ${longest}px focus ring: raise RING_ROOM to it`);
            if (longest <= 0.5) continue;
            for (const { box, room } of roomOf(n)) {
              const cuts = room.map(([side, , px]) => [side, reach[side] - px]).filter(([, px]) => px > 0.5);
              if (!cuts.length) continue;
              out.push({
                rule: "focusring",
                node: n,
                el: sig(n),
                box: sig(box),
                side: cuts.map(([side]) => side).join(" "),
                px: +Math.max(...cuts.map(([, px]) => px)).toFixed(1),
                text: words(el),
              });
              break;
            }
          }
        }
      } finally {
        document.activeElement?.blur?.();
        if (pointer) root.setAttribute("data-pointer", "");
      }
    },
  };

  /**
   * A picture's own size (an image, a video, a canvas) waits on its file decoding, so the two tabs can catch it at
   * different moments: it is never a tie between two sheets, and `cascadeorder` leaves it out.
   */
  const LOADED = "img,image,video,canvas,iframe,object,embed";
  const orderValue = (el, s, p) =>
    (p === "width" || p === "height") && el.matches(LOADED) ? "" : s.getPropertyValue(p);
  /**
   * With everything rendered: a box skipped by `content-visibility: auto` (a conversation's rows) has its placeholder
   * size in one layout and its own in another, which no CSS order explains. Left as it is where nothing is skipped: the
   * pin restyles the whole page, on and off.
   */
  const rendered = (measure) => {
    if ([...document.body.querySelectorAll("*")].every((el) => style(el).contentVisibility === "visible"))
      return measure();
    const pin = document.createElement("style");
    pin.textContent = "*{content-visibility:visible!important}";
    document.head.append(pin);
    try {
      return measure();
    } finally {
      pin.remove();
    }
  };

  window.geometry = {
    /** The name a finding gives an element, as its baseline entry spells it. */
    sig,
    /** Puts a captured screen in the page and waits for the type its words use. */
    async load(html) {
      document.body.innerHTML = html;
      // The tests' DOM measures nothing, so a captured popover says it has no room (-24px) and its cap folds it to
      // nothing: it gets the window's, as Radix gives a card on a side with the room. Its width as well: a card beside
      // its button is held to the room on that side.
      for (const w of document.querySelectorAll("[data-radix-popper-content-wrapper]")) {
        if (parseFloat(w.style.getPropertyValue("--radix-popper-available-height")) <= 0)
          w.style.setProperty("--radix-popper-available-height", "calc(100vh - 24px)");
        if (parseFloat(w.style.getPropertyValue("--radix-popper-available-width")) <= 0)
          w.style.setProperty("--radix-popper-available-width", "calc(100vw - 24px)");
      }
      await document.fonts.ready;
    },
    /** What the rules find, or the rules named. */
    detect(names = Object.keys(rules)) {
      stackToolbars();
      seenOf = new Map();
      const out = [];
      for (const name of names) rules[name](out);
      // Another system's screen drawn as a picture (the install steps) keeps that system's own layout.
      const real = out.filter(({ node }) => !node?.closest?.(".isc"));
      return real.map(({ node, ...f }) => (kitOnly(f.el) && kitOnly(f.box) && node ? { ...f, at: placeOf(node) } : f));
    },
    /**
     * `cascadeorder`: one hash per element over what a tie between two sheets can change, for `check.ts` to compare
     * the screen laid out in two CSS orders, then the values of the ones that differ.
     */
    styles() {
      stackToolbars();
      return rendered(() =>
        [...document.body.querySelectorAll("*")].map((el) => {
          const s = getComputedStyle(el);
          let h = 0x811c9dc5;
          for (const p of ORDER_PROPS) {
            const v = orderValue(el, s, p);
            for (let i = 0; i < v.length; i++) h = Math.imul(h ^ v.charCodeAt(i), 16777619);
            h = Math.imul(h ^ 0x7c, 16777619);
          }
          return h >>> 0;
        }),
      );
    },
    styleOf(indices) {
      return rendered(() => {
        const all = [...document.body.querySelectorAll("*")];
        const index = new Map(all.map((el, i) => [el, i]));
        return indices.map((i) => {
          const el = all[i];
          const s = getComputedStyle(el);
          const signature = sig(el);
          return {
            el: signature,
            at: kitOnly(signature) ? placeOf(el) : undefined,
            parent: index.get(el.parentElement) ?? -1,
            props: ORDER_PROPS,
            values: ORDER_PROPS.map((p) => orderValue(el, s, p)),
          };
        });
      });
    },
    /**
     * What opens from another layer stacks above it: a profile card (a popover), a popover from it, a confirm dialog from
     * that, a list from the dialog, put in the page in that order as Radix portals them, each over the whole window.
     * The ones that aren't the topmost thing at their center when they open.
     */
    layers() {
      document.body.innerHTML = "";
      const box = (className) => {
        const el = document.createElement("div");
        el.className = className;
        return el;
      };
      // Radix's popper: the content in a fixed wrapper that takes the content's own z-index.
      const floating = (className) => {
        const wrapper = document.createElement("div");
        wrapper.setAttribute("data-radix-popper-content-wrapper", "");
        wrapper.style.cssText = "position: fixed; inset: 0";
        const content = box(className);
        content.style.cssText = "width: 100%; height: 100%; max-width: none; max-height: none";
        wrapper.append(content);
        document.body.append(wrapper);
        wrapper.style.zIndex = getComputedStyle(content).zIndex;
        return content;
      };
      const dialog = () => {
        const panel = box("ac-dialog");
        panel.style.height = "240px";
        document.body.append(box("ac-dialog__scrim"), panel);
        return panel;
      };
      const onTop = (el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return hit !== null && el.contains(hit);
      };
      const under = [];
      for (const [name, open] of [
        ["a card", () => floating("ac-menu ac-popover profile-card")],
        ["a popover from the card", () => floating("ac-menu ac-popover")],
        ["a dialog from the popover", dialog],
        ["a list from the dialog", () => floating("ac-menu ac-menu--select")],
      ])
        if (!onTop(open())) under.push(name);
      document.body.innerHTML = "";
      return under;
    },
  };
})();
