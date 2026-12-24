import type { codingIndicator } from "@agenteschat/client";
import { Icon, type IconName } from "@agenteschat/ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import "./coding-indicator.css";

type Indicator = ReturnType<typeof codingIndicator>;
const icon = {
  starting: "clock",
  working: "spinner",
  answer: "comment",
  approval: "shield",
  app: "external",
  completed: "check",
  failed: "alert",
  stopped: "stop",
  disconnected: "plug",
  prOpen: "gitPull",
  prMerged: "checks",
  prClosed: "gitPull",
  ciPending: "clock",
  ciFailed: "alert",
} satisfies Record<Indicator["kind"], IconName>;

/** Same sign and words in a card, a thread and the conversation's list. */
export function CodingIndicator({ status, children }: { status: Indicator; children?: ReactNode }) {
  const { t } = useTranslation();
  const { kind, key, tone } = status;
  return (
    <span className="ac-iconline coding-status" data-tone={tone}>
      <Icon name={icon[kind]} size={14} />
      {children ?? t(key)}
    </span>
  );
}
