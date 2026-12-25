import { cx, Icon, type IconName, PixelSpinner } from "@agenteschat/ui";
import { type ReactNode, useRef } from "react";
import { useDialogHead } from "../computer/head";
import { ComputerSky, type colorOf } from "../Sky";
import "./browser.css";

/**
 * What covers the page (or the agent's desktop) instead of it: a state said plainly, with a spinner only
 * while something is on its way; `action`: what the person can do about it, alone on the sky with no `text`. In the
 * computer dialog the last picture of it (`DialogHeadSlots.last`) is what shows behind the words, else the sky.
 */
export function Cover({
  icon,
  art,
  spinner,
  sky,
  color,
  text,
  help,
  action,
  className,
  clear,
}: {
  className?: string;
  /** Dimmed, not frosted: the picture under it stays in sight (a switch between watching and control, a question). */
  clear?: boolean;
  icon?: IconName;
  /** A picture over the words instead of the icon (the computer's portrait). */
  art?: ReactNode;
  spinner?: boolean;
  /** The agent's sky behind it (a screen opening). */
  sky?: boolean;
  color: ReturnType<typeof colorOf>;
  text?: ReactNode;
  help?: ReactNode;
  action?: ReactNode;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const kept = useDialogHead()?.last;
  const last = clear ? null : kept;
  return (
    <div
      className={cx("brw-dim", (sky || last) && "brw-dim--sky", clear && "is-clear", className)}
      data-coming={sky || spinner || undefined}
    >
      {last ? (
        <img className={cx("brw-dim__last", !sky && "is-dim")} src={last} alt="" draggable={false} />
      ) : (
        sky && <ComputerSky color={color} clear={() => [box.current]} />
      )}
      {text === undefined ? (
        <span className="brw-dim__act" ref={box}>
          {action}
        </span>
      ) : (
        <span className="brw-dim__box" role="status" ref={box}>
          {art}
          <span className="brw-dim__row">
            {spinner ? <PixelSpinner size={16} color={color} /> : icon && <Icon name={icon} size={16} inline />}
            {text}
          </span>
          {help && <small>{help}</small>}
          {action}
        </span>
      )}
    </div>
  );
}
