import {
  type CodingSessionView,
  type CodingTask,
  codingIndicator,
  codingQuestion,
  codingTaskView,
  sessionApp,
  sessionNow,
  sessionResult,
  sessionStopped,
  useCodingSession,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { Button, Disclosure, FADE_IN, MESSAGE_CARD_X, PressScale, SkeletonList, Text, useReducedMotion } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { AskChoices } from "../../chat/cards";
import { useMessageCardFrame } from "../../chat/look";
import { chatHref } from "../../links/logic";
import { LoadFailed } from "../../shared/FirstUse";
import { useOrgId } from "../../shared/hooks";
import { codingSessionHref } from "../logic";
import { ChecksFact, FilesFact, factStyles, PullFact, SessionPlace, SessionTime, useOpenUrl } from "./SessionParts";
import { SessionTrace } from "./SessionTrace";

/** A session an agent started, live under the message that started it (ADR 0320), the web's card. */
export function SessionCard({
  id,
  channelId,
  rootId,
  inThread,
  readOnly,
}: {
  id: string;
  channelId: string;
  rootId: string;
  inThread: boolean;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const session = useCodingSession(useOrgId(), id);
  const frame = useMessageCardFrame();
  const { data, task } = session;
  const card = [styles.card, frame.style];
  if (!data || data.id !== id)
    return (
      <View style={card}>
        {/* About as tall as what comes, so the conversation hardly moves. */}
        {task.isError ? <LoadFailed onRetry={() => void task.refetch()} /> : <SkeletonList rows={2} />}
        {/* What was said about it is ours, and stays in reach. */}
        {task.isError && !inThread ? (
          <Button
            variant="secondary"
            size="card"
            wide
            label={t("coding.openThread")}
            onPress={() => router.push(chatHref(channelId, rootId))}
          />
        ) : null}
      </View>
    );
  // A task of another thread never shows here.
  if (data.threadId && data.threadId !== rootId) return null;
  return (
    <View style={card}>
      <Live
        session={session}
        data={data}
        readOnly={readOnly}
        thread={data.threadId && !inThread ? { channelId, rootId } : null}
      />
    </View>
  );
}

function Live({
  session,
  data,
  readOnly,
  thread,
}: {
  session: CodingSessionView;
  data: CodingTask;
  readOnly: boolean;
  thread: { channelId: string; rootId: string } | null;
}) {
  const { t, i18n } = useTranslation();
  const reduced = useReducedMotion();
  const { act, steps, live, files, read } = session;
  const app = sessionApp(data).name;
  const view = codingTaskView(data, readOnly);
  const { state } = data;
  const now = sessionNow(t, data, steps);
  const result = sessionResult(data);
  const open = (extra: { review?: boolean; at?: number | undefined } = {}) =>
    router.push(codingSessionHref(data.id, { ...extra, readOnly, thread }));
  const facts = (
    <View style={factStyles.line}>
      <ChecksFact task={data} />
      <FilesFact task={data} files={files} />
      <PullFact url={view.prUrl} />
    </View>
  );
  // Before its first steps came, the room they will take. Past that, an app that told none has no trace.
  const traced = data.tracksSteps && (steps.length > 0 || live || read.isPending);

  let body: ReactNode;
  if (live)
    body = (
      <>
        <Animated.View key={now} entering={reduced ? undefined : FADE_IN}>
          <Text variant="small" tone="ink" numberOfLines={2} accessibilityLiveRegion="polite">
            {now}
          </Text>
        </Animated.View>
        <View style={styles.under}>
          <View style={[factStyles.line, styles.grow]}>
            <SessionTime session={session} data={data} />
            <FilesFact task={data} files={files} />
          </View>
          {view.canStop ? (
            <Button
              variant="text"
              size="sm"
              muted
              label={t("issues.work.stop")}
              loading={act.isPending && act.variables.action === "stop"}
              onPress={() => act.mutate({ action: "stop" })}
            />
          ) : null}
        </View>
      </>
    );
  else if (state === "waiting") body = <Waiting data={data} view={view} act={act} onOther={() => open()} />;
  else if (state === "completed") {
    const over = data.prState === "merged" || data.prState === "closed";
    const changed = !over && (!!view.prUrl || files.length > 0);
    const fix = !over && data.ci === "failed" && data.prState === "open" && view.canSend;
    body = (
      <>
        {result ? (
          <Text variant="small" tone="ink2">
            {result}
          </Text>
        ) : null}
        {facts}
        {fix ? (
          <Button
            variant="primary"
            size="card"
            wide
            label={t("coding.session.askFix")}
            loading={act.isPending}
            onPress={() => act.mutate({ action: "send", prompt: t("coding.session.fixPrompt") })}
          />
        ) : null}
        {changed ? (
          <Button
            variant={fix ? "secondary" : "primary"}
            size="card"
            wide
            label={t("coding.session.review")}
            onPress={() => open({ review: true })}
          />
        ) : null}
      </>
    );
  } else
    body = (
      <>
        <Text variant="small">{sessionStopped(t, data, steps)}</Text>
        {facts}
        {state === "disconnected" && view.refresh ? (
          <Button
            variant="secondary"
            size="card"
            wide
            label={t("coding.checkConnection")}
            loading={act.isPending}
            onPress={() => act.mutate({ action: "refresh" })}
          />
        ) : null}
      </>
    );

  return (
    <>
      <PressScale
        haptic={false}
        fill={false}
        to={0.98}
        onPress={() => open()}
        accessibilityRole="button"
        accessibilityLabel={[t("coding.sessionIn", { app }), data.title].join(", ")}
        contentStyle={styles.head}
      >
        <View style={styles.title}>
          <Text variant="cardTitle" numberOfLines={2} style={styles.grow}>
            {data.title}
          </Text>
          <Disclosure />
        </View>
        <SessionPlace task={data} />
      </PressScale>
      {traced ? (
        <SessionTrace steps={steps} live={live} asking={state === "waiting"} onPick={(at) => open({ at })} />
      ) : null}
      {body}
      {act.error ? (
        <Text variant="footnote" tone="danger" accessibilityRole="alert">
          {errorText(t, act.error, i18n.language)}
        </Text>
      ) : null}
    </>
  );
}

function Waiting({
  data,
  view,
  act,
  onOther,
}: {
  data: CodingTask;
  view: ReturnType<typeof codingTaskView>;
  act: CodingSessionView["act"];
  onOther: () => void;
}) {
  const { t } = useTranslation();
  const { kind } = codingIndicator(data);
  if (kind === "approval") return <Text variant="small">{t("work.line.waitingApproval")}</Text>;
  if (kind === "app")
    return (
      <>
        <Text variant="small" tone="ink">
          {t("coding.session.permission", { app: view.app })}
        </Text>
        {view.canStop && view.url ? <DecideButton app={view.app} url={view.url} /> : null}
      </>
    );
  return (
    <>
      <Text variant="small" tone="ink">
        {codingQuestion(data.text).question}
      </Text>
      {view.canSend ? (
        <Answers data={data} act={act} onOther={onOther} />
      ) : (
        <Text variant="footnote">{t("coding.session.theirQuestion")}</Text>
      )}
    </>
  );
}

export function DecideButton({ app, url }: { app: string; url: string }) {
  const { t } = useTranslation();
  const openUrl = useOpenUrl();
  return (
    <Button
      variant="primary"
      size="card"
      wide
      label={t("coding.session.decide", { app })}
      onPress={() => openUrl(url)}
    />
  );
}

/** The app's own options, one tap each. Without any, `onOther` leads to where words are written. */
export function Answers({
  data,
  act,
  onOther,
}: {
  data: CodingTask;
  act: CodingSessionView["act"];
  onOther?: () => void;
}) {
  const { t } = useTranslation();
  const { options } = codingQuestion(data.text);
  const sending = act.isPending && act.variables.action === "send" ? act.variables.prompt : null;
  if (!options.length)
    return onOther ? (
      <Button variant="primary" size="card" wide label={t("threads.view.composer")} onPress={onOther} />
    ) : null;
  return (
    <AskChoices
      options={options.map((label) => ({ label }))}
      picked={sending === null ? null : options.indexOf(sending)}
      busy={act.isPending}
      onPick={(i) => act.mutate({ action: "send", prompt: options[i] ?? "" })}
      other={onOther ? { label: t("ask.otherAnswer"), onPress: onOther } : null}
    />
  );
}

/** As wide as a file's card on a large screen, the column on a phone. */
const MAX_WIDTH = 480;

const styles = StyleSheet.create({
  card: {
    alignSelf: "stretch",
    maxWidth: MAX_WIDTH,
    paddingHorizontal: MESSAGE_CARD_X,
    paddingVertical: SPACE[3],
    gap: SPACE[3],
  },
  head: { gap: SPACE[1] },
  title: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  grow: { flex: 1, minWidth: 0 },
  under: { flexDirection: "row", alignItems: "center", gap: SPACE[3] },
});
