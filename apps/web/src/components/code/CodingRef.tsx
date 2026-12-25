import {
  type CodingMention,
  type CodingTask,
  codingStateKeys,
  type SessionApp,
  type Stretch,
  sessionApp,
  sessionNow,
  useCodingSession,
} from "@agenteschat/client";
import { Button, Icon, Mention, PixelSpinner, Popover, useHoverCard } from "@agenteschat/ui";
import { type MouseEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { HOVER_OPEN_MS } from "@/components/ProfileCard";
import { SessionTime } from "./CodingTaskCard";
import { SessionLogo } from "./SessionLogo";
import { ChecksFact, FilesFact, SessionPlace } from "./SessionParts";
import { SessionTrace } from "./SessionTrace";
import { useOpenCodingSession } from "./session-context";
import "./coding-ref.css";

/** `#session` in a message. Its title is there from the moment the message is sent, and how it stands once read. */
export function CodingRef({ mention, readOnly }: { mention: CodingMention; readOnly: boolean }) {
  return mention.id ? (
    <LiveRef id={mention.id} title={mention.title} app={mention.app} readOnly={readOnly} />
  ) : (
    <NamedRef title={mention.title} app={mention.app} />
  );
}

/** The session by its name alone. */
const NamedRef = ({ title, app }: { title: string; app: SessionApp }) => (
  <Mention>
    <span className="coding-ref__sign">
      <SessionLogo app={app} />
    </span>
    {title}
  </Mention>
);

/** How the session stands, live. Its card on hover, all of it on a press. */
function LiveRef({ id, title, app, readOnly }: { id: string; title: string; app: SessionApp; readOnly: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const session = useCodingSession(org.id, id);
  const openSession = useOpenCodingSession();
  const card = useHoverCard(HOVER_OPEN_MS);
  const [peek, setPeek] = useState<Stretch | null>(null);
  const { data, steps, live, files } = session;
  if (!data) return <NamedRef title={title} app={app} />;
  const state = data.prState === "merged" ? t("coding.session.merged") : t(codingStateKeys[data.state]);
  const open = (at?: number) => {
    card.close();
    openSession({ id, readOnly, ...(at !== undefined && { at }) });
  };
  return (
    <Popover
      hover={card}
      open={card.open !== false}
      onOpenChange={() => {}}
      moveFocus={card.open === "press"}
      label={data.title}
      side="top"
      className="profile-card coding-ref-card"
      trigger={
        <Button
          variant="bare"
          className="coding-ref"
          aria-label={[data.title, sessionApp(data).name, state].join(" · ")}
          // Before the hover card's own press, which would pin the card instead of opening the session.
          onClick={(e: MouseEvent) => {
            e.preventDefault();
            open();
          }}
        >
          <Mention>
            <span className="coding-ref__sign">
              <SessionLogo app={sessionApp(data)} />
            </span>
            {data.title}
            <Standing data={data} live={live} />
          </Mention>
        </Button>
      }
    >
      <div className="coding-card" data-bare="" data-state={data.state}>
        <div className="coding-ref-card__head">
          <b>{data.title}</b>
          <SessionPlace task={data} peek={peek} />
        </div>
        {steps.length > 0 && (
          <SessionTrace steps={steps} live={live} asking={data.state === "waiting"} onPeek={setPeek} onPick={open} />
        )}
        <p className="coding-card__now">{live ? sessionNow(t, data, steps) : state}</p>
        <div className="coding-card__facts">
          <SessionTime session={session} data={data} />
          <ChecksFact task={data} />
          <FilesFact task={data} files={files} />
        </div>
      </div>
    </Popover>
  );
}

/** At work, waiting on someone, or over: one small sign after the title. */
function Standing({ data, live }: { data: CodingTask; live: boolean }) {
  const sign = live ? (
    <PixelSpinner size={14} />
  ) : data.state === "completed" ? (
    <Icon name={data.prState === "merged" ? "checks" : "check"} size={14} />
  ) : data.state === "waiting" || data.state === "failed" ? (
    <i className="coding-ref__dot" data-tone={data.state === "waiting" ? "attention" : "danger"} />
  ) : null;
  return sign && <span className="coding-ref__sign">{sign}</span>;
}
