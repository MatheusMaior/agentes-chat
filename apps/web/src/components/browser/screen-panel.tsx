import type { ArtifactCapture, ArtifactRef } from "@agenteschat/client";
import { Icon, type IconName, ToolLink } from "@agenteschat/ui";
import { createContext, useContext } from "react";
import { useTranslation } from "react-i18next";

/** A phone's recording or screenshot an agent took (ADR 0215 §18): the file, with its capture read by `captureOf`. */
export type PhoneMediaRef = ArtifactRef & { capture: ArtifactCapture };

/**
 * What a page that shows the agent's screens in a panel of its own (a code session's overview, ADR 0215 §18) lets
 * its conversation do: `show` brings the agent's computer into view, `showPhone` one of the session's phones (as soon
 * as it is in the session), and `openMedia` opens a phone's recording or screenshot in a tab of the session. It is one
 * object for the page's life: a line that brings a screen into view once per run keys its effect on it, and a new one
 * would bring back a screen the person had folded.
 */
export interface SessionPanel {
  show(): void;
  showPhone(phoneId: string): void;
  openMedia(ref: PhoneMediaRef): void;
  /** The person asked to see a screen: where the panel is a tab of its own (a narrow window), that tab opens. */
  front(): void;
}

/**
 * The session panel of such a page: there the conversation's browser, desktop and phone cards are one line that opens
 * the screen, and the panel brings the screen into view as the agent starts using it. Null elsewhere.
 */
export const ScreenPanelContext = createContext<SessionPanel | null>(null);

/**
 * In such a page, a browser or desktop card's line: what the agent did there last ("Abriu" and, in mono, the address
 * when its words end with it) and the way to the screen, as one line of the tools block (`ToolLink`).
 */
export function ScreenLine({
  icon,
  text,
  detail,
  onShow,
}: {
  icon: IconName;
  text: string;
  /** What the step acted on, to set apart in mono. */
  detail?: string | null;
  onShow: () => void;
}) {
  const { t } = useTranslation();
  const panel = useContext(ScreenPanelContext);
  const d = detail?.trim();
  const split = d && text.length > d.length && text.endsWith(d);
  return (
    <ToolLink
      logo={
        <span className="tool-logo" aria-hidden="true">
          <Icon name={icon} size={14} />
        </span>
      }
      label={split ? text.slice(0, -d.length).trim() : text}
      target={split ? d : null}
      action={t("codeSessions.screenLine.show")}
      // The link hands its click to `onClick`: the panel's functions take no event.
      onClick={() => {
        onShow();
        panel?.front();
      }}
    />
  );
}
