import {
  type CodingTask,
  noteOf,
  type SentNote,
  useCodingDiff,
  useCodingSession,
  useSessionTalk,
} from "@agenteschat/client";
import { type PatchLine, parsePatch } from "@agenteschat/client/lib/artifacts";
import { type CodeToken, codeLangOfPath, highlightCode } from "@agenteschat/client/lib/code";
import { errorText } from "@agenteschat/client/lib/errors";
import { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { FlatList, Text as RNText, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Disclosure,
  EmptyState,
  Icon,
  InkOrbit,
  Pressable,
  RADIUS,
  RowPressable,
  SCREEN_X,
  SkeletonList,
  Text,
  useTheme,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { withAlpha } from "@/ui/palette";
import { SPACE } from "@/ui/rhythm";
import { codeTokenColor } from "../../chat/CodeCard";
import { LoadFailed } from "../../shared/FirstUse";
import { useColors, useOrgId } from "../../shared/hooks";
import { PromptForm } from "../../shared/PromptForm";
import { MONO, PushedHeader } from "../../shared/parts";
import { SheetHostProvider, useSheet } from "../../shared/SheetHost";
import { codingChangeHref, splitPath } from "../logic";
import { changeRows, nextFile } from "./flow";

/**
 * What a session changed in one file (ADR 0320), read when it is opened: its lines in the code's colors, and under a
 * line what was asked about it. A tap on a line asks the session for a change there.
 */
export function ChangeScreen({ id, path, readOnly }: { id: string; path: string; readOnly: boolean }) {
  const session = useCodingSession(useOrgId(), id, { open: true });
  const { name } = splitPath(path);
  const { data, task } = session;
  return (
    <SheetHostProvider>
      {data ? (
        <Change key={path} session={session} data={data} path={path} readOnly={readOnly} />
      ) : (
        <>
          <PushedHeader title={name} />
          {task.isError ? <LoadFailed onRetry={() => void task.refetch()} /> : <SkeletonList rows={8} />}
        </>
      )}
    </SheetHostProvider>
  );
}

function Change({
  session,
  data,
  path,
  readOnly,
}: {
  session: ReturnType<typeof useCodingSession>;
  data: CodingTask;
  path: string;
  readOnly: boolean;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const sheet = useSheet();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const talk = useSessionTalk(orgId, session, data, readOnly);
  const { comment, pending } = talk;
  const diff = useCodingDiff(orgId, data.id, path, talk.version, true);
  const patch = diff.data?.patch ?? "";
  const lines = useMemo(() => parsePatch(patch), [patch]);
  const code = useMemo(
    () => highlightCode(lines.map((l) => (l.kind === "hunk" ? "" : l.text)).join("\n"), codeLangOfPath(path)),
    [lines, path],
  );
  const rows = useMemo(() => {
    const sent = talk.notes.get(path) ?? [];
    const now = pending ? noteOf(pending) : null;
    const notes: SentNote[] = now?.path === path ? [...sent, { ...now, key: "pending", done: false }] : sent;
    return changeRows(lines, notes);
  }, [lines, talk.notes, path, pending]);
  const { name, dir } = splitPath(path);
  const file = talk.files.find((f) => f.path === path);
  const next = nextFile(talk.files, path);
  const counts =
    file && [file.additions && `+${file.additions}`, file.deletions && `−${file.deletions}`].filter(Boolean).join(" ");
  const ask = useCallback(
    (line: number) => {
      if (!comment) return;
      sheet.open(
        <PromptForm
          title={t("coding.session.comment", { line })}
          placeholder={t("coding.session.commentHint")}
          submitLabel={t("coding.session.askChange")}
          keep={`coding:${data.id}:${path}:${line}`}
          onSubmit={async (text) => {
            const sent = await comment({ path, line, text });
            if (sent) sheet.close();
            else toast({ title: t("mobile.app.failed"), icon: "x" });
            return sent;
          }}
        />,
      );
    },
    [comment, sheet, t, toast, data.id, path],
  );
  const error = session.act.error;
  return (
    <>
      <PushedHeader
        title={name}
        {...(file ? { subtitle: [counts, dir].filter(Boolean).join(" · ") } : dir ? { subtitle: dir } : {})}
      />
      <FlatList
        style={{ backgroundColor: c.bg }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingVertical: SPACE[2], paddingBottom: insets.bottom + SPACE[4] }}
        data={diff.data ? rows : NONE}
        keyExtractor={(row) => row.key}
        initialNumToRender={40}
        windowSize={9}
        renderItem={({ item }) =>
          item.kind === "gap" ? (
            <View style={[styles.gap, { borderTopColor: c.line2 }]} />
          ) : item.kind === "note" ? (
            <Note note={item.note} away={item.away} />
          ) : (
            <Line line={item.line} tokens={code[item.at] ?? NONE} onAsk={comment ? ask : null} />
          )
        }
        ListEmptyComponent={
          diff.data ? (
            <EmptyState size="panel" icon="file" title={t("coding.session.noCode")} />
          ) : diff.isError ? (
            <LoadFailed onRetry={() => void diff.refetch()} />
          ) : (
            <SkeletonList rows={8} />
          )
        }
        ListFooterComponent={
          <View style={styles.foot}>
            {lines.length > 0 && diff.data?.partial ? (
              <Text variant="footnote">{t("coding.session.partial")}</Text>
            ) : null}
            {error ? (
              <Text variant="footnote" tone="danger" accessibilityRole="alert">
                {errorText(t, error, i18n.language)}
              </Text>
            ) : null}
            {diff.data && next ? (
              <RowPressable
                onPress={() => router.replace(codingChangeHref(data.id, next.path, readOnly))}
                accessibilityRole="button"
                accessibilityLabel={`${t("coding.session.nextFile")}, ${next.path}`}
                radius={RADIUS.lg}
                style={[styles.next, { borderColor: c.line2 }]}
              >
                <View style={styles.grow}>
                  <Text variant="footnote">{t("coding.session.nextFile")}</Text>
                  <Text variant="subhead">{splitPath(next.path).name}</Text>
                </View>
                <Disclosure />
              </RowPressable>
            ) : null}
          </View>
        }
      />
    </>
  );
}

const NONE: never[] = [];

const Line = memo(function Line({
  line,
  tokens,
  onAsk,
}: {
  line: PatchLine;
  tokens: readonly CodeToken[];
  /** Null: this person can't ask for changes now. */
  onAsk: ((line: number) => void) | null;
}) {
  const { t } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const no = line.new ?? line.old;
  const asks = onAsk && line.new !== null ? line.new : null;
  const band =
    line.kind === "add"
      ? { backgroundColor: withAlpha(c.ok, 0.12) }
      : line.kind === "del"
        ? { backgroundColor: withAlpha(c.danger, 0.1) }
        : null;
  const said = line.kind === "add" ? t("artifacts.added") : line.kind === "del" ? t("artifacts.removed") : "";
  return (
    <Pressable
      disabled={asks === null}
      onPress={() => asks !== null && onAsk?.(asks)}
      accessible
      accessibilityRole={asks === null ? undefined : "button"}
      accessibilityLabel={[said, no, line.text].filter(Boolean).join(" ")}
      {...(asks === null ? {} : { accessibilityHint: t("coding.session.comment", { line: asks }) })}
      style={({ pressed }) => [styles.line, band, pressed && { backgroundColor: c.rowLit }]}
    >
      <RNText style={[styles.code, styles.no, { color: c.faint }]}>{no}</RNText>
      <RNText style={[styles.code, styles.grow, { color: line.kind === "del" ? c.muted : c.ink2 }]}>
        {tokens.map((token, i) => (
          <RNText
            // biome-ignore lint/suspicious/noArrayIndexKey: a line's pieces, in order
            key={i}
            style={{ color: codeTokenColor(c, scheme, token.kind) }}
          >
            {token.text}
          </RNText>
        ))}
        {tokens.length ? "" : " "}
      </RNText>
    </Pressable>
  );
});

/** What was asked about a line, and whether it was done. */
function Note({ note, away }: { note: SentNote; away: boolean }) {
  const { t } = useTranslation();
  const c = useColors();
  return (
    <View style={[styles.note, { backgroundColor: c.raised, borderColor: c.line2 }]}>
      {away ? <Text variant="caption">{t("coding.session.atLine", { line: note.line })}</Text> : null}
      <Text variant="small" tone="ink">
        {note.text}
      </Text>
      <View style={styles.fate}>
        {note.done ? <Icon name="check" size={14} color={c.ok} /> : <InkOrbit size={12} color={c.muted} />}
        <Text variant="footnote" tone={note.done ? "ok" : "muted"}>
          {t(note.done ? "agentPage.activity.done" : "agentPage.activity.running")}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  line: { flexDirection: "row", paddingHorizontal: SPACE[2] },
  // The app's code: its size grows with the system's text size.
  code: { fontFamily: MONO, fontSize: 13, lineHeight: 20 },
  no: { width: 36, paddingRight: SPACE[2], textAlign: "right", fontVariant: ["tabular-nums"] },
  gap: { borderTopWidth: StyleSheet.hairlineWidth, marginVertical: SPACE[2] },
  note: {
    marginHorizontal: SCREEN_X,
    marginVertical: SPACE[2],
    padding: SPACE[3],
    gap: SPACE[1],
    borderRadius: RADIUS.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  fate: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  foot: { paddingHorizontal: SCREEN_X, paddingTop: SPACE[4], gap: SPACE[3] },
  next: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[3],
    paddingHorizontal: SPACE[4],
    paddingVertical: SPACE[3],
    borderWidth: StyleSheet.hairlineWidth,
  },
});
