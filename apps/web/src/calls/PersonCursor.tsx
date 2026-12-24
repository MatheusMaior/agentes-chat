import { type CSSProperties, useRef } from "react";
import { PeerCursor } from "@/components/live/PeerCursor";
import { usePeerLook } from "@/components/live/peers";
import { useCallPointer } from "@/realtime/context";
import "@/components/browser/agent-cursor.css";
import "@/components/live/live.css";
import { useCallState, useCalls } from "./CallProvider";

/** The agent's screen's own shape inside its box, as noVNC draws it (`--screen-shape`: the call's tile says it). */
const FRAME = {
  aspectRatio: "var(--screen-shape, 1280 / 900)",
  width: "min(100cqw, 100cqh * (var(--screen-shape, 1280 / 900)))",
} as CSSProperties;

/**
 * Whoever is in control of an agent's computer from the call, to the others watching it: their named arrow where they
 * point, and a ring at each click. It is drawn over the picture, which has no pointer in it (ADR 0058).
 */
export function PersonCursor({ agentId, userId }: { agentId: string; userId: string }) {
  const callId = useCallState((s) => s.callId);
  const at = useCallPointer(callId, agentId, useCalls()?.events);
  const user = { kind: "person", id: userId } as const;
  const look = usePeerLook(user);
  const frame = useRef<HTMLSpanElement>(null);
  const click = at?.click;
  return (
    <span className="brw-cur-layer" aria-hidden="true">
      <span ref={frame} className="brw-cur-frame" style={FRAME}>
        {click && (
          <span
            key={click.n}
            className="brw-cur-ring"
            style={{ left: `${click.x * 100}%`, top: `${click.y * 100}%`, "--cursor": look?.color } as CSSProperties}
          />
        )}
        <PeerCursor
          user={user}
          at={at?.userId === userId ? at : null}
          toScreen={(p) => ({
            x: p.x * (frame.current?.clientWidth ?? 0),
            y: p.y * (frame.current?.clientHeight ?? 0),
          })}
        />
      </span>
    </span>
  );
}
