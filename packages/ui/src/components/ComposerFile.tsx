import { Children, Fragment, type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../cx";
import { cutRoom, cutShape, factsLine, fileType, headParts, type NameShape, nameShape } from "../file-name";
import { useScrollEdges } from "../hooks/useScrollEdges";
import { Icon } from "../icons/Icon";
import { stillMoment, videoClock } from "../video-time";
import { Button } from "./Button";
import { CloseButton } from "./CloseButton";

/** `HTMLMediaElement.HAVE_CURRENT_DATA`: the frame at the video's moment is there to draw. */
const HAVE_CURRENT_DATA = 2;

/**
 * A picture's or a video's address: only a local object URL (`blob:`), the only kind the apps make for a picked file,
 * through `encodeURI` (which leaves such a URL as it is), so nothing from the file can reach the page as markup or as a
 * script address. Any other address draws the file's paper instead.
 */
const localSrc = (url: string | undefined) => (url?.startsWith("blob:") ? encodeURI(url) : undefined);

/** A document's sheet, 36 by 46, its top corner folded: its outline (the CSS clips a page to it too), then the fold. */
const SHEET = "M5 0H25L36 11V41a5 5 0 0 1-5 5H5a5 5 0 0 1-5-5V5a5 5 0 0 1 5-5z";
const FOLD = "M25 0V8a3 3 0 0 0 3 3H36";

/**
 * A document as a sheet of paper, its corner folded and its type's letters at its foot ("PDF", "XLSX"); a first page
 * the app draws (`page`, a PDF's) lies over the letters once it is there, clipped to the sheet, under its fold.
 */
function FilePaper({ type, page }: { type: string; page?: ReactNode }) {
  return (
    <span className="ac-filepaper">
      <svg className="ac-filepaper__sheet" viewBox="0 0 36 46" aria-hidden="true" focusable="false">
        <path className="ac-filepaper__face" d={SHEET} />
      </svg>
      {type && <span className="ac-filepaper__type">{type.slice(0, 4)}</span>}
      {page && <span className="ac-filepaper__page">{page}</span>}
      <svg className="ac-filepaper__lines" viewBox="0 0 36 46" aria-hidden="true" focusable="false">
        <path className="ac-filepaper__edge" d={SHEET} />
        <path className="ac-filepaper__fold" d={FOLD} />
      </svg>
    </span>
  );
}

/** A name's shape as nodes: its head with a break after each "_" and ".", its tail in one piece. */
const shapeNodes = (shape: NameShape) => (
  <>
    {headParts(shape.head).map((part, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one name, in order, never reordered
      <Fragment key={i}>{part === null ? <wbr /> : part}</Fragment>
    ))}
    <span className="ac-filename__end">{shape.tail}</span>
  </>
);

/** The same shape drawn straight into an element (the hidden copy `fitName` measures). */
function drawShape(el: HTMLElement, shape: NameShape) {
  const end = document.createElement("span");
  end.className = "ac-filename__end";
  end.textContent = shape.tail;
  el.replaceChildren(
    ...headParts(shape.head).map((part) => (part === null ? document.createElement("wbr") : part)),
    end,
  );
}

/**
 * The shape of `name` that fits `lines` lines at the width `el` has, measured on a hidden copy of `el` laid out beside
 * it: null when the whole name fits, else the longest cut that does, found by halving.
 */
function fitName(el: HTMLElement, name: string, lines: number): NameShape | null {
  const width = el.getBoundingClientRect().width;
  const probe = el.cloneNode(false) as HTMLElement;
  probe.removeAttribute("id");
  probe.removeAttribute("title");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = `position:absolute;top:0;left:0;width:${width}px;height:auto;max-height:none;margin:0;visibility:hidden;pointer-events:none`;
  (el.parentElement ?? el).append(probe);
  try {
    const line = Number.parseFloat(getComputedStyle(probe).lineHeight);
    // Half a line to spare: a run of type in another face can stand a pixel or two past its lines.
    const room = (Number.isFinite(line) ? line : 16) * (lines + 0.5);
    const fits = (shape: NameShape) => {
      drawShape(probe, shape);
      return probe.scrollHeight <= room && probe.scrollWidth <= probe.clientWidth + 1;
    };
    if (fits(nameShape(name))) return null;
    let best = cutShape(name, 0);
    let lo = 1;
    let hi = cutRoom(name);
    while (lo <= hi) {
      const keep = (lo + hi) >> 1;
      const shape = cutShape(name, keep);
      if (fits(shape)) {
        best = shape;
        lo = keep + 1;
      } else hi = keep - 1;
    }
    return best;
  } finally {
    probe.remove();
  }
}

/**
 * A file's name in at most `lines` lines: whole when it fits, else cut in the middle with its end and extension kept
 * (`cutShape`). Fitted at its own width, again when that width changes and once the fonts are in; with no layout to
 * measure (a test), whole. A cut name stays whole for a screen reader, and in the pointer's tip.
 */
function FileName({
  name,
  lines = 2,
  id,
  className,
}: {
  name: string;
  lines?: number;
  id?: string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState<NameShape | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let width = -1;
    const fit = (again = false) => {
      const now = el.getBoundingClientRect().width;
      if (!again && now === width) return;
      width = now;
      setCut(now > 0 ? fitName(el, name, lines) : null);
    };
    fit();
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => fit());
    watch?.observe(el);
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) fit(true);
    });
    return () => {
      live = false;
      watch?.disconnect();
    };
  }, [name, lines]);
  return (
    <span ref={ref} id={id} className={cx("ac-filename", className)} title={cut ? name : undefined}>
      {cut ? (
        <>
          <span aria-hidden="true">{shapeNodes(cut)}</span>
          <span className="ac-visually-hidden">{name}</span>
        </>
      ) : (
        shapeNodes(nameShape(name))
      )}
    </span>
  );
}

