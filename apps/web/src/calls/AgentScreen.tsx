import type { DesktopViewState } from "@agenteschat/client";
import { useEffect, useRef, useState } from "react";
import { DesktopView } from "@/components/desktop/DesktopView";
import { useOrg } from "@/components/org-context";
import { liveCanvas, pictureOf } from "@/lib/canvas";
import { onUnseen } from "@/lib/unseen";
import { PersonCursor } from "./PersonCursor";

/**
 * An agent's computer shown in the call when it shares its screen: the computer's own live view, as a browser card
 * shows it (ADR 0058 §7), waking its computer when it sleeps: the agent chose to show it. Who may not watch that
 * computer gets the agent's face back (`onView`). `driving`: this person is in control of it here, so the view takes
 * their pointer and keys, and it stays on the tile through a drop. `by`: whoever is in control from the call, whose
 * cursor the others see in place of the agent's. `onShape`: the screen's width over its height, once it shows and
 * whenever its computer changes it. Nobody seeing the window, the live view goes and its last picture stays, until the
 * screen is live again; never while this person is in control, whose hold on the computer is that view.
 */
export default function AgentScreen({
  agentId,
  name,
  driving = false,
  by = null,
  onView,
  onShape,
  forgets,
}: {
  agentId: string;
  name: string;
  driving?: boolean;
  by?: string | null;
  onView: (state: DesktopViewState) => void;
  onShape?: (shape: number) => void;
  /** For people who may see it only at times: its last picture may be of what they may not (`DesktopView`). */
  forgets?: boolean;
}) {
  const { me } = useOrg();
  const box = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const [still, setStill] = useState<string | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (driving) return setUnseen(false);
    return onUnseen(el, (gone) => {
      if (gone) setStill((was) => pictureOf(el) ?? was);
      setUnseen(gone);
    });
  }, [driving]);
  useEffect(() => {
    // The screen alone: a cover over it has a canvas of its own (its spinner).
    const el = box.current?.querySelector(".dsk-screen");
    if (!live || !el || !onShape) return;
    // The viewer's canvas has the computer's own size in its attributes; only its style is scaled to the tile.
    const read = () => {
      const canvas = liveCanvas(el);
      if (canvas?.width && canvas.height) onShape(canvas.width / canvas.height);
    };
    read();
    const watch = new MutationObserver(read);
    watch.observe(el, { subtree: true, childList: true, attributeFilter: ["width", "height"] });
    return () => watch.disconnect();
  }, [live, onShape]);
  return (
    <div ref={box} className="call-agent-screen">
      {!unseen && (
        <DesktopView
          tile
          preview={!driving}
          wake
          forgets={forgets}
          agentId={agentId}
          name={name}
          computer=""
          // Only its covers read these, and a preview shows none but "opening".
          edition="selfhost"
          machine={null}
          canTakeOver={false}
          cursor={
            by === null ? undefined : by === me.user.id ? null : <PersonCursor key={by} agentId={agentId} userId={by} />
          }
          onView={(state) => {
            setLive(driving || state === "live");
            if (still && state === "connecting" && !driving) return;
            setStill(null);
            onView(driving ? "live" : state);
          }}
        />
      )}
      {still && <img className="call-agent-screen__still" src={still} alt="" />}
    </div>
  );
}
