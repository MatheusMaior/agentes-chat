import {
  type FeedbackOffer,
  type Message,
  useAuthConfig,
  useFeedbackOffer,
  useSetChatPrefs,
} from "@agenteschat/client";
import { Button, EventPillAction } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Trans } from "@/i18n/Trans";
import { useOrg } from "./org-context";
import { RequestDone, RequestNote } from "./RequestCard";
import { useSupportChat } from "./SupportChat";
import "./agent-actions.css";

/**
 * A report about the app the agent offered on its own (`meta.feedbackOffer`, ADR 0160 §12), under its reply and only
 * for the person it goes in the name of. While it waits: a note card with the problem in a few words, "See the report"
 * opening the agent's text inside it, and Send and Not now. Nothing waits on it. Sent, it is a decided request's pill with "View" and "Always send"; one that went with the reply (they chose
 * Always send) says so and holds "Ask before sending". Put away, it is gone.
 */
export function FeedbackOfferRow({ message, offer }: { message: Message; offer: FeedbackOffer }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const auth = useAuthConfig().data;
  // Read by the agentes.chat team: on its own servers, and from one whose operator gave no address.
  const cloud = auth?.cloud === true || auth?.feedbackRelay === true;
  const decide = useFeedbackOffer(org.id, {
    channelId: message.channelId,
    threadId: message.threadId,
    messageId: message.id,
  });
  const prefs = useSetChatPrefs(org.id);
  const [open, setOpen] = useState(false);
  const always = org.chatPrefs?.feedbackAuto === true;
  const report = (
    <>
      <p className="ag-fb__text">{offer.text}</p>
      <p className="ag-fb__note">{t("feedback.offer.answer")}</p>
    </>
  );

  if (offer.state === "sent") {
    return (
      <RequestDone
        done
        label={t("feedback.offer.group")}
        more={{
          label: t("feedback.offer.view"),
          content: (
            <>
              {report}
              {always && (
                <button type="button" className="ag-fb__more" onClick={() => prefs.mutate({ feedbackAuto: false })}>
                  {t("feedback.offer.askFirst")}
                </button>
              )}
            </>
          ),
        }}
        action={
          !always ? (
            <EventPillAction disabled={prefs.isPending} onClick={() => prefs.mutate({ feedbackAuto: true })}>
              {t("feedback.offer.always")}
            </EventPillAction>
          ) : undefined
        }
        note={always && !offer.auto ? t("feedback.offer.alwaysOn") : undefined}
      >
        {offer.auto ? (
          <Trans i18nKey="feedback.offer.sentAuto" values={{ summary: offer.summary }} components={{ b: <b /> }} />
        ) : (
          <Trans i18nKey={cloud ? "feedback.offer.sentCloud" : "feedback.offer.sentServer"} components={{ b: <b /> }} />
        )}
      </RequestDone>
    );
  }

  const busy = decide.isPending;
  return (
    <RequestNote
      label={t("feedback.offer.group")}
      title={t("feedback.offer.ready", { summary: offer.summary })}
      details={open && report}
      actions={
        <>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => decide.mutate("send")}>
            {t("feedback.offer.send")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide.mutate("dismiss")}>
            {t("feedback.offer.notNow")}
          </Button>
        </>
      }
    >
      {t(cloud ? "feedback.offer.goesCloud" : "feedback.offer.goesServer")}
      {" · "}
      <button type="button" className="ag-fb__more" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t(open ? "feedback.offer.hide" : "feedback.offer.see")}
      </button>
    </RequestNote>
  );
}

/**
 * The Contact us button an agent put under its reply (`meta.contactOffer`), for the person the run worked for: the
 * feedback offer's card, one sentence and the button that opens the support chat. None where this app has no chat.
 */
export function ContactOfferRow() {
  const { t } = useTranslation();
  const { chat, show } = useSupportChat();
  if (!chat) return null;
  return (
    <RequestNote
      label={t("supportChat.open")}
      actions={
        <Button size="sm" onClick={() => show(true)}>
          {t("supportChat.open")}
        </Button>
      }
    >
      {t("supportChat.offer")}
    </RequestNote>
  );
}