/**
 * A video's still, a moment in (`stillMoment`), drawn by the browser from the file's start and that frame alone; its
 * length once known. Shown once the frame it went to is there, never one on the way; nothing when this browser can't
 * play it (the paper under it stays).
 */
function VideoStill({
  src,
  onDrawn,
  onLength,
  onFailed,
}: {
  src: string;
  onDrawn: () => void;
  onLength: (seconds: number) => void;
  onFailed: () => void;
}) {
  const [drawn, setDrawn] = useState(false);
  const settle = (v: HTMLVideoElement) => {
    if (drawn || v.seeking || v.readyState < HAVE_CURRENT_DATA) return;
    setDrawn(true);
    onDrawn();
  };
  return (
    <video
      className="ac-composer__file-still"
      data-drawn={drawn || undefined}
      // `#t`: Safari draws no frame before it plays otherwise.
      src={`${src}#t=0.001`}
      preload="metadata"
      muted
      playsInline
      disablePictureInPicture
      disableRemotePlayback
      tabIndex={-1}
      onLoadedMetadata={(e) => {
        const v = e.currentTarget;
        // A recording with no length in its header (a browser's own WebM) keeps its first frame.
        if (!Number.isFinite(v.duration)) return;
        onLength(v.duration);
        const at = stillMoment(v.duration);
        if (at > v.currentTime) v.currentTime = at;
      }}
      onLoadedData={(e) => settle(e.currentTarget)}
      onSeeked={(e) => settle(e.currentTarget)}
      onCanPlay={(e) => settle(e.currentTarget)}
      onError={onFailed}
    />
  );
}

export interface ComposerFileProps {
  name: string;
  /** A picture's thumbnail: a local object URL (`blob:`). */
  preview?: string;
  /** A video, as a local object URL (`blob:`): its still is the thumbnail, its length joins the facts. */
  video?: string;
  /** A document's first page, drawn by the app (a PDF's), on its paper: the type's letters until it is there. */
  page?: ReactNode;
  /** What it is, in capitals ("PDF"); the extension's by default. */
  typeLabel?: string;
  /** Its size ("1,2 MB"). */
  detail?: string;
  /** A video's length ("1:24"), when the app knows it; else read from `video`. */
  length?: string;
  status: "uploading" | "done" | "failed";
  /** Where the facts go while it uploads or once it failed ("Enviando…", "Não enviado"); the bar's name. */
  statusLabel?: string;
  /** The share sent while it uploads, 0 to 1, when the app knows it. */
  progress?: number;
  /** "Remover relatorio.pdf". */
  removeLabel: string;
  onRemove: () => void;
  /** Failed: sends it again, a link after the status ("Tentar de novo", `retryLabel`). */
  onRetry?: () => void;
  retryLabel?: string;
}

/**
 * A file in the composer, as a card of one height whatever it is: its picture (a photo, a video's still with its play
 * mark, a document's paper or first page), its name in up to two lines cut in the middle, what it is under it (type,
 * size, a video's length), the × in a column of its own. While it uploads a bar and the share sent take the facts'
 * place, and a failed one says so with a way to send it again.
 */
