import {
  type CodingMention,
  type CodingTask,
  codingMentionIn,
  codingMentionsOf,
  codingStateKeys,
  type SessionApp,
  sessionApp,
  useCodingSession,
} from "@agenteschat/client";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { type ChipLine, Icon, InlineChip } from "@/ui";
import { router } from "@/ui/navigation";
import { refLook } from "../../chat/logic";
import { useChipLine } from "../../chat/look";
import { useRowOrgId } from "../../chat/row-data";
import { useRowEnv } from "../../chat/row-env";
import { useColors } from "../../shared/hooks";
import { codingSessionHref } from "../logic";
import { SessionLogo } from "./SessionLogo";

interface MentionedSessions {
  sessions: Map<string, CodingMention>;
  readOnly: boolean;
}
const Mentioned = createContext<MentionedSessions | null>(null);

/** The coding sessions a message names, for the `#handle`s in its words. */
export function MentionedSessions({
  meta,
  readOnly,
  children,
}: {
  meta: Record<string, unknown> | null | undefined;
  readOnly: boolean;
  children: ReactNode;
}) {
  const value = useMemo(() => {
    const sessions = codingMentionsOf(meta);
    return sessions && { sessions, readOnly };
  }, [meta, readOnly]);
  return value ? <Mentioned.Provider value={value}>{children}</Mentioned.Provider> : children;
}

/** The session `#name` meant when the message was written, null when it names a channel (`codingMentionIn`). */
export function useMentionedSession(name: string, channels: Record<string, string> | undefined) {
  const mentioned = useContext(Mentioned);
  const found = codingMentionIn(mentioned?.sessions ?? null, name, channels);
  return mentioned && found ? { ...found, readOnly: mentioned.readOnly } : null;
}

interface Drawn {
  line?: ChipLine | undefined;
  /** Over a solid bubble of mine. */
  ink?: string | undefined;
}

/** `#session` in a message (the web's `CodingRef`). Its title is there from the moment the message is sent, and how it
 * stands once read. */
export function SessionMention({
  mention: { id, title, app },
  readOnly,
  ...drawn
}: { mention: CodingMention; readOnly: boolean } & Drawn) {
  return id ? (
    <LiveMention id={id} title={title} app={app} readOnly={readOnly} {...drawn} />
  ) : (
    <NamedMention title={title} app={app} {...drawn} />
  );
}

/** The session by its name alone. */
function NamedMention({ title, app, line, ink }: { title: string; app: SessionApp } & Drawn) {
  const chip = useChipLine(line);
  const look = refLook(useColors(), ink);
  return (
    <InlineChip
      line={chip}
      color={look.color}
      plate={look.backgroundColor}
      lead={<SessionLogo app={app} />}
      words={title}
    />
  );
}

/** How the session stands, live. A tap opens all of it. */
function LiveMention({
  id,
  title,
  app,
  readOnly,
  line,
  ink,
}: { id: string; title: string; app: SessionApp; readOnly: boolean } & Drawn) {
  const { t } = useRowEnv();
  const c = useColors();
  const chip = useChipLine(line);
  const { data, live } = useCodingSession(useRowOrgId(), id);
  if (!data) return <NamedMention title={title} app={app} line={line} ink={ink} />;
  const look = refLook(c, ink);
  const state = data.prState === "merged" ? t("coding.session.merged") : t(codingStateKeys[data.state]);
  return (
    <InlineChip
      line={chip}
      color={look.color}
      plate={look.backgroundColor}
      lead={<SessionLogo app={sessionApp(data)} />}
      words={data.title}
      accessibilityLabel={[data.title, sessionApp(data).name, state].join(", ")}
      onPress={() => router.push(codingSessionHref(id, { readOnly }))}
    >
      <Standing data={data} live={live} ink={look.color} />
    </InlineChip>
  );
}

/** At work, waiting on someone, or over: one small sign after the title. */
function Standing({ data, live, ink }: { data: CodingTask; live: boolean; ink: string }) {
  const c = useColors();
  if (data.state === "completed" && !live)
    return <Icon name={data.prState === "merged" ? "checks" : "check"} size={14} color={ink} />;
  const color = live ? c.info : data.state === "waiting" ? c.amber : data.state === "failed" ? c.danger : null;
  return color ? <View style={[styles.dot, { backgroundColor: color }]} /> : null;
}

const styles = StyleSheet.create({ dot: { width: 6, height: 6, borderRadius: 3 } });
