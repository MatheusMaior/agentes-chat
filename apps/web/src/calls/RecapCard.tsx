import { type CallRecapCard, type Message, useCallTranscript, useMakeRecapTasks } from "@agenteschat/client";
import {
  parseCallIdentity,
  recapCanMakeTasks,
  recapStateOf,
  recordingLength,
  transcriptCsv,
  transcriptFileName,
  transcriptShown,
  transcriptText,
  transcriptTurns,
} from "@agenteschat/client/lib/call-card";
import { errorText } from "@agenteschat/client/lib/errors";
import { taskClock } from "@agenteschat/client/lib/task-manager";
import {
  AvatarStack,
  Button,
  Card,
  CardHeader,
  DetailsDialog,
  Notice,
  PixelSpinner,
  TabPanel,
  Tabs,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar, ActorWho } from "@/components/AgentAvatar";
import { fileSaver } from "@/components/artifacts/fileSaver";
import { useMaybeArtifactViewer } from "@/components/artifacts/viewer-context";
import { LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

const minutesOf = (card: CallRecapCard) => Math.max(1, Math.round(card.durationMs / 60_000));
/** Faces the recap's head shows before "+N". */
const RECAP_FACES = 6;

/** The action items, one row each: the task each became and what, by when, and whose in the column at the rows' end. */
function ActionItems({ card }: { card: CallRecapCard }) {
  const { t } = useTranslation();
  const nameOf = (kind: string, id: string) =>
    card.participants.find((p) => p.kind === kind && p.id === id)?.name ?? "";
  return (
    <ul className="ac-itemlist">
      {card.actionItems.map((item) => (
        <li key={item.id} className="ac-itemrow">
          <span className="ac-itemrow__text">
            {item.taskNumber !== null && <span className="call-recap__num">{`#${item.taskNumber}`}</span>}
            {item.text}
            {item.due && <span className="call-recap__due">{t("callRecap.due", { date: item.due })}</span>}
          </span>
          {item.owner && (
            <span className="ac-itemrow__by" title={nameOf(item.owner.kind, item.owner.id)}>
              <ActorWho
                actor={{ type: item.owner.kind, id: item.owner.id }}
                name={nameOf(item.owner.kind, item.owner.id)}
              />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Who was in the call, overlapping: at the head's end on a wide card, under the title on a narrow one. */
function RecapFaces({ card }: { card: CallRecapCard }) {
  const shown = card.participants.slice(0, RECAP_FACES);
  const more = card.participants.length - shown.length;
  return (
    <AvatarStack className="call-recap__faces" title={card.participants.map((p) => p.name).join(", ")}>
      {shown.map((p) => (
        <ActorAvatar key={`${p.kind}:${p.id}`} actor={{ type: p.kind, id: p.id }} name={p.name} size="xs" />
      ))}
      {more > 0 && <span className="ac-avatar-stack__more">+{more}</span>}
    </AvatarStack>
  );
}

/** The call's recordings, one line each ("Recorded · 32 minutes", "Recorded · 22 seconds"), Watch opening the video in the viewer. */
function RecapRecordings({ card }: { card: CallRecapCard }) {
  const { t } = useTranslation();
  const viewer = useMaybeArtifactViewer();
  const saved = (card.recordings ?? []).filter((r) => r.artifactId);
  if (saved.length === 0) return null;
  return (
    <ul className="call-recap__recordings">
      {saved.map((r) => {
        const length = recordingLength(r.durationMs ?? 0);
        return (
          <li key={r.recordingId} className="call-recap__recording">
            <span>{[t("callRecap.recorded"), t(`callRecap.${length.unit}`, { count: length.count })].join(" · ")}</span>
            {viewer && r.artifactId && (
              <Button size="sm" variant="ghost" icon="play" onClick={() => r.artifactId && viewer.open(r.artifactId)}>
                {t("callRecap.watch")}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function RecapBody({ card }: { card: CallRecapCard }) {
  const { t } = useTranslation();
  return (
    <>
      {card.actionItems.length > 0 && (
        <section className="call-recap__sec">
          <h3 className="ac-grouphead">{t("callRecap.actionItems")}</h3>
          <ActionItems card={card} />
        </section>
      )}
      {card.decisions.length > 0 && (
        <section className="call-recap__sec">
          <h3 className="ac-grouphead">{t("callRecap.decisions")}</h3>
          <ul className="ac-itemlist">
            {card.decisions.map((d) => (
              <li key={d} className="ac-itemrow">
                <span className="ac-itemrow__text">{d}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Recap and Transcript, read whole (no audio is kept). */
function RecapDialog({
  card,
  open,
  onOpenChange,
  first = "recap",
}: {
  card: CallRecapCard;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** The tab it opens on: the transcript when the recap couldn't be written. */
  first?: "recap" | "transcript";
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [tab, setTab] = useState<"recap" | "transcript">(first);
  const transcript = useCallTranscript(org.id, card.callId, open && tab === "transcript");
  const nameOf = (speaker: string) => {
    const who = parseCallIdentity(speaker);
    return (who && card.participants.find((p) => p.kind === who.kind && p.id === who.id)?.name) ?? "";
  };
  const turns = transcriptTurns(
    transcriptShown(transcript.data?.items ?? [], { handUp: t("callRecap.handUp"), handDown: t("callRecap.handDown") }),
  );
  const title = card.title || t("callRecap.titleDm");
  // The transcript to keep, made here from what the tab shows: plain text, or a CSV a spreadsheet opens.
  const download = (ext: "txt" | "csv") => {
    const body =
      ext === "txt"
        ? transcriptText(title, turns, nameOf)
        : // The byte-order mark tells a spreadsheet the file is UTF-8 (accents and names stay whole).
          `\uFEFF${transcriptCsv([t("callRecap.csvTime"), t("callRecap.csvSpeaker"), t("callRecap.csvText")], turns, nameOf)}`;
    const type = ext === "txt" ? "text/plain" : "text/csv";
    fileSaver.save(
      `data:${type};charset=utf-8,${encodeURIComponent(body)}`,
      transcriptFileName(title, card.startedAt, ext),
    );
  };
  return (
    <DetailsDialog open={open} onOpenChange={onOpenChange} title={title} size="lg">
      <Tabs
        value={tab}
        onValueChange={setTab}
        label={t("callRecap.open")}
        items={[
          { value: "recap", label: t("callRecap.recap") },
          { value: "transcript", label: t("callRecap.transcript") },
        ]}
      >
        <TabPanel value="recap">
          <RecapBody card={card} />
          {card.sections.length > 0 && (
            <section className="call-recap__sec">
              <h3 className="ac-grouphead">{t("callRecap.summary")}</h3>
              <ul className="ac-itemlist">
                {card.sections.map((s) => (
                  <li key={`${s.title}:${s.atMs ?? ""}`} className="ac-itemrow">
                    <div className="ac-itemrow__text call-recap__part">
                      <h4>
                        {s.atMs !== null && <time>{taskClock(s.atMs)}</time>} {s.title}
                      </h4>
                      <p>{s.text}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </TabPanel>
        <TabPanel value="transcript">
          {transcript.isPending ? (
            <LoadingList />
          ) : turns.length === 0 ? (
            <Notice>{t("callRecap.noTranscript")}</Notice>
          ) : (
            <div className="call-recap__lines">
              <div className="ac-acts">
                <Button size="sm" icon="download" onClick={() => download("txt")}>
                  {t("callRecap.downloadText")}
                </Button>
                <Button size="sm" icon="download" onClick={() => download("csv")}>
                  {t("callRecap.downloadCsv")}
                </Button>
              </div>
              {turns.map((line) => (
                <p key={`${line.speaker}:${line.startMs}`} className="call-recap__line">
                  <time>{taskClock(line.startMs)}</time>
                  <b>{nameOf(line.speaker)}</b>
                  <span>{line.text}</span>
                </p>
              ))}
            </div>
          )}
        </TabPanel>
      </Tabs>
    </DetailsDialog>
  );
}

/**
 * A call's recap in its conversation (ADR 0297): there the moment the call ends, writing, then action items with their
 * owners first, then decisions; Make tasks turns the items into tasks once; Open the recap shows the summary and the
 * transcript. A recap that couldn't be written opens on the transcript. Posted with no sender, its `time` leads its
 * facts.
 */
export function RecapCard({
  message,
  card,
  time,
}: {
  message: Pick<Message, "channelId">;
  card: CallRecapCard;
  time?: string;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const make = useMakeRecapTasks(org.id, message.channelId);
  const [open, setOpen] = useState(false);
  const state = recapStateOf(card);
  const facts = [
    ...(time ? [time] : []),
    ...(card.outside ? [t("callMeeting.outside")] : []),
    t("callRecap.minutes", { count: minutesOf(card) }),
    t("callRecap.joined", { count: card.participants.length }),
  ].join(" · ");
  return (
    <Card className="call-recap" aria-label={t("callRecap.open")}>
      <CardHeader
        icon={"volume"}
        title={card.title ? t("callRecap.title", { title: card.title }) : t("callRecap.titleDm")}
        subtitle={facts}
        action={card.participants.length > 0 && <RecapFaces card={card} />}
      />
      {state === "writing" ? (
        <p className="call-recap__state ac-iconline" role="status">
          <PixelSpinner size={14} />
          <span>{t("callRecap.writing")}</span>
        </p>
      ) : state === "failed" ? (
        <p className="call-recap__state" role="status">
          {t("callRecap.failed")}
        </p>
      ) : (
        <RecapBody card={card} />
      )}
      <RecapRecordings card={card} />
      <div className="ac-acts">
        {card.actionItems.length > 0 && (
          <Button
            size="sm"
            icon="issues"
            loading={make.isPending}
            disabled={!recapCanMakeTasks(card) || make.isPending}
            onClick={() => make.mutate(card.callId, { onError: (error) => toast.show(errorText(t, error)) })}
          >
            {card.state === "tasks_made" ? t("callRecap.tasksMade") : t("callRecap.makeTasks")}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={state === "writing"} onClick={() => setOpen(true)}>
          {state === "failed" ? t("callRecap.readTranscript") : t("callRecap.open")}
        </Button>
      </div>
      {open && (
        <RecapDialog
          card={card}
          open={open}
          onOpenChange={setOpen}
          first={state === "failed" ? "transcript" : "recap"}
        />
      )}
    </Card>
  );
}