export function ComposerFile({
  name,
  preview,
  video,
  page,
  typeLabel,
  detail,
  length,
  status,
  statusLabel,
  progress,
  removeLabel,
  onRemove,
  onRetry,
  retryLabel,
}: ComposerFileProps) {
  const nameId = useId();
  /** The picture or the video can't be drawn here (a type this browser doesn't read): its paper instead. */
  const [broken, setBroken] = useState(false);
  const [still, setStill] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const photo = broken ? undefined : localSrc(preview);
  const film = broken || photo ? undefined : localSrc(video);
  const type = typeLabel ?? fileType(name);
  const pct =
    status === "uploading" && progress !== undefined ? Math.round(Math.min(1, Math.max(0, progress)) * 100) : null;
  const facts = factsLine([type, detail, length ?? (film && seconds > 0 ? videoClock(seconds) : undefined)]);
  let meta: ReactNode = null;
  if (pct !== null) {
    meta = (
      <>
        <span
          className="ac-composer__file-bar"
          role="progressbar"
          aria-label={statusLabel ?? name}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          <span style={{ width: `${pct}%` }} />
        </span>
        <span aria-hidden="true">{pct}%</span>
      </>
    );
  } else if (status === "uploading") {
    meta = statusLabel || null;
  } else if (status === "failed") {
    meta =
      statusLabel || (onRetry && retryLabel) ? (
        <>
          {statusLabel && <span>{statusLabel}</span>}
          {onRetry && retryLabel && (
            <Button variant="link" onClick={onRetry} aria-describedby={nameId}>
              {retryLabel}
            </Button>
          )}
        </>
      ) : null;
  } else if (facts) {
    meta = facts;
  }
  // What it is takes a second line where its words don't fit one (a long size beside a video's length, a failure's
  // words beside its action): the name then keeps to one, so the card's three lines hold both.
  const metaRef = useRef<HTMLSpanElement>(null);
  const [metaLines, setMetaLines] = useState(1);
  const hasMeta = meta !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: watched again when the line comes or goes
  useLayoutEffect(() => {
    const el = metaRef.current;
    if (!el) {
      setMetaLines(1);
      return;
    }
    const count = () => {
      const line = Number.parseFloat(getComputedStyle(el).lineHeight);
      const height = el.getBoundingClientRect().height;
      setMetaLines(line > 0 && height > 0 ? Math.max(1, Math.round(height / line)) : 1);
    };
    count();
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(count);
    watch?.observe(el);
    return () => watch?.disconnect();
  }, [hasMeta]);
  return (
    <div className="ac-composer__file" data-status={status} aria-busy={status === "uploading" || undefined}>
      <span
        className={cx(
          "ac-composer__file-pic",
          photo && "ac-composer__file-pic--photo",
          film && still && "ac-composer__file-pic--video",
        )}
        aria-hidden="true"
      >
        {photo ? (
          <img key={photo} src={photo} alt="" onError={() => setBroken(true)} />
        ) : (
          <>
            <FilePaper type={type} page={film ? undefined : page} />
            {film && (
              <VideoStill
                key={film}
                src={film}
                onDrawn={() => setStill(true)}
                onLength={setSeconds}
                onFailed={() => setBroken(true)}
              />
            )}
            {film && still && (
              <span className="ac-composer__file-play">
                <Icon name="play" size={16} />
              </span>
            )}
          </>
        )}
      </span>
      <span className="ac-composer__file-text">
        <FileName id={nameId} name={name} lines={metaLines > 1 ? 1 : 2} className="ac-composer__file-name ac-captop" />
        {hasMeta && (
          <span
            ref={metaRef}
            className={cx(
              "ac-composer__file-meta",
              pct !== null && "ac-composer__file-meta--sending",
              status === "failed" && "ac-composer__file-meta--failed",
            )}
          >
            {meta}
          </span>
        )}
      </span>
      <CloseButton className="ac-composer__file-remove" label={removeLabel} onClick={onRemove} />
    </div>
  );
}

/**
 * The files in a composer (`ComposerFile`s): cards of one width, as many side by side as the box holds and three rows
 * in sight, the rest a scroll away under a fade. On a touch screen too narrow for two, one row that slides sideways,
 * the next card's start in sight at its end. Files added to it once it holds some come into sight: it slides to its
 * end, where they are.
 */
export function ComposerFiles({ children, className }: { children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const count = Children.count(children);
  useScrollEdges(box, [count]);
  useScrollEdges(row, [count], "x");
  const held = useRef(count);
  useLayoutEffect(() => {
    const before = held.current;
    held.current = count;
    if (before === 0 || count <= before) return;
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior = reduced ? "auto" : "smooth";
    box.current?.scrollTo?.({ top: box.current.scrollHeight, behavior });
    row.current?.scrollTo?.({ left: row.current.scrollWidth, behavior });
  }, [count]);
  return (
    <div ref={box} className={cx("ac-composer__files", className)} data-scrollfade="">
      <div ref={row} className="ac-composer__files-row">
        {children}
      </div>
    </div>
  );
}
