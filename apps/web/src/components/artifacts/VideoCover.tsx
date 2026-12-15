import { stillAt, videoClock } from "@agenteschat/client/lib/files";
import { Icon, useNearScreen } from "@agenteschat/ui";
import { type ReactNode, useRef, useState } from "react";

/** `HTMLMediaElement.HAVE_CURRENT_DATA`: the frame at the video's moment is there to draw. */
const HAVE_CURRENT_DATA = 2;

/**
 * A video's cover: its frame a moment in (`stillAt`, the one the phone's card shows), drawn by the browser from the
 * download in parts (its header and that frame, never the whole file), and its length on the tag, as the chat's tile
 * shows it (the card's kind already says it is a video). The frame fades in over its type's tile once drawn; the tile
 * stays alone when this browser can't play it. It never plays here: a click opens the viewer, as a picture's does.
 */
export function VideoCover({ src, fallback, album = false }: { src: string; fallback: ReactNode; album?: boolean }) {
  const [drawn, setDrawn] = useState(false);
  const [failed, setFailed] = useState(false);
  const [length, setLength] = useState(0);
  if (failed) return fallback;
  // Shown once the frame it went to is there, never one on the way (the first is often black).
  const settle = (v: HTMLVideoElement) => {
    if (!v.seeking && v.readyState >= HAVE_CURRENT_DATA) setDrawn(true);
  };
  return (
    <>
      {!album && fallback}
      <video
        className="drive-pv__video"
        data-drawn={drawn || undefined}
        // `#t`: Safari draws no frame before it plays otherwise (as the chat's tile).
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
          setLength(v.duration);
          const at = stillAt(v.duration);
          if (at > v.currentTime) v.currentTime = at;
        }}
        onLoadedData={(e) => settle(e.currentTarget)}
        onSeeked={(e) => settle(e.currentTarget)}
        onCanPlay={(e) => settle(e.currentTarget)}
        onError={() => setFailed(true)}
      />
      {album ? (
        <VideoBadge length={length} />
      ) : (
        length > 0 && <span className="drive-pv__tag tabular">{videoClock(length)}</span>
      )}
    </>
  );
}

function VideoBadge({ length }: { length: number }) {
  return (
    <span className="artifact-tile__duration tabular">
      <Icon name="play" size={14} />
      {length > 0 ? videoClock(length) : null}
    </span>
  );
}

export function AlbumVideo({ src }: { src: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useNearScreen(ref);
  const fallback = <VideoBadge length={0} />;
  return (
    <div className="artifact-tile__video" ref={ref} aria-hidden="true">
      {seen ? <VideoCover key={src} src={src} album fallback={fallback} /> : fallback}
    </div>
  );
}
